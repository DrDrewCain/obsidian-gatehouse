import { App, MarkdownView } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { colourFor } from '../../src/plugin/liveStore';
import { createNameTags } from '../../src/plugin/nameTags';
import type { NameTags, NoteTab } from '../../src/plugin/nameTags';
import type { ClientPlace } from '../../src/plugin/whereabouts';
import { FakeElement } from '../fakes/dom';
import { controlsOf } from '../fakes/obsidian';

const LAYER = 'gatehouse-tags';
const TAG = 'gatehouse-tag';

type World = { readonly tags: NameTags; readonly tabs: () => readonly NoteTab[]; readonly areas: () => readonly FakeElement[] };

const setUp = (...paths: readonly string[]): World => {
  const app = new App();
  const controls = controlsOf(app);
  for (const path of new Set(paths)) controls.addNote(path, 'text\n');
  for (const path of paths) controls.showInView(path, null);
  const tabs = (): readonly NoteTab[] => {
    const found: NoteTab[] = [];
    app.workspace.iterateAllLeaves(({ view }) => {
      if (view instanceof MarkdownView && view.file !== null) found.push({ path: view.file.path, contentEl: view.contentEl });
    });
    return found;
  };
  return { tags: createNameTags(), tabs, areas: () => controls.noteAreas().map((area) => area.contentEl) };
};

const at = (path: string, changes: Partial<ClientPlace> = {}): ClientPlace => ({ client: 'claude-code', colour: colourFor('claude-code'), path, heading: null, working: true, ...changes });

const draw = (world: World, places: readonly ClientPlace[]): void => world.tags.draw(world.tabs(), places);

const area = (world: World, index = 0): FakeElement => {
  const found = world.areas()[index];
  if (found === undefined) throw new Error('no such tab');
  return found;
};

const texts = (world: World, index = 0): readonly string[] => area(world, index).all(TAG).map((tag) => tag.textContent);

const appOwn = (element: FakeElement): FakeElement => {
  const child = element.ownerDocument.createElement('div');
  element.append(child);
  return child;
};

describe('the name tags of a note', () => {
  it('name the client in quotation marks, in its colour, then the heading', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md', { heading: 'Method' })]);
    expect(texts(world)).toEqual(['“claude-code” · Method']);
    expect(area(world).all('gatehouse-tag-name').map((name) => [name.textContent, name.className])).toEqual([
      ['“claude-code”', `gatehouse-tag-name gatehouse-colour-${colourFor('claude-code')}`],
    ]);
  });

  it('leave the heading out when there is none', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md')]);
    expect(texts(world)).toEqual(['“claude-code”']);
  });

  it('write characters that hide or turn text as their codes, and markup as it stands', () => {
    const world = setUp('Notes/a.md');
    const turn = String.fromCodePoint(0x202e);
    const separator = String.fromCodePoint(0x2028);
    draw(world, [at('Notes/a.md', { client: `a${turn}“b`, heading: `<b>x</b>${separator}**y**\n` })]);
    expect(texts(world)).toEqual(['“a<U+202E><U+201C>b” · <b>x</b><U+2028>**y**<U+000A>']);
  });

  it('are one for each client on the note, and show only on its tabs', () => {
    const world = setUp('Notes/a.md', 'Notes/b.md', 'Notes/a.md');
    draw(world, [at('Notes/a.md'), at('Notes/a.md', { client: 'scribe' })]);
    expect([texts(world, 0), texts(world, 1), texts(world, 2)]).toEqual([['“claude-code”', '“scribe”'], [], ['“claude-code”', '“scribe”']]);
    expect(area(world, 1).children).toEqual([]);
  });

  it('sit in one element of ours that is the first child, and nothing of the app is changed', () => {
    const world = setUp('Notes/a.md');
    const editing = appOwn(area(world));
    const reading = appOwn(area(world));
    draw(world, [at('Notes/a.md')]);
    expect(area(world).children.map((child) => child.className)).toEqual([LAYER, '', '']);
    expect(area(world).children.slice(1)).toEqual([editing, reading]);
    expect([area(world).className, area(world).style, area(world).attributes.size]).toEqual(['', {}, 0]);
  });

  it('are put first again when the app has put something in front', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md')]);
    area(world).prepend(area(world).ownerDocument.createElement('div'));
    draw(world, [at('Notes/a.md')]);
    expect(area(world).children.map((child) => child.className)).toEqual([LAYER, '']);
  });

  it('are bright while the client works there and dim while it rests, on the same element', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md')]);
    const [tag] = area(world).all(TAG);
    expect(tag?.className).toBe('gatehouse-tag gatehouse-tag-working');
    draw(world, [at('Notes/a.md', { working: false })]);
    expect(area(world).all(TAG)).toEqual([tag]);
    expect(area(world).all(TAG)[0]).toBe(tag);
    expect(tag?.className).toBe('gatehouse-tag');
  });

  it('change nothing when drawn twice with the same input', () => {
    const world = setUp('Notes/a.md');
    const places = [at('Notes/a.md', { heading: 'Method' }), at('Notes/a.md', { client: 'scribe' })];
    draw(world, places);
    const before = area(world).all(TAG);
    const changes = [
      vi.spyOn(FakeElement.prototype, 'append'),
      vi.spyOn(FakeElement.prototype, 'prepend'),
      vi.spyOn(FakeElement.prototype, 'replaceChildren'),
      vi.spyOn(FakeElement.prototype, 'remove'),
      vi.spyOn(FakeElement.prototype, 'textContent', 'set'),
    ];
    draw(world, places);
    expect(changes.map((change) => change.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    expect(area(world).all(TAG).map((tag, index) => tag === before[index])).toEqual([true, true]);
    vi.restoreAllMocks();
  });

  it('follow a change of heading and of who is there', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md', { heading: 'Method' }), at('Notes/a.md', { client: 'scribe' })]);
    draw(world, [at('Notes/a.md', { heading: 'Results' })]);
    expect(texts(world)).toEqual(['“claude-code” · Results']);
    draw(world, [at('Notes/a.md'), at('Notes/a.md', { client: 'scribe' })]);
    expect(texts(world)).toEqual(['“claude-code”', '“scribe”']);
  });

  it('leave no element of ours in a tab with no client on its note', () => {
    const world = setUp('Notes/a.md');
    const own = appOwn(area(world));
    draw(world, [at('Notes/a.md')]);
    draw(world, [at('Notes/b.md')]);
    expect(area(world).children).toEqual([own]);
  });

  it('are taken out of a tab that is no longer given', () => {
    const world = setUp('Notes/a.md');
    draw(world, [at('Notes/a.md')]);
    world.tags.draw([], [at('Notes/a.md')]);
    expect(area(world).children).toEqual([]);
  });

  it('are all removed at once, and can be drawn again', () => {
    const world = setUp('Notes/a.md', 'Notes/b.md');
    draw(world, [at('Notes/a.md'), at('Notes/b.md', { client: 'scribe' })]);
    world.tags.clear();
    expect(world.areas().map((element) => element.children)).toEqual([[], []]);
    draw(world, [at('Notes/a.md')]);
    expect(texts(world)).toEqual(['“claude-code”']);
  });
});
