import { describe, expect, it } from 'vitest';
import type { BridgeFailure } from '../../src/launcher/bridgeClient';
import { toOutcome } from '../../src/launcher/outcome';
import { BRIDGE_UNAVAILABLE_TEXT, TOOLS } from '../../src/launcher/tools';
import type { ToolDefinition } from '../../src/launcher/mcpServer';
import type { ErrorCode } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

const AGENT_NOTICE = 'Tell the person that Gatehouse refused this, and do not look for another way to the same file.';

const toolNamed = (name: string): ToolDefinition => {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool named ${name}`);
  return tool;
};

const refused = (code: ErrorCode, message: string): Result<unknown, BridgeFailure> => err({ kind: 'refused', error: { code, message } });

describe('toOutcome', () => {
  it('turns a success into one text block of JSON indented by two spaces', () => {
    const value = { vaultName: 'Vault', level: 'read', limits: { listMax: 1000 } };
    expect(toOutcome(toolNamed('vault_info'), ok(value))).toEqual({
      content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      isError: false,
    });
  });

  it('turns a read_note success into the details without content, then the note text exactly', () => {
    const value = { path: 'a.md', content: '# A\n\n  alpha \u2028 beta\n', truncated: false, size: 20, mtime: 5, sha256: 'ab' };
    expect(toOutcome(toolNamed('read_note'), ok(value))).toEqual({
      content: [
        { type: 'text', text: JSON.stringify({ path: 'a.md', truncated: false, size: 20, mtime: 5, sha256: 'ab' }, null, 2) },
        { type: 'text', text: '# A\n\n  alpha \u2028 beta\n' },
      ],
      isError: false,
    });
  });

  it('keeps an empty note as an empty second block', () => {
    const outcome = toOutcome(toolNamed('read_note'), ok({ path: 'a.md', content: '', truncated: false, size: 0, mtime: 5, sha256: 'ab' }));
    expect(outcome.content[1]).toEqual({ type: 'text', text: '' });
    expect(outcome.content).toHaveLength(2);
  });

  it('turns an unavailable result into an error with the failure message', () => {
    expect(toOutcome(toolNamed('vault_info'), err({ kind: 'unavailable', message: BRIDGE_UNAVAILABLE_TEXT }))).toEqual({
      content: [{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }],
      isError: true,
    });
  });

  it('turns a refusal into an error that reads CODE: message', () => {
    expect(toOutcome(toolNamed('read_note'), refused('NOT_FOUND', 'No note is at that path.'))).toEqual({
      content: [{ type: 'text', text: 'NOT_FOUND: No note is at that path.' }],
      isError: true,
    });
  });

  it('adds a second line to LEVEL_TOO_LOW and FORBIDDEN_PATH', () => {
    expect(toOutcome(toolNamed('create_note'), refused('LEVEL_TOO_LOW', 'The level is read.'))).toEqual({
      content: [{ type: 'text', text: `LEVEL_TOO_LOW: The level is read.\n${AGENT_NOTICE}` }],
      isError: true,
    });
    expect(toOutcome(toolNamed('read_note'), refused('FORBIDDEN_PATH', 'That path is protected.'))).toEqual({
      content: [{ type: 'text', text: `FORBIDDEN_PATH: That path is protected.\n${AGENT_NOTICE}` }],
      isError: true,
    });
  });

  it('adds nothing to any other code', () => {
    const others: readonly ErrorCode[] = ['BAD_REQUEST', 'UNAUTHORIZED', 'NOT_FOUND', 'ALREADY_EXISTS', 'CONFLICT', 'TOO_LARGE', 'RATE_LIMITED', 'INTERNAL'];
    for (const code of others) {
      expect(toOutcome(toolNamed('read_note'), refused(code, 'Text.')), code).toEqual({
        content: [{ type: 'text', text: `${code}: Text.` }],
        isError: true,
      });
    }
  });

  it('answers a read_note result of another shape as one block of JSON, without throwing', () => {
    for (const value of [null, 'text', 7, [1], {}, { content: 5 }]) {
      expect(toOutcome(toolNamed('read_note'), ok(value)), JSON.stringify(value)).toEqual({
        content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        isError: false,
      });
    }
  });

  it('answers a success that holds nothing JSON can write without throwing', () => {
    expect(toOutcome(toolNamed('vault_info'), ok(undefined))).toEqual({ content: [{ type: 'text', text: 'null' }], isError: false });
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(toOutcome(toolNamed('vault_info'), ok(circular))).toEqual({ content: [{ type: 'text', text: 'null' }], isError: false });
  });
});
