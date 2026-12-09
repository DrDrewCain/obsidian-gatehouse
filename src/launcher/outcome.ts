import type { BridgeError, ErrorCode } from '../shared/protocol';
import type { Result } from '../shared/result';
import type { BridgeFailure } from './bridgeClient';
import type { ContentBlock, ToolDefinition, ToolOutcome } from './mcpServer';

const TELL_THE_PERSON = 'Tell the person that Gatehouse refused this, and do not look for another way to the same file.';
const CODES_THAT_NEED_THE_PERSON: readonly ErrorCode[] = ['LEVEL_TOO_LOW', 'FORBIDDEN_PATH'];
const READ_METHOD = 'notes.read';
const INDENT = 2;
const NOTHING = 'null';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const block = (text: string): ContentBlock => ({ type: 'text', text });

const jsonText = (value: unknown): string => {
  try {
    const text: string | undefined = JSON.stringify(value, null, INDENT);
    return text ?? NOTHING;
  } catch {
    return NOTHING;
  }
};

const withoutContent = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'content'));

const successBlocks = (tool: ToolDefinition, value: unknown): readonly ContentBlock[] => {
  if (tool.method !== READ_METHOD || !isRecord(value)) return [block(jsonText(value))];
  const content = value['content'];
  if (typeof content !== 'string') return [block(jsonText(value))];
  return [block(jsonText(withoutContent(value))), block(content)];
};

const refusalText = (error: BridgeError): string => {
  const line = `${error.code}: ${error.message}`;
  return CODES_THAT_NEED_THE_PERSON.includes(error.code) ? `${line}\n${TELL_THE_PERSON}` : line;
};

const failureText = (failure: BridgeFailure): string => (failure.kind === 'unavailable' ? failure.message : refusalText(failure.error));

export const toOutcome = (tool: ToolDefinition, result: Result<unknown, BridgeFailure>): ToolOutcome => {
  if (result.ok) return { content: successBlocks(tool, result.value), isError: false };
  return { content: [block(failureText(result.error))], isError: true };
};
