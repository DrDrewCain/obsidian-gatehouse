import { quoted, visible } from './describe';
import type { ClientPlace } from './whereabouts';

export type NoteTab = { readonly path: string; readonly contentEl: HTMLElement };
export type NameTags = { readonly draw: (tabs: readonly NoteTab[], places: readonly ClientPlace[]) => void; readonly clear: () => void };

type Tag = { readonly element: HTMLElement; readonly heading: HTMLElement };
type Drawn = { readonly layer: HTMLElement; readonly row: HTMLElement; readonly tags: Map<string, Tag> };

const made = (doc: Document, tag: 'div' | 'span', className: string): HTMLElement => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const makeDrawn = (doc: Document): Drawn => {
  const layer = made(doc, 'div', 'gatehouse-tags');
  const row = made(doc, 'div', 'gatehouse-tag-row');
  layer.append(row);
  return { layer, row, tags: new Map() };
};

const makeTag = (doc: Document, { client, colour }: ClientPlace): Tag => {
  const element = made(doc, 'span', 'gatehouse-tag');
  const name = made(doc, 'span', `gatehouse-tag-name gatehouse-colour-${colour}`);
  name.textContent = quoted(visible(client));
  const heading = made(doc, 'span', 'gatehouse-tag-heading');
  element.append(name, heading);
  return { element, heading };
};

const update = ({ element, heading }: Tag, place: ClientPlace): void => {
  const className = place.working ? 'gatehouse-tag gatehouse-tag-working' : 'gatehouse-tag';
  const text = place.heading === null ? '' : ` · ${visible(place.heading)}`;
  if (element.className !== className) element.className = className;
  if (heading.textContent !== text) heading.textContent = text;
};

const holds = (row: HTMLElement, elements: readonly HTMLElement[]): boolean =>
  row.children.length === elements.length && elements.every((element, index) => row.children[index] === element);

const paint = (doc: Document, { row, tags }: Drawn, places: readonly ClientPlace[]): void => {
  const elements = places.map((place) => {
    const tag = tags.get(place.client) ?? makeTag(doc, place);
    tags.set(place.client, tag);
    update(tag, place);
    return tag.element;
  });
  for (const client of [...tags.keys()]) if (!places.some((place) => place.client === client)) tags.delete(client);
  if (!holds(row, elements)) row.replaceChildren(...elements);
};

export const createNameTags = (): NameTags => {
  const drawn = new Map<HTMLElement, Drawn>();

  const erase = (contentEl: HTMLElement): void => {
    drawn.get(contentEl)?.layer.remove();
    drawn.delete(contentEl);
  };

  const drawIn = ({ path, contentEl }: NoteTab, places: readonly ClientPlace[]): void => {
    const here = places.filter((place) => place.path === path);
    if (here.length === 0) {
      erase(contentEl);
      return;
    }
    const own = drawn.get(contentEl) ?? makeDrawn(contentEl.ownerDocument);
    drawn.set(contentEl, own);
    paint(contentEl.ownerDocument, own, here);
    if (contentEl.children[0] !== own.layer) contentEl.prepend(own.layer);
  };

  const clear = (): void => {
    for (const contentEl of [...drawn.keys()]) erase(contentEl);
  };

  return {
    draw: (tabs, places) => {
      const given = new Set(tabs.map(({ contentEl }) => contentEl));
      for (const contentEl of [...drawn.keys()]) if (!given.has(contentEl)) erase(contentEl);
      for (const tab of tabs) drawIn(tab, places);
    },
    clear,
  };
};
