import { describe, expect, it } from 'vitest';
import type { BridgeState } from '../../src/plugin/bridge';
import { noticesFor, statusText, undoNotice } from '../../src/plugin/statusBar';
import type { Level } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import { cleanClientName } from '../../src/transport/clientName';

const PROBLEM = 'The activity log could not be written.';

const stateOf = (changes: Partial<BridgeState> = {}): BridgeState => ({ running: true, problem: null, clients: [], ...changes });

type Row = { readonly shown: string; readonly level: Level; readonly state: BridgeState };

const ROWS: readonly Row[] = [
  { shown: 'Gatehouse: Off', level: 'off', state: stateOf({ running: false }) },
  { shown: 'Gatehouse: Read', level: 'read', state: stateOf() },
  { shown: 'Gatehouse: Edit', level: 'edit', state: stateOf() },
  { shown: 'Gatehouse: Edit · “claude-code”, “other”', level: 'edit', state: stateOf({ clients: ['claude-code', 'other'] }) },
  { shown: 'Gatehouse: problem', level: 'read', state: stateOf({ running: false, problem: PROBLEM }) },
  { shown: 'Gatehouse: Read · problem', level: 'read', state: stateOf({ problem: PROBLEM }) },
  { shown: 'Gatehouse: Read · “claude-code” · problem', level: 'read', state: stateOf({ clients: ['claude-code'], problem: PROBLEM }) },
];

describe('the text of the status bar', () => {
  it.each(ROWS)('is "$shown" at level $level', ({ shown, level, state }) => {
    expect(statusText(level, state)).toBe(shown);
  });
});

describe('the notices for a change of state', () => {
  const failed = stateOf({ problem: PROBLEM });
  const other = 'The vault folder could not be found.';

  it.each([
    { name: 'two equal states', before: stateOf({ clients: ['claude-code'] }), after: stateOf({ clients: ['claude-code'] }), notices: [] },
    { name: 'a new problem', before: stateOf(), after: failed, notices: [`Gatehouse: ${PROBLEM}`] },
    { name: 'the same problem in both', before: failed, after: stateOf({ problem: PROBLEM }), notices: [] },
    { name: 'a different problem', before: failed, after: stateOf({ problem: other }), notices: [`Gatehouse: ${other}`] },
    { name: 'a problem that went away', before: failed, after: stateOf(), notices: [] },
    { name: 'a new client', before: stateOf(), after: stateOf({ clients: ['claude-code'] }), notices: ['Gatehouse: “claude-code” connected (Read)'] },
    {
      name: 'two new clients',
      before: stateOf(),
      after: stateOf({ clients: ['claude-code', 'claude-code 2'] }),
      notices: ['Gatehouse: “claude-code” connected (Read)', 'Gatehouse: “claude-code 2” connected (Read)'],
    },
    { name: 'a client that left', before: stateOf({ clients: ['claude-code'] }), after: stateOf(), notices: [] },
    {
      name: 'a new problem and a new client together',
      before: stateOf(),
      after: stateOf({ problem: PROBLEM, clients: ['claude-code'] }),
      notices: [`Gatehouse: ${PROBLEM}`, 'Gatehouse: “claude-code” connected (Read)'],
    },
  ])('are right for $name', ({ before, after, notices }) => {
    expect(noticesFor('read', before, after)).toEqual(notices);
  });
});

describe('a client that takes a name made to mislead', () => {
  it('cannot be read as a problem of the bridge', () => {
    const named = statusText('edit', stateOf({ clients: [cleanClientName('problem')] }));
    expect(named).toBe('Gatehouse: Edit · “problem”');
    expect(named).not.toBe(statusText('edit', stateOf({ problem: PROBLEM })));
  });

  it('cannot be read as another level', () => {
    expect(statusText('edit', stateOf({ clients: [cleanClientName('Read')] }))).toBe('Gatehouse: Edit · “Read”');
  });

  it('cannot be read as a sentence of a notice', () => {
    expect(noticesFor('edit', stateOf(), stateOf({ clients: [cleanClientName('Bridge stopped. Nothing')] }))).toEqual(['Gatehouse: “Bridge stopped. Nothing” connected (Edit)']);
  });

  it('cannot close the quotation marks', () => {
    expect(cleanClientName('a” · problem “b')).toBe('a problem b');
  });
});

describe('a quotation mark in the name of a client', () => {
  it('is written as its code in the status and in the notice', () => {
    const named = stateOf({ clients: ['a” · “b'] });
    expect(statusText('edit', named)).toBe('Gatehouse: Edit · “a<U+201D> · <U+201C>b”');
    expect(noticesFor('edit', stateOf(), named)).toEqual(['Gatehouse: “a<U+201D> · <U+201C>b” connected (Edit)']);
  });
});

describe('the notice for an undo', () => {
  const undone = (path: string) => ok({ id: 'c1', path, restored: 'content' } as const);

  it('names the note', () => {
    expect(undoNotice(undone('Notes/a.md'))).toBe('Gatehouse: undid the change to “Notes/a.md”');
  });

  it('shows a hidden character of the path as its code', () => {
    expect(undoNotice(undone(`Notes/a${String.fromCodePoint(0x202e)}b.md`))).toBe('Gatehouse: undid the change to “Notes/a<U+202E>b.md”');
  });

  it('writes a quotation mark of the path as its code, so that one note is not read as two', () => {
    expect(undoNotice(undone('Notes/a.md” and “Private/keys.md'))).toBe('Gatehouse: undid the change to “Notes/a.md<U+201D> and <U+201C>Private/keys.md”');
  });

  it('gives the reason of a refusal', () => {
    expect(undoNotice(err({ code: 'CONFLICT', message: 'The note has changed since.' }))).toBe('Gatehouse: could not undo. The note has changed since.');
  });
});
