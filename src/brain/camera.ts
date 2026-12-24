import { approach, smooth } from './ease';

export type Point = { x: number; y: number; z: number };

export type CameraRig = {
  readonly eye: Readonly<Point>;
  readonly focus: Readonly<Point>;
  readonly drag: (across: number, down: number, now: number) => void;
  readonly zoom: (amount: number, now: number) => void;
  readonly fit: (radius: number, height: number, aspect: number) => void;
  readonly setStill: (still: boolean) => void;
  readonly step: (now: number, seconds: number) => void;
};

export const FIELD_OF_VIEW = 38;

const IDLE_MS = 3500;
const EASE_IN_MS = 5000;
const ORBIT_PER_SECOND = 0.055;
const TURN_PER_WIDTH = 3.4;
const TIP_PER_HEIGHT = 2.2;
const TIP_LIMIT = 1.25;
const ZOOM_NEAR = 0.18;
const ZOOM_FAR = 2.2;
const ZOOM_RATE = 0.0011;
const HAND_RATE = 9;
const FIT_RATE = 6;
const FILL = 0.94;

const hold = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));

export const createCameraRig = (startStill: boolean): CameraRig => {
  const eye: Point = { x: 0, y: 0, z: 1 };
  const focus: Point = { x: 0, y: 0, z: 0 };
  const wanted = { turn: 0.6, tip: 0.26, zoom: 1, distance: 90, height: 0 };
  const shown = { ...wanted };
  let touchedAt = Number.NEGATIVE_INFINITY;
  let still = startStill;

  const place = (sway: number): void => {
    const tip = hold(shown.tip + sway, -TIP_LIMIT, TIP_LIMIT);
    const distance = shown.distance * shown.zoom;
    focus.y = shown.height;
    eye.x = Math.sin(shown.turn) * Math.cos(tip) * distance;
    eye.y = focus.y + Math.sin(tip) * distance;
    eye.z = Math.cos(shown.turn) * Math.cos(tip) * distance;
  };

  const step = (now: number, seconds: number): void => {
    if (still) {
      Object.assign(shown, wanted);
      place(0);
      return;
    }
    const waking = smooth((now - touchedAt - IDLE_MS) / EASE_IN_MS);
    wanted.turn += ORBIT_PER_SECOND * waking * seconds;
    shown.turn = approach(shown.turn, wanted.turn, HAND_RATE, seconds);
    shown.tip = approach(shown.tip, wanted.tip, HAND_RATE, seconds);
    shown.zoom = approach(shown.zoom, wanted.zoom, HAND_RATE, seconds);
    shown.distance = approach(shown.distance, wanted.distance, FIT_RATE, seconds);
    shown.height = approach(shown.height, wanted.height, FIT_RATE, seconds);
    place(Math.sin(now * 0.00013) * 0.07);
  };

  return {
    eye,
    focus,
    drag: (across, down, now) => {
      touchedAt = now;
      wanted.turn -= across * TURN_PER_WIDTH;
      wanted.tip = hold(wanted.tip + down * TIP_PER_HEIGHT, -TIP_LIMIT, TIP_LIMIT);
    },
    zoom: (amount, now) => {
      touchedAt = now;
      wanted.zoom = hold(wanted.zoom * Math.exp(hold(amount, -4000, 4000) * ZOOM_RATE), ZOOM_NEAR, ZOOM_FAR);
    },
    fit: (radius, height, aspect) => {
      const half = (FIELD_OF_VIEW * Math.PI) / 360;
      const narrow = Math.atan(Math.tan(half) * Math.min(1, aspect));
      wanted.distance = Math.max(30, (radius * FILL) / Math.sin(narrow));
      wanted.height = height;
    },
    setStill: (next) => {
      still = next;
    },
    step,
  };
};

export type PickInput = {
  readonly places: Float32Array;
  readonly count: number;
  readonly matrix: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly reach: number;
};

export const pickNearest = ({ places, count, matrix, width, height, x, y, reach }: PickInput): number | null => {
  const row = (offset: number, px: number, py: number, pz: number): number =>
    (matrix[offset] ?? 0) * px + (matrix[offset + 4] ?? 0) * py + (matrix[offset + 8] ?? 0) * pz + (matrix[offset + 12] ?? 0);
  let best: number | null = null;
  let least = reach * reach;
  for (let node = 0; node < count; node += 1) {
    const px = places[node * 4] ?? 0;
    const py = places[node * 4 + 1] ?? 0;
    const pz = places[node * 4 + 2] ?? 0;
    const depth = row(3, px, py, pz);
    if (depth <= 0) continue;
    const across = ((row(0, px, py, pz) / depth) * 0.5 + 0.5) * width - x;
    const down = (0.5 - (row(1, px, py, pz) / depth) * 0.5) * height - y;
    const square = across * across + down * down;
    if (square > least || (best !== null && square === least)) continue;
    least = square;
    best = node;
  }
  return best;
};
