import { ItemView } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type { Rename } from '../brain/change';
import { buildGraph } from '../brain/graph';
import type { GraphInput } from '../brain/graph';
import type { BrainView, BrainViewOptions } from '../brain/view';
import type { LiveEvent } from '../core/events';
import { visible } from './describe';
import type { FanOut } from './fanOut';
import { sameGraphInput } from './vaultGraph';
import type { VaultSource } from './vaultSource';

export const BRAIN_VIEW_TYPE = 'gatehouse-brain';

export type BrainPaneDeps = {
  readonly createView: (options: BrainViewOptions) => BrainView;
  readonly vault: VaultSource;
  readonly colourOf: (name: string) => number;
  readonly onEvent: FanOut<LiveEvent>['add'];
  readonly clients: () => readonly string[];
  readonly onClients: FanOut<readonly string[]>['add'];
  readonly open: (path: string) => Promise<void>;
  readonly notify: (text: string) => void;
};

type Shown = { readonly view: BrainView; input: GraphInput };

const DISPLAY_TEXT = 'Brain';
const ICON = 'brain';
const REDRAW_MS = 500;
const FAULT_TEXT = 'The brain could not be drawn.';
const FAULT_NOTICE = `Gatehouse: ${FAULT_TEXT}`;

const nothing = (): void => undefined;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const createFaultBox = (content: HTMLElement, notify: (text: string) => void): ((message: string) => void) => {
  const messages = new Set<string>();
  const box = content.ownerDocument.createElement('p');
  box.className = 'gatehouse-fault';
  return (message) => {
    if (messages.size === 0) notify(FAULT_NOTICE);
    messages.add(message);
    content.append(box);
    box.textContent = [FAULT_TEXT, ...messages].join('\n');
  };
};

const startSession = (content: HTMLElement, deps: BrainPaneDeps): (() => void) => {
  const win = content.ownerDocument.defaultView ?? window;
  const showFault = createFaultBox(content, deps.notify);
  const early: LiveEvent[] = [];
  let leaves: readonly (() => void)[] = [];
  let shown: Shown | null = null;
  let over = false;
  let busy = true;
  let changed = false;
  let renames: readonly Rename[] = [];
  let cancelTimer: () => void = nothing;

  const end = (): void => {
    over = true;
    cancelTimer();
    for (const leave of leaves) leave();
    leaves = [];
    const last = shown;
    shown = null;
    last?.view.dispose();
  };

  const fail = (error: unknown): void => {
    if (over) return;
    try {
      end();
    } finally {
      content.replaceChildren();
      showFault(messageOf(error));
    }
  };

  const redraw = async (): Promise<void> => {
    changed = false;
    const renamed = renames;
    renames = [];
    const input = await deps.vault.read();
    if (shown === null) return;
    if (!sameGraphInput(shown.input, input)) {
      shown.view.setGraph(buildGraph(input), renamed);
      shown.input = input;
    }
    rest();
  };

  const schedule = (): void => {
    if (busy || over) return;
    busy = true;
    const timer = win.setTimeout(() => void redraw().catch(fail), REDRAW_MS);
    cancelTimer = () => win.clearTimeout(timer);
  };

  const rest = (): void => {
    busy = false;
    if (changed) schedule();
  };

  const noteChange = (): void => {
    changed = true;
    schedule();
  };

  const pushEvent = (event: LiveEvent): void => {
    if (shown === null) early.push(event);
    else shown.view.push(event);
  };

  const fill = async (): Promise<void> => {
    if (over) return;
    leaves = [
      deps.onEvent(pushEvent),
      deps.vault.watch({
        changed: noteChange,
        renamed: (rename) => {
          renames = [...renames, rename];
          noteChange();
        },
      }),
    ];
    const input = await deps.vault.read();
    if (over) return;
    const view = deps.createView({
      host: content,
      graph: buildGraph(input),
      colourOf: deps.colourOf,
      shownName: visible,
      onOpen: (path) => void deps.open(path),
      onFault: (message) => {
        if (!over) showFault(message);
      },
    });
    shown = { view, input };
    view.setClients(deps.clients());
    leaves = [...leaves, deps.onClients(view.setClients)];
    for (const event of early.splice(0)) view.push(event);
    rest();
  };

  deps.vault.whenReady(() => void fill().catch(fail));
  return end;
};

export class BrainPane extends ItemView {
  override navigation = false;
  readonly #deps: BrainPaneDeps;
  #end: () => void = nothing;

  constructor(leaf: WorkspaceLeaf, deps: BrainPaneDeps) {
    super(leaf);
    this.#deps = deps;
  }

  override getViewType(): string {
    return BRAIN_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return DISPLAY_TEXT;
  }

  override getIcon(): string {
    return ICON;
  }

  override async onOpen(): Promise<void> {
    this.#end = startSession(this.contentEl, this.#deps);
  }

  override async onClose(): Promise<void> {
    this.#end();
    this.#end = nothing;
    this.contentEl.replaceChildren();
  }
}
