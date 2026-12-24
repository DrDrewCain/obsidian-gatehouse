export const FRAMES_KEPT = 120;

export type FrameTimes = { readonly frames: number; readonly mean: number; readonly worst: number };

export type FrameMeter = {
  readonly add: (milliseconds: number) => void;
  readonly read: () => FrameTimes;
};

export const createFrameMeter = (): FrameMeter => {
  const times = new Float64Array(FRAMES_KEPT);
  let added = 0;
  return {
    add: (milliseconds) => {
      times[added % FRAMES_KEPT] = milliseconds;
      added += 1;
    },
    read: () => {
      const kept = times.subarray(0, Math.min(added, FRAMES_KEPT));
      if (kept.length === 0) return { frames: 0, mean: 0, worst: 0 };
      return { frames: kept.length, mean: kept.reduce((sum, time) => sum + time, 0) / kept.length, worst: Math.max(...kept) };
    },
  };
};

export type Readout = { readonly notes: number; readonly links: number; readonly drawCalls: number; readonly times: FrameTimes };

export const readoutOf = ({ notes, links, drawCalls, times }: Readout): string =>
  [
    `${notes} nodes, ${links} links`,
    `${drawCalls} draw calls a frame`,
    `frame time ${times.mean.toFixed(1)} ms mean, ${times.worst.toFixed(1)} ms worst, last ${times.frames} frames`,
  ].join('\n');
