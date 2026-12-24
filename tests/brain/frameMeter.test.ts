import { describe, expect, it } from 'vitest';
import { createFrameMeter, FRAMES_KEPT, readoutOf } from '../../src/brain/frameMeter';

const measured = (times: readonly number[]) => {
  const meter = createFrameMeter();
  for (const time of times) meter.add(time);
  return meter.read();
};

describe('the frame meter', () => {
  it('has nothing to say before the first frame', () => {
    expect(measured([])).toEqual({ frames: 0, mean: 0, worst: 0 });
  });

  it('gives the mean and the worst', () => {
    expect(measured([10, 20, 60])).toEqual({ frames: 3, mean: 30, worst: 60 });
  });

  it('looks at the last 120 frames only', () => {
    expect(FRAMES_KEPT).toBe(120);
    expect(measured([500, ...Array.from({ length: 120 }, () => 16)])).toEqual({ frames: 120, mean: 16, worst: 16 });
  });
});

describe('the readout', () => {
  it('says the numbers in plain text', () => {
    expect(readoutOf({ notes: 5000, links: 20_000, drawCalls: 18, times: { frames: 120, mean: 16.684, worst: 33.31 } }))
      .toBe('5000 nodes, 20000 links\n18 draw calls a frame\nframe time 16.7 ms mean, 33.3 ms worst, last 120 frames');
  });
});
