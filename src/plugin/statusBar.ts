import type { BridgeError, Level, UndoResult } from '../shared/protocol';
import type { Result } from '../shared/result';
import type { BridgeState } from './bridge';
import { visible } from './describe';

export const LEVEL_WORDS: Readonly<Record<Level, string>> = { off: 'Off', read: 'Read', edit: 'Edit' };

const PROBLEM_WORD = 'problem';

const quoted = (name: string): string => `“${name}”`;

export const statusText = (level: Level, state: BridgeState): string => {
  const hasProblem = state.problem !== null;
  if (hasProblem && !state.running) return `Gatehouse: ${PROBLEM_WORD}`;
  const clients = state.clients.length === 0 ? [] : [state.clients.map(quoted).join(', ')];
  const problem = hasProblem ? [PROBLEM_WORD] : [];
  return `Gatehouse: ${[LEVEL_WORDS[level], ...clients, ...problem].join(' · ')}`;
};

export const noticesFor = (level: Level, before: BridgeState, after: BridgeState): readonly string[] => {
  const problem = after.problem === null || after.problem === before.problem ? [] : [`Gatehouse: ${after.problem}`];
  const joined = after.clients.filter((name) => !before.clients.includes(name));
  return [...problem, ...joined.map((name) => `Gatehouse: ${quoted(name)} connected (${LEVEL_WORDS[level]})`)];
};

export const undoNotice = (result: Result<UndoResult, BridgeError>): string =>
  result.ok ? `Gatehouse: undid the change to ${quoted(visible(result.value.path))}` : `Gatehouse: could not undo. ${visible(result.error.message)}`;
