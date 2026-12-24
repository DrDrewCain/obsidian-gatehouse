import { describe, expect, it } from 'vitest';
import { createJournal, isUndoable } from '../../src/core/journal';
import type { JournalEntry, NewJournalEntry } from '../../src/core/journal';
import { allows, requiredLevel } from '../../src/core/levels';
import { LIMITS } from '../../src/shared/protocol';
import type { Level, Method } from '../../src/shared/protocol';

const SIX_BYTES = 'abcdef';
const AFTER_SHA256 = 'a'.repeat(64);

const idOf = (count: number): string => count.toString(16).padStart(12, '0');

const entryOf = (count: number, changes: Partial<NewJournalEntry> = {}): NewJournalEntry => ({
  id: idOf(count),
  time: new Date(count * 1000).toISOString(),
  client: 'agent-one',
  session: '0123456789ab',
  method: 'notes.append',
  path: `Notes/n${count}.md`,
  created: false,
  before: `before ${count}`,
  afterSha256: AFTER_SHA256,
  ...changes,
});

const summaryOf = (entry: NewJournalEntry, undoable: boolean, undone: boolean) => ({
  id: entry.id,
  time: entry.time,
  client: entry.client,
  method: entry.method,
  path: entry.path,
  undoable,
  undone,
});

describe('createJournal', () => {
  it('lists entries newest first, with their summaries', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    const entries = [entryOf(1), entryOf(2, { method: 'notes.create', created: true, before: null }), entryOf(3, { client: 'agent-two' })];
    entries.forEach(journal.add);
    expect(journal.list(10)).toEqual([...entries].reverse().map((entry) => summaryOf(entry, true, false)));
  });

  it('gives as many entries as list asks for', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    [1, 2, 3].map((count) => entryOf(count)).forEach(journal.add);
    expect(journal.list(2).map((summary) => summary.id)).toEqual([idOf(3), idOf(2)]);
  });

  it('keeps the whole entry, not yet undone', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    journal.add(entryOf(1));
    expect(journal.get(idOf(1))).toEqual({ ...entryOf(1), undone: false });
    expect(journal.get(idOf(2))).toBeNull();
  });

  it('removes the first entry when the 101st is added', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    const count = LIMITS.journalMaxEntries + 1;
    Array.from({ length: count }, (_, index) => entryOf(index + 1)).forEach(journal.add);
    expect(journal.get(idOf(1))).toBeNull();
    expect(journal.get(idOf(2))).not.toBeNull();
    const listed = journal.list(count);
    expect(listed).toHaveLength(LIMITS.journalMaxEntries);
    expect(listed.at(0)?.id).toBe(idOf(count));
    expect(listed.at(-1)?.id).toBe(idOf(2));
  });

  it('keeps the earlier content of the newest entry only, when three of 6 bytes pass 10 bytes', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 10);
    [1, 2, 3].map((count) => entryOf(count, { before: SIX_BYTES })).forEach(journal.add);
    expect(journal.get(idOf(3))?.before).toBe(SIX_BYTES);
    expect(journal.get(idOf(2))?.before).toBeNull();
    expect(journal.get(idOf(1))?.before).toBeNull();
    expect(journal.list(10).map((summary) => [summary.id, summary.undoable])).toEqual([
      [idOf(3), true],
      [idOf(2), false],
      [idOf(1), false],
    ]);
  });

  it('counts the earlier contents in bytes of UTF-8', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 10);
    [1, 2].map((count) => entryOf(count, { before: '\u00e9\u00e9\u00e9' })).forEach(journal.add);
    expect(journal.get(idOf(2))?.before).toBe('\u00e9\u00e9\u00e9');
    expect(journal.get(idOf(1))?.before).toBeNull();
  });

  it('drops the earlier content of a newest entry that is larger than the limit on its own', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 4);
    journal.add(entryOf(1, { before: SIX_BYTES }));
    expect(journal.get(idOf(1))?.before).toBeNull();
  });

  it('no longer counts the bytes of an entry that was removed', () => {
    const journal = createJournal(2, 10);
    journal.add(entryOf(1, { before: SIX_BYTES }));
    journal.add(entryOf(2, { method: 'notes.create', created: true, before: null }));
    journal.add(entryOf(3, { method: 'notes.create', created: true, before: null }));
    journal.add(entryOf(4, { before: SIX_BYTES }));
    expect(journal.get(idOf(4))?.before).toBe(SIX_BYTES);
  });

  it('keeps a created entry undoable when bytes are dropped', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 10);
    journal.add(entryOf(1, { method: 'notes.create', created: true, before: null }));
    [2, 3, 4].map((count) => entryOf(count, { before: SIX_BYTES })).forEach(journal.add);
    expect(journal.list(10).map((summary) => [summary.id, summary.undoable])).toEqual([
      [idOf(4), true],
      [idOf(3), false],
      [idOf(2), false],
      [idOf(1), true],
    ]);
  });

  it('keeps an empty earlier content, which is undoable', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 10);
    journal.add(entryOf(1, { before: '' }));
    [2, 3].map((count) => entryOf(count, { before: SIX_BYTES })).forEach(journal.add);
    expect(journal.get(idOf(1))?.before).toBe('');
    expect(journal.list(10).map((summary) => [summary.id, summary.undoable])).toEqual([
      [idOf(3), true],
      [idOf(2), false],
      [idOf(1), true],
    ]);
  });

  it('makes an entry not undoable once it is marked undone', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    journal.add(entryOf(1));
    journal.add(entryOf(2));
    journal.markUndone(idOf(1));
    expect(journal.get(idOf(1))).toEqual({ ...entryOf(1), undone: true });
    expect(journal.list(10)).toEqual([summaryOf(entryOf(2), true, false), summaryOf(entryOf(1), false, true)]);
  });

  it('gives the newest undoable entry, skipping undone and not undoable ones', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, 10);
    journal.add(entryOf(1, { before: SIX_BYTES }));
    journal.add(entryOf(2, { before: SIX_BYTES }));
    journal.add(entryOf(3, { method: 'notes.create', created: true, before: null }));
    journal.markUndone(idOf(3));
    expect(journal.latestUndoable()).toEqual({ ...entryOf(2, { before: SIX_BYTES }), undone: false });
    journal.markUndone(idOf(2));
    expect(journal.latestUndoable()).toBeNull();
  });

  it('is empty once cleared', () => {
    const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
    [1, 2].map((count) => entryOf(count)).forEach(journal.add);
    journal.clear();
    expect(journal.list(10)).toEqual([]);
    expect(journal.get(idOf(1))).toBeNull();
    expect(journal.latestUndoable()).toBeNull();
  });
});

describe('isUndoable', () => {
  const base: JournalEntry = { ...entryOf(1), undone: false };

  it.each([
    { name: 'a change with its earlier content', entry: base, undoable: true },
    { name: 'a change with an empty earlier content', entry: { ...base, before: '' }, undoable: true },
    { name: 'a change whose earlier content was dropped', entry: { ...base, before: null }, undoable: false },
    { name: 'a create', entry: { ...base, created: true, before: null }, undoable: true },
    { name: 'an undone change', entry: { ...base, undone: true }, undoable: false },
    { name: 'an undone create', entry: { ...base, created: true, before: null, undone: true }, undoable: false },
  ])('is $undoable for $name', ({ entry, undoable }) => {
    expect(isUndoable(entry)).toBe(undoable);
  });
});

describe('levels', () => {
  const readMethods: readonly Exclude<Method, 'hello'>[] = ['vault.info', 'notes.list', 'notes.search', 'notes.read', 'notes.open', 'changes.list', 'lessons.recall', 'lessons.review'];
  const editMethods: readonly Exclude<Method, 'hello'>[] = [
    'notes.create',
    'notes.append',
    'notes.insertAfterHeading',
    'notes.replace',
    'notes.setProperty',
    'changes.undo',
    'lessons.remember',
    'lessons.mark',
  ];

  it.each(readMethods)('%s needs the read level', (method) => {
    expect(requiredLevel(method)).toBe('read');
  });

  it.each(editMethods)('%s needs the edit level', (method) => {
    expect(requiredLevel(method)).toBe('edit');
  });

  it.each<{ readonly current: Level; readonly required: 'read' | 'edit'; readonly allowed: boolean }>([
    { current: 'off', required: 'read', allowed: false },
    { current: 'off', required: 'edit', allowed: false },
    { current: 'read', required: 'read', allowed: true },
    { current: 'read', required: 'edit', allowed: false },
    { current: 'edit', required: 'read', allowed: true },
    { current: 'edit', required: 'edit', allowed: true },
  ])('level $current allows $required: $allowed', ({ current, required, allowed }) => {
    expect(allows(current, required)).toBe(allowed);
  });
});
