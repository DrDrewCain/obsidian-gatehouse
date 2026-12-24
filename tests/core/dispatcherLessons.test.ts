import { describe, expect, it } from 'vitest';
import { codeOf, createWorld } from './dispatcherWorld';

const NOTE = '# A\n\nalpha\n';

describe('the guard of the lessons folder', () => {
  const requestsFor = (path: string) => [
    { method: 'notes.create', params: { path: path.replace('a.md', 'new.md'), content: 'x' } },
    { method: 'notes.append', params: { path, content: 'x' } },
    { method: 'notes.insertAfterHeading', params: { path, heading: 'A', content: 'x' } },
    { method: 'notes.replace', params: { path, oldText: 'alpha', newText: 'omega' } },
    { method: 'notes.setProperty', params: { path, key: 'confirmed', value: true } },
  ];
  const world = (lessonsFolder: string | null = 'Lessons') =>
    createWorld({
      notes: { 'Lessons/a.md': NOTE, 'lessons/a.md': NOTE, 'Lessons/Sub/a.md': NOTE, 'Alias/a.md': NOTE, 'Notes/a.md': NOTE, 'Lessons more/a.md': NOTE },
      files: ['/vault/Lessons/a.md', '/vault/Lessons/Sub/a.md', '/vault/Notes/a.md', '/vault/Lessons more/a.md'],
      links: { '/vault/Alias': '/vault/Lessons' },
      lessonsFolder,
    });

  it.each(['Lessons/a.md', 'Lessons/Sub/a.md', 'lessons/a.md', 'LES\u017fONS/a.md', 'Les\u200bsons/a.md', 'Alias/a.md'].flatMap(requestsFor))(
    'refuses $method for $params.path and changes nothing',
    async ({ method, params }) => {
      const made = world();
      const before = made.vault.contents();
      expect(codeOf(await made.handle(method, params))).toBe('FORBIDDEN_PATH');
      expect(made.vault.contents()).toEqual(before);
    },
  );

  it.each(['Notes/a.md', 'Lessons more/a.md'].flatMap(requestsFor))('lets $method through for $params.path', async ({ method, params }) => {
    expect(codeOf(await world().handle(method, params))).toBeNull();
  });

  it.each(requestsFor('Lessons/a.md'))('does not refuse $method for a folder called Lessons when lessons are off', async ({ method, params }) => {
    expect(codeOf(await world(null).handle(method, params))).toBeNull();
  });

  it('follows a link when the lessons folder is itself one', async () => {
    const made = createWorld({ notes: { 'Real/a.md': NOTE }, links: { '/vault/Lessons': '/vault/Real' } });
    expect(codeOf(await made.handle('notes.append', { path: 'Real/a.md', content: 'x' }))).toBe('FORBIDDEN_PATH');
  });

  it('leaves reading and searching as they are', async () => {
    const made = world();
    expect(codeOf(await made.handle('notes.read', { path: 'Lessons/a.md' }))).toBeNull();
    expect((await made.handle('notes.search', { query: 'alpha', folder: 'Lessons/Sub' })).outcome).toMatchObject({ ok: true, value: { matches: [{ path: 'Lessons/Sub/a.md' }] } });
  });
});
