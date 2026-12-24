import type { App, Vault } from 'obsidian';
import type { AdoptedLessons } from '../core/adoption';

const ignore = (): void => undefined;

export const goneLessons = ({ vault, workspace }: App, adopted: AdoptedLessons): readonly string[] => {
  if (!workspace.layoutReady) return [];
  const present = new Set(vault.getFiles().map(({ path }) => path.normalize('NFC')));
  return adopted.paths().filter((path) => !present.has(path));
};

export const followAdopted = (vault: Vault, adopted: AdoptedLessons): (() => void) => {
  const refs = [
    vault.on('rename', (file, from) => {
      adopted.move(from, file.path).catch(ignore);
    }),
    vault.on('delete', ({ path }) => {
      const gone = path.normalize('NFC');
      adopted.drop(adopted.matching((entry) => entry === gone || entry.startsWith(`${gone}/`))).catch(ignore);
    }),
  ];
  return () => {
    for (const ref of refs) vault.offref(ref);
  };
};
