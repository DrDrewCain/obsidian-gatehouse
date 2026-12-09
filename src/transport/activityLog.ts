import { closeSync, constants, lstatSync, openSync, renameSync, writeFileSync } from 'node:fs';
import type { ErrorCode } from '../shared/protocol';

export type ActivityEntry = { readonly time: string; readonly client: string; readonly method: string; readonly path?: string; readonly ok: boolean; readonly code?: ErrorCode; readonly changeId?: string };
export type ActivityLog = { readonly record: (entry: ActivityEntry) => void; readonly recent: () => readonly ActivityEntry[] };

const FILE_MODE = 0o600;
const APPEND_FLAGS = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;
const ROTATED_SUFFIX = '.1';

const allowedKeys = (entry: ActivityEntry): ActivityEntry => ({
  time: entry.time,
  client: entry.client,
  method: entry.method,
  ...(entry.path === undefined ? {} : { path: entry.path }),
  ok: entry.ok,
  ...(entry.code === undefined ? {} : { code: entry.code }),
  ...(entry.changeId === undefined ? {} : { changeId: entry.changeId }),
});

const regularFileSize = (file: string): number => {
  const stats = lstatSync(file, { throwIfNoEntry: false });
  return stats !== undefined && stats.isFile() ? stats.size : 0;
};

const rotateIfFull = (file: string, maxBytes: number, lineBytes: number): void => {
  const size = regularFileSize(file);
  if (size === 0 || size + lineBytes <= maxBytes) return;
  renameSync(file, `${file}${ROTATED_SUFFIX}`);
};

const appendLine = (file: string, line: string): void => {
  const fd = openSync(file, APPEND_FLAGS, FILE_MODE);
  try {
    writeFileSync(fd, line, 'utf8');
  } finally {
    closeSync(fd);
  }
};

const reportFailure = (onWriteFailure: () => void): void => {
  try {
    onWriteFailure();
  } catch {
    return;
  }
};

export const createActivityLog = (file: string, maxBytes: number, memoryEntries: number, onWriteFailure: () => void): ActivityLog => {
  const entries: ActivityEntry[] = [];

  const remember = (entry: ActivityEntry): void => {
    entries.push(entry);
    if (entries.length > memoryEntries) entries.splice(0, entries.length - memoryEntries);
  };

  const write = (entry: ActivityEntry): void => {
    const line = `${JSON.stringify(entry)}\n`;
    rotateIfFull(file, maxBytes, Buffer.byteLength(line, 'utf8'));
    appendLine(file, line);
  };

  const record = (entry: ActivityEntry): void => {
    const kept = allowedKeys(entry);
    remember(kept);
    try {
      write(kept);
    } catch {
      reportFailure(onWriteFailure);
    }
  };

  return { record, recent: () => [...entries] };
};
