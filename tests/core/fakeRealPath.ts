import type { RealLocation, RealPathPort } from '../../src/core/ports';

type FakeSetup = { readonly root: string; readonly files: readonly string[]; readonly links: Readonly<Record<string, string>> };
type Link = readonly [key: string, target: string];

const MAX_REPLACEMENTS = 40;

const foldersAbove = (path: string): readonly string[] => {
  const cut = path.lastIndexOf('/');
  if (cut <= 0) return [];
  const folder = path.slice(0, cut);
  return [folder, ...foldersAbove(folder)];
};

const isLeadingPart = (key: string, path: string): boolean => path === key || path.startsWith(`${key}/`);

const longestLink = (links: readonly Link[], path: string): Link | undefined =>
  links
    .filter(([key]) => isLeadingPart(key, path))
    .reduce<Link | undefined>((longest, link) => (longest === undefined || link[0].length > longest[0].length ? link : longest), undefined);

const listedUnder = (root: string, paths: readonly string[]): readonly string[] => {
  const isUnderRoot = (path: string): boolean => path.startsWith(`${root}/`);
  const underRoot = paths.filter(isUnderRoot);
  const withFolders = [...underRoot, ...underRoot.flatMap(foldersAbove).filter(isUnderRoot)];
  return [...new Set(withFolders)].map((path) => path.slice(root.length + 1));
};

export const createFakeRealPath = (setup: FakeSetup): RealPathPort => {
  if (setup.root.endsWith('/')) throw new Error('The root of a fake real path must not end with a slash.');
  const foldersAboveLinks = Object.keys(setup.links)
    .flatMap(foldersAbove)
    .filter((folder) => folder.startsWith(`${setup.root}/`));
  const existing = new Set([setup.root, ...setup.files, ...setup.files.flatMap(foldersAbove), ...foldersAboveLinks]);
  const links: readonly Link[] = Object.entries(setup.links);

  const follow = (path: string, remaining: number, reachedWholeLink: boolean): RealLocation => {
    const link = longestLink(links, path);
    if (link === undefined) {
      if (existing.has(path)) return { kind: 'real', path };
      return reachedWholeLink ? { kind: 'unresolved' } : { kind: 'absent' };
    }
    if (remaining === 0) return { kind: 'unresolved' };
    const [key, target] = link;
    return follow(`${target}${path.slice(key.length)}`, remaining - 1, reachedWholeLink || key === path);
  };

  const listed = listedUnder(setup.root, [...setup.files, ...Object.keys(setup.links)]);

  return {
    vaultRoot: setup.root,
    locate: (absolutePath) => follow(absolutePath, MAX_REPLACEMENTS, false),
    listedPaths: () => [...listed],
  };
};
