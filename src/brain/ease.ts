export const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));

export const smooth = (value: number): number => {
  const held = clampUnit(value);
  return held * held * (3 - 2 * held);
};

export const smoother = (value: number): number => {
  const held = clampUnit(value);
  return clampUnit(held * held * held * (held * (held * 6 - 15) + 10));
};

export const easeOut = (value: number): number => {
  const left = 1 - clampUnit(value);
  return 1 - left * left * left;
};

export const swell = (age: number, attack: number, life: number): number => {
  if (age <= 0 || age >= life) return 0;
  const settling = 1 - smooth((age - attack) / (life - attack));
  return smooth(age / attack) * settling * Math.sqrt(settling);
};

export const approach = (current: number, target: number, rate: number, seconds: number): number =>
  target + (current - target) * Math.exp(-rate * seconds);
