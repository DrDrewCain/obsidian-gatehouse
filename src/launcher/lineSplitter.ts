export type LineEvent = { readonly kind: 'line'; readonly text: string } | { readonly kind: 'unreadable' };
export type LineSplitter = {
  readonly push: (chunk: Buffer) => readonly LineEvent[];
  readonly end: () => readonly LineEvent[];
};

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

const UNREADABLE: LineEvent = { kind: 'unreadable' };

const decodeLine = (decoder: TextDecoder, raw: Buffer): readonly LineEvent[] => {
  const trimmed = raw.at(-1) === CARRIAGE_RETURN ? raw.subarray(0, -1) : raw;
  if (trimmed.length === 0) return [];
  try {
    return [{ kind: 'line', text: decoder.decode(trimmed) }];
  } catch {
    return [UNREADABLE];
  }
};

export const createLineSplitter = (maxLineBytes: number): LineSplitter => {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let discarding = false;

  const reset = (): void => {
    pending = [];
    pendingBytes = 0;
  };

  const absorb = (segment: Buffer): readonly LineEvent[] => {
    if (discarding || segment.length === 0) return [];
    if (pendingBytes + segment.length > maxLineBytes) {
      reset();
      discarding = true;
      return [UNREADABLE];
    }
    pending.push(Buffer.from(segment));
    pendingBytes += segment.length;
    return [];
  };

  const finish = (segment: Buffer): readonly LineEvent[] => {
    if (discarding) {
      discarding = false;
      return [];
    }
    const raw = Buffer.concat([...pending, segment]);
    reset();
    if (raw.length > maxLineBytes) return [UNREADABLE];
    return decodeLine(decoder, raw);
  };

  const push = (chunk: Buffer): readonly LineEvent[] => {
    const events: LineEvent[] = [];
    let start = 0;
    for (let end = chunk.indexOf(LINE_FEED, start); end !== -1; end = chunk.indexOf(LINE_FEED, start)) {
      events.push(...finish(chunk.subarray(start, end)));
      start = end + 1;
    }
    events.push(...absorb(chunk.subarray(start)));
    return events;
  };

  const end = (): readonly LineEvent[] => {
    if (discarding) {
      discarding = false;
      return [];
    }
    return finish(Buffer.alloc(0));
  };

  return { push, end };
};
