import { READ_EXTENSIONS } from '../../src/core/pathPolicy';
import type { Clock, NoteStat, VaultPort } from '../../src/core/ports';
import { utf8Length } from '../../src/core/utf8';
import { ok } from '../../src/shared/result';

export type FakeVault = VaultPort & {
  readonly contents: () => Readonly<Record<string, string>>;
  readonly calls: () => readonly string[];
  readonly opened: () => readonly string[];
  readonly trashed: () => readonly string[];
};

type StoredFile = { readonly content: string; readonly mtime: number };

const FAKE_VAULT_NAME = 'Fake vault';

const isNote = (path: string): boolean => {
  const dot = path.lastIndexOf('.');
  return dot !== -1 && READ_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
};

const nextMicrotask = (): Promise<void> => Promise.resolve();

export const createFakeVault = (initial: Readonly<Record<string, string>>, clock: Clock, onRead?: () => void): FakeVault => {
  const files = new Map<string, StoredFile>(Object.entries(initial).map(([path, content]) => [path, { content, mtime: clock.now() }]));
  const called: string[] = [];
  const openedNotes: string[] = [];
  const trashedNotes: string[] = [];

  const record = (name: string): void => {
    called.push(name);
  };

  const fileAt = (path: string): StoredFile => {
    const file = files.get(path);
    if (file === undefined) throw new Error('No file is at the path.');
    return file;
  };

  const write = (path: string, content: string): void => {
    files.set(path, { content, mtime: clock.now() });
  };

  const statOf = (path: string, file: StoredFile): NoteStat => ({ path, size: utf8Length(file.content), mtime: file.mtime });

  const isFolder = (path: string): boolean => [...files.keys()].some((filePath) => filePath.startsWith(`${path}/`));

  return {
    name: FAKE_VAULT_NAME,
    listNotes: () => {
      record('listNotes');
      return [...files.entries()].filter(([path]) => isNote(path)).map(([path, file]) => statOf(path, file));
    },
    stat: (path) => {
      record('stat');
      const file = files.get(path);
      return file === undefined ? null : statOf(path, file);
    },
    exists: (path) => {
      record('exists');
      return files.has(path) || isFolder(path);
    },
    read: async (path) => {
      record('read');
      await nextMicrotask();
      const { content } = fileAt(path);
      onRead?.();
      return content;
    },
    create: async (path, content) => {
      record('create');
      if (files.has(path) || isFolder(path)) throw new Error('Something is already at the path.');
      write(path, content);
    },
    modify: async (path, change) => {
      record('modify');
      await nextMicrotask();
      const before = fileAt(path).content;
      const changed = change(before);
      if (!changed.ok) return changed;
      write(path, changed.value);
      return ok({ before, after: changed.value });
    },
    setProperty: async (path, key, value) => {
      record('setProperty');
      const before = fileAt(path).content;
      const after = `${key}=${JSON.stringify(value)}\n${before}`;
      write(path, after);
      return { before, after };
    },
    trash: async (path) => {
      record('trash');
      fileAt(path);
      files.delete(path);
      trashedNotes.push(path);
    },
    open: async (path, heading) => {
      record('open');
      fileAt(path);
      openedNotes.push(heading === null ? path : `${path}#${heading}`);
    },
    show: async (path) => {
      record('show');
      fileAt(path);
      openedNotes.push(path);
    },
    contents: () => Object.fromEntries([...files.entries()].map(([path, file]) => [path, file.content])),
    calls: () => [...called],
    opened: () => [...openedNotes],
    trashed: () => [...trashedNotes],
  };
};
