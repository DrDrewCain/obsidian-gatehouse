import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import type { RealLocation, RealPathPort } from '../core/ports';

const NOTHING_THERE: readonly string[] = ['ENOENT', 'ENOTDIR'];
const ABSENT: RealLocation = { kind: 'absent' };
const UNRESOLVED: RealLocation = { kind: 'unresolved' };

const errorCode = (error: unknown): unknown => (error instanceof Error && 'code' in error ? error.code : undefined);

const withoutTrailingSlash = (path: string): string => (path.endsWith('/') ? path.slice(0, -1) : path);

const isNothingAt = (path: string): boolean => {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return NOTHING_THERE.some((code) => code === errorCode(error));
  }
};

const locateOnDisk = (path: string): RealLocation => {
  try {
    return { kind: 'real', path: realpathSync.native(path) };
  } catch {
    return isNothingAt(path) ? ABSENT : UNRESOLVED;
  }
};

const restUnder = (root: string, path: string): string | undefined => {
  if (root === '' || !path.startsWith(`${root}/`)) return undefined;
  const rest = path.slice(root.length + 1);
  return rest === '' ? undefined : rest;
};

const entriesOf = (folder: string): readonly Dirent[] => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};

const linksUnder = (root: string): readonly string[] => {
  const links: string[] = [];
  const folders: string[] = [''];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const prefix = folder === '' ? '' : `${folder}/`;
    for (const entry of entriesOf(folder === '' ? root : `${root}/${folder}`)) {
      if (entry.isSymbolicLink()) links.push(`${prefix}${entry.name}`);
      else if (entry.isDirectory()) folders.push(`${prefix}${entry.name}`);
    }
  }
  return links;
};

export const createNodeRealPath = (vaultBasePath: string, storedPath: (vaultPath: string) => string): RealPathPort => {
  const vaultRoot = withoutTrailingSlash(realpathSync.native(vaultBasePath));

  const locate = (absolutePath: string): RealLocation => {
    const asked = locateOnDisk(absolutePath);
    if (asked.kind !== 'absent') return asked;
    const rest = restUnder(vaultRoot, absolutePath);
    if (rest === undefined) return asked;
    const stored = storedPath(rest);
    return stored === absolutePath ? asked : locateOnDisk(stored);
  };

  return { vaultRoot, locate, listedPaths: () => linksUnder(vaultRoot) };
};
