import { describe, expect, it } from 'vitest';
import { changeStage, openStage, pruneStage } from '../../src/brain/change';
import { buildGraph } from '../../src/brain/graph';
import type { BrainGraph } from '../../src/brain/graph';
import { createGrowth } from '../../src/brain/growth';
import type { Growth } from '../../src/brain/growth';

const vault = (names: readonly string[], links: readonly (readonly [string, string])[] = [], weight = 0.2): BrainGraph =>
  buildGraph({
    nodes: [...names.map((id) => ({ kind: 'note', id }) as const), { kind: 'lesson', id: 'z', level: 0, weight }],
    links: links.map(([from, to]) => ({ from, to })),
  });

const run = (growth: Growth, seconds: number): void => {
  for (let passed = 0; passed < seconds; passed += 1 / 60) growth.step(1 / 60, true);
};

const largestStep = (growth: Growth, seconds: number): number => {
  let most = 0;
  for (let passed = 0; passed < seconds; passed += 1 / 60) {
    const before = [...growth.nodes(), ...growth.links(), ...growth.weights()];
    growth.step(1 / 60, true);
    const after = [...growth.nodes(), ...growth.links(), ...growth.weights()];
    most = Math.max(most, ...after.map((value, index) => Math.abs(value - (before[index] ?? 0))));
  }
  return most;
};

describe('growth', () => {
  it('opens fully grown and at rest', () => {
    const growth = createGrowth(openStage(vault(['a', 'b'], [['a', 'b']])));
    expect([...growth.nodes(), ...growth.links()]).toEqual([1, 1, 1, 1]);
    expect(growth.weights()[2]).toBeCloseTo(0.2, 6);
    expect(growth.resting()).toBe(true);
  });

  it('grows a new node and a new link in from nothing, a little in each frame, and leaves the rest alone', () => {
    const before = openStage(vault(['a', 'b']));
    const growth = createGrowth(before);
    growth.rebase(changeStage(before, vault(['a', 'aa', 'b'], [['a', 'b']])));
    expect([...growth.nodes()]).toEqual([1, 0, 1, 1]);
    expect([...growth.links()]).toEqual([0]);
    expect(largestStep(growth, 5)).toBeLessThan(0.06);
    expect([...growth.nodes(), ...growth.links()]).toEqual([1, 1, 1, 1, 1]);
    expect(growth.resting()).toBe(true);
  });

  it('fades what is gone down to nothing before it says it is spent', () => {
    const before = openStage(vault(['a', 'b'], [['a', 'b']]));
    const growth = createGrowth(before);
    const change = changeStage(before, vault(['a']));
    growth.rebase(change);
    expect([...growth.nodes()]).toEqual([1, 1, 1]);
    expect(growth.spent()).toBe(false);
    run(growth, 0.5);
    expect(growth.nodes()[2]).toBeGreaterThan(0.2);
    expect(growth.nodes()[2]).toBeLessThan(0.8);
    expect(growth.spent()).toBe(false);
    run(growth, 4);
    expect([growth.nodes()[2], growth.links()[0], growth.spent()]).toEqual([0, 0, true]);
    growth.rebase(pruneStage(change));
    expect([...growth.nodes()]).toEqual([1, 1]);
  });

  it('brings a node back from where its fade had got to', () => {
    const before = openStage(vault(['a', 'b']));
    const growth = createGrowth(before);
    const gone = changeStage(before, vault(['a']));
    growth.rebase(gone);
    run(growth, 0.4);
    const faded = growth.nodes()[2] ?? 0;
    growth.rebase(changeStage(gone, vault(['a', 'b'])));
    expect(growth.nodes()[1]).toBe(faded);
    run(growth, 4);
    expect(growth.nodes()[1]).toBe(1);
  });

  it('eases a lesson to its new weight', () => {
    const before = openStage(vault(['a']));
    const growth = createGrowth(before);
    growth.rebase(changeStage(before, vault(['a'], [], 0.9)));
    expect(growth.weights()[1]).toBeCloseTo(0.2, 6);
    expect(largestStep(growth, 5)).toBeLessThan(0.06);
    expect(growth.weights()[1]).toBeCloseTo(0.9, 6);
  });

  it('can hold new nodes back until there is a place to show them', () => {
    const before = openStage(vault(['a', 'b']));
    const growth = createGrowth(before);
    growth.rebase(changeStage(before, vault(['a', 'c'])));
    for (let frame = 0; frame < 60; frame += 1) growth.step(1 / 60, false);
    expect(growth.nodes()[1]).toBe(0);
    expect(growth.nodes()[3]).toBeLessThan(0.3);
    run(growth, 1);
    expect(growth.nodes()[1]).toBeGreaterThan(0.5);
  });
});
