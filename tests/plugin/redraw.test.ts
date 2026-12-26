import { describe, expect, it } from 'vitest';
import { createRedraw } from '../../src/plugin/redraw';
import type { Redraw } from '../../src/plugin/redraw';
import { FakeWindow } from '../fakes/dom';

type World = { readonly redraw: Redraw; readonly win: FakeWindow; readonly next: { at: number | null }; readonly drawn: () => number };

const setUp = (): World => {
  const win = new FakeWindow();
  const next: { at: number | null } = { at: null };
  let drawn = 0;
  const redraw = createRedraw({
    window: () => win,
    now: () => 1000,
    nextChange: () => next.at,
    draw: () => {
      drawn += 1;
    },
  });
  return { redraw, win, next, drawn: () => drawn };
};

describe('the redraw of the name tags', () => {
  it('draws once, in the next animation frame, however often it is asked', () => {
    const world = setUp();
    world.redraw.schedule();
    world.redraw.schedule();
    expect([world.drawn(), world.win.frames()]).toEqual([0, 1]);
    world.win.runFrames();
    expect([world.drawn(), world.win.frames(), world.win.timers()]).toEqual([1, 0, []]);
  });

  it('sets one timer for the next change, and draws at it', () => {
    const world = setUp();
    world.next.at = 6000;
    world.redraw.schedule();
    world.win.runFrames();
    world.redraw.schedule();
    world.win.runFrames();
    expect(world.win.timers()).toEqual([5000]);
    world.next.at = null;
    world.win.runTimers();
    world.win.runFrames();
    expect([world.drawn(), world.win.timers()]).toEqual([3, []]);
  });

  it('does not wait less than nothing for a change that is past', () => {
    const world = setUp();
    world.next.at = 500;
    world.redraw.schedule();
    world.win.runFrames();
    expect(world.win.timers()).toEqual([0]);
  });

  it('draws nothing after it has stopped, and leaves no frame or timer', () => {
    const world = setUp();
    world.next.at = 6000;
    world.redraw.schedule();
    world.win.runFrames();
    world.redraw.schedule();
    world.redraw.stop();
    expect([world.win.frames(), world.win.timers()]).toEqual([0, []]);
    world.redraw.schedule();
    expect(world.win.frames()).toBe(0);
  });
});
