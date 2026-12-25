import { ItemView } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type { Rename } from '../brain/change';
import { buildGraph } from '../brain/graph';
import type { BrainView, BrainViewOptions } from '../brain/view';
import type { LiveEvent } from '../core/events';
import { visible } from './describe';
import type { FanOut } from './fanOut';
import { createGraphIndex } from './vaultGraph';
import type { GraphIndex } from './vaultGraph';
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

type Shown = { readonly view: BrainView; readonly index: GraphIndex };
type Pending = { whole: boolean; readonly saved: Set<string>; readonly renames: Rename[] };

const DISPLAY_TEXT = 'Brain';
const ICON = 'brain';
const REDRAW_MS = 500;
const FAULT_TEXT = 'The brain could not be drawn.';
const FAULT_NOTICE = `Gatehouse: ${FAULT_TEXT}`;
const LOST_TEXT = 'The picture is gone for a moment. It comes back by itself. If it does not, close this tab and open it again.';

const nonePending = (): Pending => ({ whole: false, saved: new Set(), renames: [] });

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

const createLostLine = (content: HTMLElement): ((lost: boolean) => void) => {
  const line = content.ownerDocument.createElement('p');
  line.className = 'gatehouse-brain-lost';
  line.textContent = LOST_TEXT;
  return (lost) => {
    if (lost) content.append(line);
    else line.remove();
  };
};

const startSession = (content: HTMLElement, deps: BrainPaneDeps): (() => void) => {
  const win = content.ownerDocument.defaultView ?? window;
  const showFault = createFaultBox(content, deps.notify);
  const showLost = createLostLine(content);
  const early: LiveEvent[] = [];
  let leaves: readonly (() => void)[] = [];
  let shown: Shown | null = null;
  let over = false;
  let busy = true;
  let onScreen = true;
  let pending = nonePending();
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

  const readVault = async (): Promise<(index: GraphIndex) => boolean> => {
    const input = await deps.vault.read();
    return (index) => index.replace(input);
  };

  const readNotes = async (paths: ReadonlySet<string>): Promise<(index: GraphIndex) => boolean> => {
    const read = await Promise.all([...paths].map(deps.vault.readNote));
    const notes = read.filter((note) => note !== null);
    return (index) => notes.map(index.update).includes(true);
  };

  const redraw = async (): Promise<void> => {
    if (!onScreen) {
      busy = false;
      return;
    }
    const { whole, saved, renames } = pending;
    pending = nonePending();
    const apply = await (whole ? readVault() : readNotes(saved));
    if (shown === null) return;
    if (apply(shown.index)) shown.view.setGraph(buildGraph(shown.index.input()), renames);
    rest();
  };

  const schedule = (): void => {
    if (busy || over || !onScreen || !(pending.whole || pending.saved.size > 0)) return;
    busy = true;
    const timer = win.setTimeout(() => void redraw().catch(fail), REDRAW_MS);
    cancelTimer = () => win.clearTimeout(timer);
  };

  const rest = (): void => {
    busy = false;
    schedule();
  };

  const noteChange = (): void => {
    pending.whole = true;
    schedule();
  };

  const watchSight = (): (() => void) => {
    const sight = new win.IntersectionObserver((entries) => {
      onScreen = entries.at(-1)?.isIntersecting ?? onScreen;
      schedule();
    });
    sight.observe(content);
    return () => sight.disconnect();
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
        saved: (path) => {
          pending.saved.add(path);
          schedule();
        },
        renamed: (rename) => {
          pending.renames.push(rename);
          noteChange();
        },
      }),
      watchSight(),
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
      onContextLost: (lost) => {
        if (!over) showLost(lost);
      },
    });
    shown = { view, index: createGraphIndex(input) };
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
