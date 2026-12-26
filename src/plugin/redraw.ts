export type RedrawWindow = {
  readonly requestAnimationFrame: (run: () => void) => number;
  readonly cancelAnimationFrame: (frame: number) => void;
  readonly setTimeout: (run: () => void, ms: number) => number;
  readonly clearTimeout: (timer: number) => void;
};
export type RedrawDeps = {
  readonly window: () => RedrawWindow;
  readonly now: () => number;
  readonly nextChange: () => number | null;
  readonly draw: () => void;
};
export type Redraw = { readonly schedule: () => void; readonly stop: () => void };

const nothing = (): void => undefined;

export const createRedraw = ({ window, now, nextChange, draw }: RedrawDeps): Redraw => {
  let cancelFrame: (() => void) | null = null;
  let cancelTimer: () => void = nothing;
  let stopped = false;

  const setTimer = (schedule: () => void): void => {
    cancelTimer();
    cancelTimer = nothing;
    const next = nextChange();
    if (next === null) return;
    const win = window();
    const timer = win.setTimeout(schedule, Math.max(0, next - now()));
    cancelTimer = () => win.clearTimeout(timer);
  };

  const schedule = (): void => {
    if (stopped || cancelFrame !== null) return;
    const win = window();
    const frame = win.requestAnimationFrame(() => {
      cancelFrame = null;
      draw();
      setTimer(schedule);
    });
    cancelFrame = () => win.cancelAnimationFrame(frame);
  };

  return {
    schedule,
    stop: () => {
      stopped = true;
      cancelFrame?.();
      cancelFrame = null;
      cancelTimer();
    },
  };
};
