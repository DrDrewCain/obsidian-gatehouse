import type { RequestFrame, ResponseFrame } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Err, Result } from '../shared/result';

export type FrameDecoder = { readonly push: (chunk: Buffer) => Result<readonly (string | null)[], 'FRAME_TOO_LARGE'> };

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const TOO_LARGE: Err<'FRAME_TOO_LARGE'> = err('FRAME_TOO_LARGE');

const decodeLine = (decoder: TextDecoder, raw: Buffer): string | null => {
  const trimmed = raw.at(-1) === CARRIAGE_RETURN ? raw.subarray(0, -1) : raw;
  try {
    return decoder.decode(trimmed);
  } catch {
    return null;
  }
};

export const createFrameDecoder = (maxFrameBytes: number): FrameDecoder => {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let failed = false;

  const takeLine = (tail: Buffer): Buffer => {
    const raw = Buffer.concat([...pending, tail]);
    pending = [];
    pendingBytes = 0;
    return raw;
  };

  const overflows = (segment: Buffer): boolean => pendingBytes + segment.length > maxFrameBytes;

  const fail = (): Err<'FRAME_TOO_LARGE'> => {
    failed = true;
    pending = [];
    pendingBytes = 0;
    return TOO_LARGE;
  };

  const push = (chunk: Buffer): Result<readonly (string | null)[], 'FRAME_TOO_LARGE'> => {
    if (failed) return TOO_LARGE;
    const lines: (string | null)[] = [];
    let start = 0;
    for (let end = chunk.indexOf(LINE_FEED, start); end !== -1; end = chunk.indexOf(LINE_FEED, start)) {
      const segment = chunk.subarray(start, end);
      if (overflows(segment)) return fail();
      lines.push(decodeLine(decoder, takeLine(segment)));
      start = end + 1;
    }
    const rest = chunk.subarray(start);
    if (overflows(rest)) return fail();
    if (rest.length > 0) {
      pending.push(Buffer.from(rest));
      pendingBytes += rest.length;
    }
    return ok(lines);
  };

  return { push };
};

export const encodeFrame = (frame: ResponseFrame | RequestFrame): string => `${JSON.stringify(frame)}\n`;
