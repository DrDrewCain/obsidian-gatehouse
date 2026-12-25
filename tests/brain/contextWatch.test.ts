import { describe, expect, it } from 'vitest';
import { watchContext } from '../../src/brain/contextWatch';

const watched = () => {
  const canvas = new EventTarget();
  const listening = new AbortController();
  const told: boolean[] = [];
  watchContext(canvas, (lost) => told.push(lost), listening.signal);
  const raise = (type: string): boolean => canvas.dispatchEvent(new Event(type));
  return { told, lose: () => raise('webglcontextlost'), restore: () => raise('webglcontextrestored'), end: () => listening.abort() };
};

describe('watching the graphics context of a canvas', () => {
  it('tells a loss once', () => {
    const { told, lose } = watched();
    lose();
    expect(told).toEqual([true]);
  });

  it('does not tell again for a second loss without a return', () => {
    const { told, lose } = watched();
    lose();
    lose();
    expect(told).toEqual([true]);
  });

  it('tells a return, and then the next loss', () => {
    const { told, lose, restore } = watched();
    lose();
    restore();
    lose();
    expect(told).toEqual([true, false, true]);
  });

  it('tells nothing for a return without a loss', () => {
    const { told, restore } = watched();
    restore();
    expect(told).toEqual([]);
  });

  it('tells nothing once the listening has ended', () => {
    const { told, lose, restore, end } = watched();
    end();
    lose();
    restore();
    expect(told).toEqual([]);
  });
});
