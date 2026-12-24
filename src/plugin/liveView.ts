import { ItemView } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { READ_EXTENSIONS } from '../core/pathPolicy';
import { shownPath } from './describe';
import { whoIsHere } from './liveStore';
import type { FeedLine, LiveClient, LiveSnapshot, LiveStore, Presence } from './liveStore';

export const LIVE_VIEW_TYPE = 'gatehouse-live';

export type LiveViewDeps = {
  readonly store: LiveStore;
  readonly undoableIds: () => readonly string[];
  readonly undo: (changeId: string) => Promise<void>;
  readonly open: (path: string) => Promise<void>;
};

type Row = { readonly element: HTMLElement; readonly changeId: string | null; undo: HTMLButtonElement | null };
type Regions = { readonly clients: HTMLElement; readonly feed: HTMLElement };

const DISPLAY_TEXT = 'Gatehouse';
const ICON = 'door-open';
const REDRAW_MS = 1000;
const OWN_NAME = 'You';

const nothing = (): void => undefined;

const element = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
  const made = doc.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
};

const button = (doc: Document, className: string, text: string, onClick: () => void): HTMLButtonElement => {
  const made = element(doc, 'button', className, text);
  made.type = 'button';
  made.addEventListener('click', onClick);
  return made;
};

const dot = (doc: Document, colour: number): HTMLElement => {
  const made = element(doc, 'span', `gatehouse-dot gatehouse-colour-${colour}`);
  made.setAttribute('aria-hidden', 'true');
  return made;
};

const clientItem = (doc: Document, client: LiveClient): HTMLElement => {
  const item = element(doc, 'li', 'gatehouse-client');
  item.append(dot(doc, client.colour), element(doc, 'span', 'gatehouse-name', client.name));
  if (client.doing !== null) item.append(element(doc, 'span', 'gatehouse-doing', client.doing));
  return item;
};

const goneItem = (doc: Document, { name, colour, text }: Presence['left'][number]): HTMLElement => {
  const item = element(doc, 'li', 'gatehouse-gone');
  item.append(dot(doc, colour), element(doc, 'span', 'gatehouse-name', name), element(doc, 'span', 'gatehouse-when', text));
  return item;
};

const isNotePath = (path: string): boolean => READ_EXTENSIONS.some((extension) => path.toLowerCase().endsWith(`.${extension}`));

const placeOf = (doc: Document, path: string, open: (path: string) => void): HTMLElement => {
  const shown = shownPath(path);
  if (!isNotePath(path)) return element(doc, 'span', 'gatehouse-place', shown);
  const place = element(doc, 'span', 'gatehouse-place');
  place.append(button(doc, 'gatehouse-path', shown, () => open(path)));
  return place;
};

const refusedText = (doc: Document, { path, text }: FeedLine, open: (path: string) => void): HTMLElement => {
  if (path === null) return element(doc, 'span', 'gatehouse-text', text);
  const whole = element(doc, 'span', 'gatehouse-text');
  whole.append(element(doc, 'span', 'gatehouse-words', text), placeOf(doc, path, open));
  return whole;
};

const lineText = (doc: Document, line: FeedLine, open: (path: string) => void): HTMLElement => {
  if (!line.ok) return refusedText(doc, line, open);
  const { path, text } = line;
  if (path === null || !isNotePath(path)) return element(doc, 'span', 'gatehouse-text', text);
  const shown = shownPath(path);
  if (!text.endsWith(shown)) return element(doc, 'span', 'gatehouse-text', text);
  const whole = element(doc, 'span', 'gatehouse-text');
  whole.append(
    element(doc, 'span', 'gatehouse-words', text.slice(0, -shown.length)),
    button(doc, 'gatehouse-path', shown, () => open(path)),
  );
  return whole;
};

export class GatehouseLiveView extends ItemView {
  override navigation = false;
  readonly #deps: LiveViewDeps;
  readonly #rows = new Map<FeedLine, Row>();
  #regions: Regions | null = null;
  #leaveStore: () => void = nothing;
  #cancelFrame: (() => void) | null = null;
  #cancelTimer: () => void = nothing;

  constructor(leaf: WorkspaceLeaf, deps: LiveViewDeps) {
    super(leaf);
    this.#deps = deps;
  }

  override getViewType(): string {
    return LIVE_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return DISPLAY_TEXT;
  }

  override getIcon(): string {
    return ICON;
  }

  override async onOpen(): Promise<void> {
    const doc = this.contentEl.ownerDocument;
    const clients = element(doc, 'ul', 'gatehouse-clients');
    const feed = element(doc, 'ul', 'gatehouse-feed');
    const panel = element(doc, 'div', 'gatehouse-live');
    panel.append(element(doc, 'h2', 'gatehouse-heading', 'Who is here'), clients, element(doc, 'h2', 'gatehouse-heading', 'Activity'), feed);
    this.contentEl.replaceChildren(panel);
    this.#regions = { clients, feed };
    this.#leaveStore = this.#deps.store.subscribe(() => this.#schedule());
    this.#draw(this.#regions);
  }

  override async onClose(): Promise<void> {
    this.#leaveStore();
    this.#cancelFrame?.();
    this.#cancelFrame = null;
    this.#cancelTimer();
    this.#regions = null;
    this.#rows.clear();
    this.contentEl.replaceChildren();
  }

  #window(): Window {
    return this.contentEl.ownerDocument.defaultView ?? window;
  }

  #schedule(): void {
    const regions = this.#regions;
    if (regions === null || this.#cancelFrame !== null) return;
    const win = this.#window();
    const frame = win.requestAnimationFrame(() => {
      this.#cancelFrame = null;
      this.#draw(regions);
    });
    this.#cancelFrame = () => win.cancelAnimationFrame(frame);
  }

  #draw({ clients, feed }: Regions): void {
    const snapshot = this.#deps.store.snapshot();
    this.#drawClients(clients, snapshot);
    this.#drawFeed(feed, snapshot.feed);
    this.#cancelTimer();
    this.#cancelTimer = snapshot.clients.some((client) => client.doing !== null) ? this.#drawAgainLater() : nothing;
  }

  #drawAgainLater(): () => void {
    const win = this.#window();
    const timer = win.setTimeout(() => this.#schedule(), REDRAW_MS);
    return () => win.clearTimeout(timer);
  }

  #drawClients(list: HTMLElement, snapshot: LiveSnapshot): void {
    const doc = list.ownerDocument;
    const { nobody, left } = whoIsHere(snapshot);
    list.replaceChildren(
      ...(nobody === null ? [] : [element(doc, 'li', 'gatehouse-empty', nobody)]),
      ...snapshot.clients.map((client) => clientItem(doc, client)),
      ...left.map((gone) => goneItem(doc, gone)),
    );
  }

  #drawFeed(list: HTMLElement, feed: readonly FeedLine[]): void {
    const kept = new Set(feed);
    for (const [line, row] of [...this.#rows]) {
      if (kept.has(line)) continue;
      row.element.remove();
      this.#rows.delete(line);
    }
    const undoable = new Set(this.#deps.undoableIds());
    for (const line of [...feed].reverse()) this.#updateUndo(this.#rows.get(line) ?? this.#addRow(list, line), undoable);
  }

  #addRow(list: HTMLElement, line: FeedLine): Row {
    const doc = list.ownerDocument;
    const item = element(doc, 'li', line.ok ? 'gatehouse-line' : 'gatehouse-line gatehouse-refused');
    if (!line.own) item.append(dot(doc, line.colour));
    const name = line.own ? OWN_NAME : line.client;
    if (name !== null) item.append(element(doc, 'span', 'gatehouse-name', name));
    item.append(lineText(doc, line, (path) => void this.#deps.open(path)));
    list.prepend(item);
    const row: Row = { element: item, changeId: line.changeId, undo: null };
    this.#rows.set(line, row);
    return row;
  }

  #updateUndo(row: Row, undoable: ReadonlySet<string>): void {
    const { changeId } = row;
    if (changeId === null || !undoable.has(changeId)) {
      row.undo?.remove();
      row.undo = null;
      return;
    }
    if (row.undo !== null) return;
    const undo = button(row.element.ownerDocument, 'gatehouse-undo', 'Undo', () => void this.#undo(undo, changeId));
    row.undo = undo;
    row.element.append(undo);
  }

  async #undo(undo: HTMLButtonElement, changeId: string): Promise<void> {
    undo.disabled = true;
    try {
      await this.#deps.undo(changeId);
    } finally {
      undo.disabled = false;
    }
  }
}
