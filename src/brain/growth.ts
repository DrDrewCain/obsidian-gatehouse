import type { Stage, StageChange } from './change';
import { approach } from './ease';

export type Growth = {
  readonly nodes: () => Float32Array;
  readonly links: () => Float32Array;
  readonly weights: () => Float32Array;
  readonly step: (seconds: number, admitNew: boolean) => void;
  readonly rebase: (change: StageChange) => void;
  readonly spent: () => boolean;
  readonly resting: () => boolean;
};

const RATE = 2.2;
const NEAR = 0.008;

const carried = (values: Float32Array, carry: Int32Array): Float32Array<ArrayBuffer> => Float32Array.from(carry, (from) => (from < 0 ? 0 : values[from] ?? 0));

const isSpent = (values: Float32Array, living: number): boolean => {
  for (let index = living; index < values.length; index += 1) {
    if ((values[index] ?? 0) > 0) return false;
  }
  return true;
};

export const createGrowth = (opening: Stage): Growth => {
  let stage = opening;
  let nodes = new Float32Array(stage.graph.nodes.length).fill(1);
  let links = new Float32Array(stage.graph.links.length).fill(1);
  let weights = Float32Array.from(stage.graph.nodes, ({ weight }) => weight);
  let goals = weights.slice();
  let moving = false;

  const ease = (values: Float32Array, index: number, goal: number, seconds: number): void => {
    const value = values[index] ?? 0;
    if (value === goal) return;
    const next = approach(value, goal, RATE, seconds);
    values[index] = Math.abs(next - goal) < NEAR ? goal : next;
    moving = true;
  };

  const easeAll = (values: Float32Array, living: number, seconds: number, admitNew: boolean): void => {
    for (let index = 0; index < values.length; index += 1) {
      if (!admitNew && index < living && values[index] === 0) continue;
      ease(values, index, index < living ? 1 : 0, seconds);
    }
  };

  return {
    nodes: () => nodes,
    links: () => links,
    weights: () => weights,
    step: (seconds, admitNew) => {
      if (!moving) return;
      moving = false;
      easeAll(nodes, stage.living, seconds, admitNew);
      easeAll(links, stage.livingLinks, seconds, admitNew);
      for (let index = 0; index < weights.length; index += 1) ease(weights, index, goals[index] ?? 0, seconds);
      if (!admitNew) moving = true;
    },
    rebase: (change) => {
      nodes = carried(nodes, change.carry);
      links = carried(links, change.linkCarry);
      goals = Float32Array.from(change.graph.nodes, ({ weight }) => weight);
      const before = weights;
      weights = Float32Array.from(change.carry, (from, index) => (from < 0 ? goals[index] : before[from]) ?? 0);
      stage = change;
      moving = true;
    },
    spent: () => isSpent(nodes, stage.living) && isSpent(links, stage.livingLinks),
    resting: () => !moving,
  };
};
