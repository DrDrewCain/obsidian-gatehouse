import { describe, expect, it } from 'vitest';
import type { BridgeState } from '../../src/plugin/bridge';
import { statusText } from '../../src/plugin/statusBar';
import type { Level } from '../../src/shared/protocol';

const PROBLEM = 'The activity log could not be written.';

const stateOf = (changes: Partial<BridgeState> = {}): BridgeState => ({ running: true, problem: null, clients: [], ...changes });

type Row = { readonly shown: string; readonly level: Level; readonly state: BridgeState };

const ROWS: readonly Row[] = [
  { shown: 'Gatehouse: Off', level: 'off', state: stateOf({ running: false }) },
  { shown: 'Gatehouse: Read', level: 'read', state: stateOf() },
  { shown: 'Gatehouse: Edit', level: 'edit', state: stateOf() },
  { shown: 'Gatehouse: Edit · claude-code, other', level: 'edit', state: stateOf({ clients: ['claude-code', 'other'] }) },
  { shown: 'Gatehouse: problem', level: 'read', state: stateOf({ running: false, problem: PROBLEM }) },
  { shown: 'Gatehouse: Read · problem', level: 'read', state: stateOf({ problem: PROBLEM }) },
  { shown: 'Gatehouse: Read · claude-code · problem', level: 'read', state: stateOf({ clients: ['claude-code'], problem: PROBLEM }) },
];

describe('the text of the status bar', () => {
  it.each(ROWS)('is "$shown" at level $level', ({ shown, level, state }) => {
    expect(statusText(level, state)).toBe(shown);
  });
});
