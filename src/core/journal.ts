import type { ChangeSummary, Method } from '../shared/protocol';
import { utf8Length } from './utf8';

export type JournalEntry = {
  readonly id: string;
  readonly time: string;
  readonly client: string;
  readonly session: string;
  readonly method: Method;
  readonly path: string;
  readonly created: boolean;
  readonly before: string | null;
  readonly afterSha256: string;
  readonly undone: boolean;
};
export type NewJournalEntry = Omit<JournalEntry, 'undone'>;
export type Journal = {
  readonly add: (entry: NewJournalEntry) => void;
  readonly get: (id: string) => JournalEntry | null;
  readonly latestUndoable: () => JournalEntry | null;
  readonly markUndone: (id: string) => void;
  readonly list: (limit: number) => readonly ChangeSummary[];
  readonly clear: () => void;
};

type Kept = { readonly entry: JournalEntry; readonly beforeBytes: number };

export const isUndoable = (entry: JournalEntry): boolean => !entry.undone && (entry.created || entry.before !== null);

const keptOf = (entry: NewJournalEntry): Kept => ({
  entry: { ...entry, undone: false },
  beforeBytes: entry.before === null ? 0 : utf8Length(entry.before),
});

const withoutBefore = (kept: Kept): Kept => ({ entry: { ...kept.entry, before: null }, beforeBytes: 0 });

const undoneOf = (kept: Kept): Kept => ({ ...kept, entry: { ...kept.entry, undone: true } });

const summaryOf = (entry: JournalEntry): ChangeSummary => ({
  id: entry.id,
  time: entry.time,
  client: entry.client,
  method: entry.method,
  path: entry.path,
  undoable: isUndoable(entry),
  undone: entry.undone,
});

const totalBytes = (entries: readonly Kept[]): number => entries.reduce((total, kept) => total + kept.beforeBytes, 0);

const withinBytes = (entries: readonly Kept[], maxBytes: number): readonly Kept[] => {
  let excess = totalBytes(entries) - maxBytes;
  const trimmed: Kept[] = [];
  for (const kept of entries) {
    const drops = excess > 0 && kept.beforeBytes > 0;
    trimmed.push(drops ? withoutBefore(kept) : kept);
    if (drops) excess -= kept.beforeBytes;
  }
  return trimmed;
};

const newestFirst = (entries: readonly Kept[]): readonly JournalEntry[] => entries.map((kept) => kept.entry).reverse();

export const createJournal = (maxEntries: number, maxBytes: number): Journal => {
  let entries: readonly Kept[] = [];

  return {
    add: (entry) => {
      const added = [...entries, keptOf(entry)];
      entries = withinBytes(added.slice(Math.max(0, added.length - maxEntries)), maxBytes);
    },
    get: (id) => entries.find((kept) => kept.entry.id === id)?.entry ?? null,
    latestUndoable: () => newestFirst(entries).find(isUndoable) ?? null,
    markUndone: (id) => {
      entries = entries.map((kept) => (kept.entry.id === id ? undoneOf(kept) : kept));
    },
    list: (limit) => newestFirst(entries).slice(0, limit).map(summaryOf),
    clear: () => {
      entries = [];
    },
  };
};
