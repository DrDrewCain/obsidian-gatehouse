import type { LinkInput, NodeInput } from '../../src/brain/graph';

const stepOf = (seed: number): number => Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0;

export const dice = (seed: number): (() => number) => {
  let state = stepOf(seed + 0x9e3779b9);
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

type VaultShape = { readonly notes: number; readonly links: number; readonly groups: number; readonly seed: number };

export const randomVault = ({ notes, links, groups, seed }: VaultShape): { readonly nodes: readonly NodeInput[]; readonly links: readonly LinkInput[] } => {
  const roll = dice(seed);
  const idOf = (index: number): string => `Folder ${index % groups}/Note ${index}.md`;
  const inside = (index: number): number => {
    const other = Math.floor(roll() * Math.floor(notes / groups)) * groups + (index % groups);
    return Math.min(notes - 1, other);
  };
  const nodes = Array.from({ length: notes }, (_, index): NodeInput => ({ kind: 'note', id: idOf(index) }));
  const joined = Array.from({ length: links }, (): LinkInput => {
    const from = Math.floor(roll() * notes);
    const to = roll() < 0.85 ? inside(from) : Math.floor(roll() * notes);
    return { from: idOf(from), to: idOf(to) };
  });
  return { nodes, links: joined };
};
