import type { Level } from '../shared/protocol';
import type { BridgeState } from './bridge';

export const LEVEL_WORDS: Readonly<Record<Level, string>> = { off: 'Off', read: 'Read', edit: 'Edit' };

const PROBLEM_WORD = 'problem';

export const statusText = (level: Level, state: BridgeState): string => {
  const hasProblem = state.problem !== null;
  if (hasProblem && !state.running) return `Gatehouse: ${PROBLEM_WORD}`;
  const clients = state.clients.length === 0 ? [] : [state.clients.join(', ')];
  const problem = hasProblem ? [PROBLEM_WORD] : [];
  return `Gatehouse: ${[LEVEL_WORDS[level], ...clients, ...problem].join(' · ')}`;
};
