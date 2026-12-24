import type { LiveEvent, ResultEvent } from '../core/events';
import type { Clock } from '../core/ports';
import { LIMITS } from '../shared/protocol';
import { describeRequest, describeResult } from './describe';

export type LiveClient = { readonly name: string; readonly colour: number; readonly doing: string | null };
export type FeedLine = { readonly time: string; readonly own: boolean; readonly client: string; readonly colour: number; readonly text: string; readonly path: string | null; readonly changeId: string | null; readonly ok: boolean };
export type LiveSnapshot = { readonly clients: readonly LiveClient[]; readonly feed: readonly FeedLine[] };
export type LiveStore = { readonly setClients: (names: readonly string[]) => void; readonly push: (event: LiveEvent) => void; readonly snapshot: () => LiveSnapshot; readonly subscribe: (listener: () => void) => () => void };

type Action = { readonly text: string; readonly at: number };

const COLOURS = 8;
const HASH_START = 0x811c9dc5;
const HASH_PRIME = 0x01000193;
const HASH_SHIFT = 16;

export const colourFor = (name: string): number => {
  let hash = HASH_START;
  for (let index = 0; index < name.length; index += 1) hash = Math.imul(hash ^ name.charCodeAt(index), HASH_PRIME);
  return (hash >>> HASH_SHIFT) % COLOURS;
};

const lineOf = (event: ResultEvent): FeedLine => ({
  time: event.time,
  own: event.origin === 'person',
  client: event.client,
  colour: colourFor(event.client),
  text: describeResult(event),
  path: event.path,
  changeId: event.changeId,
  ok: event.ok,
});

const sameNames = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((name, index) => name === right[index]);

export const createLiveStore = (clock: Clock): LiveStore => {
  const actions = new Map<string, Action>();
  const listeners = new Set<() => void>();
  let names: readonly string[] = [];
  let feed: readonly FeedLine[] = [];

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const doingOf = (name: string): string | null => {
    const action = actions.get(name);
    return action !== undefined && clock.now() - action.at < LIMITS.liveActiveMs ? action.text : null;
  };

  return {
    setClients: (next) => {
      if (sameNames(names, next)) return;
      names = [...next];
      for (const name of [...actions.keys()]) if (!names.includes(name)) actions.delete(name);
      notify();
    },
    push: (event) => {
      if (event.origin === 'agent' && names.includes(event.client)) {
        actions.set(event.client, { text: event.kind === 'request' ? describeRequest(event) : describeResult(event), at: clock.now() });
      }
      if (event.kind === 'result') feed = [lineOf(event), ...feed].slice(0, LIMITS.liveFeedEntries);
      notify();
    },
    snapshot: () => ({ clients: names.map((name) => ({ name, colour: colourFor(name), doing: doingOf(name) })), feed }),
    subscribe: (listener) => {
      const entry = (): void => listener();
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  };
};
