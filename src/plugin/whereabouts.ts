import type { LiveEvent } from '../core/events';
import type { Clock } from '../core/ports';
import { LIMITS } from '../shared/protocol';
import { colourFor } from './liveStore';
import { noteNamedBy } from './namedNote';

export type ClientPlace = { readonly client: string; readonly colour: number; readonly path: string; readonly heading: string | null; readonly working: boolean };
export type Whereabouts = {
  readonly push: (event: LiveEvent) => void;
  readonly setClients: (names: readonly string[]) => void;
  readonly renamed: (from: string, to: string) => void;
  readonly removed: (path: string) => void;
  readonly places: () => readonly ClientPlace[];
  readonly nextChange: () => number | null;
  readonly subscribe: (listener: () => void) => () => void;
};

type Spot = { readonly path: string; readonly heading: string | null; readonly at: number };

export const createWhereabouts = (clock: Clock): Whereabouts => {
  const spots = new Map<string, Spot>();
  const listeners = new Set<() => void>();
  let names: readonly string[] = [];

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const isWorking = ({ at }: Spot): boolean => clock.now() - at < LIMITS.liveActiveMs;

  const move = (to: (client: string, spot: Spot) => Spot | null): void => {
    let changed = false;
    for (const [client, spot] of [...spots]) {
      const next = to(client, spot);
      if (next === spot) continue;
      changed = true;
      if (next === null) spots.delete(client);
      else spots.set(client, next);
    }
    if (changed) notify();
  };

  return {
    push: (event) => {
      if (event.kind !== 'request' || event.origin !== 'agent' || !names.includes(event.client)) return;
      const path = noteNamedBy(event);
      if (path === null) return;
      spots.set(event.client, { path, heading: event.heading, at: clock.now() });
      notify();
    },
    setClients: (next) => {
      names = [...next];
      move((client, spot) => (names.includes(client) ? spot : null));
    },
    renamed: (from, to) => move((_client, spot) => (spot.path === from ? { ...spot, path: to } : spot)),
    removed: (path) => move((_client, spot) => (spot.path === path || spot.path.startsWith(`${path}/`) ? null : spot)),
    places: () =>
      names.flatMap((client) => {
        const spot = spots.get(client);
        if (spot === undefined) return [];
        return [{ client, colour: colourFor(client), path: spot.path, heading: spot.heading, working: isWorking(spot) }];
      }),
    nextChange: () => {
      const ends = [...spots.values()].filter(isWorking).map(({ at }) => at + LIMITS.liveActiveMs);
      return ends.length === 0 ? null : Math.min(...ends);
    },
    subscribe: (listener) => {
      const entry = (): void => listener();
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  };
};
