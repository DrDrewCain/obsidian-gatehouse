import type { ErrorCode, Method } from '../shared/protocol';

export const PERSON = 'you';

export type Origin = 'agent' | 'person';

export type RequestEvent = {
  readonly kind: 'request';
  readonly time: string;
  readonly origin: Origin;
  readonly client: string;
  readonly method: Exclude<Method, 'hello'>;
  readonly path: string | null;
  readonly heading: string | null;
};

export type ResultEvent = {
  readonly kind: 'result';
  readonly time: string;
  readonly origin: Origin;
  readonly client: string;
  readonly method: Exclude<Method, 'hello'> | 'unknown';
  readonly path: string | null;
  readonly ok: boolean;
  readonly code: ErrorCode | null;
  readonly changeId: string | null;
};

export type LiveEvent = RequestEvent | ResultEvent;
