import { describe, expect, it } from 'vitest';
import { createCameraRig, pickNearest } from '../../src/brain/camera';
import type { CameraRig } from '../../src/brain/camera';

const FRAME = 1 / 60;

const run = (rig: CameraRig, from: number, seconds: number): number => {
  const frames = Math.round(seconds / FRAME);
  for (let index = 1; index <= frames; index += 1) rig.step(from + index * FRAME * 1000, FRAME);
  return from + frames * FRAME * 1000;
};

const angleOf = ({ eye, focus }: CameraRig): number => Math.atan2(eye.x - focus.x, eye.z - focus.z);
const distanceOf = ({ eye, focus }: CameraRig): number => Math.hypot(eye.x - focus.x, eye.y - focus.y, eye.z - focus.z);
const turned = (from: number, to: number): number => Math.abs(Math.atan2(Math.sin(to - from), Math.cos(to - from)));

const ready = (still = false): { readonly rig: CameraRig; readonly now: number } => {
  const rig = createCameraRig(still);
  rig.fit(100, 0, 1.6);
  return { rig, now: run(rig, 0, 12) };
};

describe('the camera', () => {
  it('orbits slowly on its own', () => {
    const { rig, now } = ready();
    const before = angleOf(rig);
    run(rig, now, 1);
    const turn = turned(before, angleOf(rig));
    expect(turn).toBeGreaterThan(0.01);
    expect(turn).toBeLessThan(0.15);
  });

  it('follows a drag and settles after it, without a jump', () => {
    const { rig, now } = ready();
    const before = angleOf(rig);
    rig.drag(0.2, 0, now);
    rig.step(now + 16, FRAME);
    const first = turned(before, angleOf(rig));
    run(rig, now + 16, 0.8);
    expect(turned(before, angleOf(rig))).toBeGreaterThan(first * 2);
  });

  it('leaves the orbit alone while a hand is on it and eases back in after a few idle seconds', () => {
    const { rig, now } = ready();
    rig.drag(0.1, 0, now);
    const calm = run(rig, now, 2.5);
    const held = angleOf(rig);
    const later = run(rig, calm, 0.5);
    expect(turned(held, angleOf(rig))).toBeLessThan(0.002);
    const waking = run(rig, later, 1.2);
    const start = angleOf(rig);
    run(rig, waking, FRAME);
    const slow = turned(start, angleOf(rig));
    const awake = run(rig, waking, 8);
    const middle = angleOf(rig);
    run(rig, awake, FRAME);
    expect(slow).toBeLessThan(turned(middle, angleOf(rig)));
  });

  it('comes nearer and goes further with the wheel, within limits', () => {
    const { rig, now } = ready();
    const usual = distanceOf(rig);
    rig.zoom(-300, now);
    const near = run(rig, now, 2);
    expect(distanceOf(rig)).toBeLessThan(usual);
    rig.zoom(1e9, near);
    const far = run(rig, near, 4);
    expect(distanceOf(rig)).toBeLessThan(usual * 4);
    rig.zoom(-1e9, far);
    run(rig, far, 4);
    expect(distanceOf(rig)).toBeGreaterThan(usual / 12);
  });

  it('never tips over the top', () => {
    const { rig, now } = ready();
    rig.drag(0, 50, now);
    run(rig, now, 2);
    expect(Math.hypot(rig.eye.x - rig.focus.x, rig.eye.z - rig.focus.z)).toBeGreaterThan(5);
  });

  it('stands still for a person who asked for less motion, and still answers the hand', () => {
    const { rig, now } = ready(true);
    const before = { ...rig.eye };
    const later = run(rig, now, 10);
    expect(rig.eye).toEqual(before);
    rig.drag(0.2, 0, later);
    rig.step(later + 16, FRAME);
    expect(rig.eye).not.toEqual(before);
    const placed = { ...rig.eye };
    rig.step(later + 32, FRAME);
    expect(rig.eye).toEqual(placed);
  });
});

describe('pickNearest', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const positions = new Float32Array([0, 0, 0, 0, 0.5, 0, 0, 0, 0.02, 0, 0, 0, 0, 5, 0, 0]);
  const at = (x: number, y: number, reach = 12): number | null =>
    pickNearest({ places: positions, count: 4, matrix: identity, width: 200, height: 100, x, y, reach });

  it('finds the node under a point', () => {
    expect(at(150, 50)).toBe(1);
  });

  it('takes the nearest of two', () => {
    expect(at(103, 50)).toBe(2);
    expect(at(99, 50)).toBe(0);
  });

  it('finds nothing in empty space, and nothing that lies outside the view', () => {
    expect(at(20, 20)).toBeNull();
    expect(at(100, 50, 0)).toBe(0);
  });
});
