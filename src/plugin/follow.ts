import type { LiveEvent } from '../core/events';
import { noteNamedBy } from './namedNote';

export type FollowTab = {
  readonly exists: () => boolean;
  readonly make: () => void;
  readonly show: (path: string, heading: string | null) => Promise<void>;
};
export type FollowDeps = { readonly tab: FollowTab; readonly notify: (text: string) => void };
export type FollowMode = {
  readonly isOn: () => boolean;
  readonly toggle: () => void;
  readonly push: (event: LiveEvent) => void;
  readonly check: () => void;
  readonly stop: () => void;
};

type Target = { readonly path: string; readonly heading: string | null };

const ON_NOTICE = 'Gatehouse: Following agents. Their notes show in the tab beside yours.';
const OFF_NOTICE = 'Gatehouse: No longer following agents.';

const ignore = (): void => undefined;

const targetOf = (event: LiveEvent): Target | null => {
  if (event.origin !== 'agent') return null;
  if (event.kind === 'request') {
    const path = noteNamedBy(event);
    return path === null ? null : { path, heading: event.heading };
  }
  return event.ok && event.changeId !== null && event.path !== null ? { path: event.path, heading: null } : null;
};

const isOwnShowing = (event: LiveEvent): boolean => event.kind === 'request' && event.origin === 'agent' && event.method === 'notes.open';

export const createFollowMode = ({ tab, notify }: FollowDeps): FollowMode => {
  let on = false;
  let busy = false;
  let waiting: Target | null = null;

  const stop = (): void => {
    on = false;
    waiting = null;
  };

  const turnOff = (): void => {
    stop();
    notify(OFF_NOTICE);
  };

  const turnOn = (): void => {
    tab.make();
    on = true;
    notify(ON_NOTICE);
  };

  const check = (): void => {
    if (on && !tab.exists()) turnOff();
  };

  const drain = async (): Promise<void> => {
    busy = true;
    while (waiting !== null) {
      const next = waiting;
      waiting = null;
      await tab.show(next.path, next.heading).catch(ignore);
    }
    busy = false;
  };

  return {
    isOn: () => on,
    toggle: () => (on ? turnOff() : turnOn()),
    push: (event) => {
      check();
      if (!on) return;
      if (isOwnShowing(event)) {
        waiting = null;
        return;
      }
      const target = targetOf(event);
      if (target === null) return;
      waiting = target;
      if (!busy) void drain();
    },
    check,
    stop,
  };
};
