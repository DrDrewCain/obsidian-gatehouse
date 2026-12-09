import { describe, expect, it } from 'vitest';
import { createTokenBucket } from '../../src/transport/rateLimit';

const manualClock = (start: number) => {
  let now = start;
  return {
    clock: { now: () => now },
    advance: (ms: number): void => {
      now += ms;
    },
  };
};

const takeTimes = (take: () => boolean, times: number): boolean[] => Array.from({ length: times }, () => take());

describe('createTokenBucket', () => {
  it('lets capacity takes succeed and refuses the next', () => {
    const { clock } = manualClock(1_000_000);
    const bucket = createTokenBucket(3, 10, clock);
    expect(takeTimes(bucket.take, 4)).toEqual([true, true, true, false]);
  });

  it('lets exactly one more take succeed after 100 ms at 10 per second', () => {
    const { clock, advance } = manualClock(1_000_000);
    const bucket = createTokenBucket(3, 10, clock);
    takeTimes(bucket.take, 3);
    advance(100);
    expect(takeTimes(bucket.take, 2)).toEqual([true, false]);
  });

  it('refills in small steps without losing a token', () => {
    const { clock, advance } = manualClock(1_000_000);
    const bucket = createTokenBucket(1, 10, clock);
    expect(bucket.take()).toBe(true);
    advance(33);
    expect(bucket.take()).toBe(false);
    advance(33);
    expect(bucket.take()).toBe(false);
    advance(34);
    expect(bucket.take()).toBe(true);
  });

  it('never holds more than capacity', () => {
    const { clock, advance } = manualClock(1_000_000);
    const bucket = createTokenBucket(3, 10, clock);
    advance(60_000);
    expect(takeTimes(bucket.take, 4)).toEqual([true, true, true, false]);
  });

  it('lets a full bucket give 30 takes after the clock is set back an hour, and one more 100 ms later', () => {
    const { clock, advance } = manualClock(1_000_000_000);
    const bucket = createTokenBucket(30, 10, clock);
    advance(-3_600_000);
    expect(takeTimes(bucket.take, 31)).toEqual([...Array.from({ length: 30 }, () => true), false]);
    advance(100);
    expect(takeTimes(bucket.take, 2)).toEqual([true, false]);
  });

  it('adds nothing for the step back itself: an empty bucket stays empty, and refills from the new time', () => {
    const { clock, advance } = manualClock(1_000_000_000);
    const bucket = createTokenBucket(30, 10, clock);
    takeTimes(bucket.take, 30);
    advance(-3_600_000);
    expect(bucket.take()).toBe(false);
    advance(100);
    expect(takeTimes(bucket.take, 2)).toEqual([true, false]);
  });
});
