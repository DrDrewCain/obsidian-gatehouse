import type { RequestEvent, ResultEvent } from '../../src/core/events';

export const EVENT_TIME = '2026-01-01T00:00:00.000Z';

export const requestEvent = (changes: Partial<RequestEvent> = {}): RequestEvent => ({
  kind: 'request',
  time: EVENT_TIME,
  origin: 'agent',
  client: 'claude-code',
  method: 'notes.read',
  path: 'Notes/a.md',
  heading: null,
  ...changes,
});

export const resultEvent = (changes: Partial<ResultEvent> = {}): ResultEvent => ({
  kind: 'result',
  time: EVENT_TIME,
  origin: 'agent',
  client: 'claude-code',
  method: 'notes.read',
  path: 'Notes/a.md',
  ok: true,
  code: null,
  changeId: null,
  ...changes,
});
