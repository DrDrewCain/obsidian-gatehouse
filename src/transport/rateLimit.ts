import type { Clock } from '../core/ports';

const MILLI = 1000;

export const createWindow = (most: number, windowMs: number, clock: Clock): { readonly take: () => boolean } => {
  let taken: readonly number[] = [];

  const take = (): boolean => {
    const now = clock.now();
    taken = taken.filter((at) => at <= now && now - at < windowMs);
    if (taken.length >= most) return false;
    taken = [...taken, now];
    return true;
  };

  return { take };
};

export const createTokenBucket = (capacity: number, refillPerSecond: number, clock: Clock): { readonly take: () => boolean } => {
  const full = capacity * MILLI;
  let milliTokens = full;
  let last = clock.now();

  const refill = (): void => {
    const now = clock.now();
    if (now > last) milliTokens = Math.min(full, milliTokens + (now - last) * refillPerSecond);
    last = now;
  };

  const take = (): boolean => {
    refill();
    if (milliTokens < MILLI) return false;
    milliTokens -= MILLI;
    return true;
  };

  return { take };
};
