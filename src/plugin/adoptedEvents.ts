import type { Vault } from 'obsidian';
import type { AdoptedLessons } from '../core/adoption';

const ignore = (): void => undefined;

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
