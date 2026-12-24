import { describe, expect, it } from 'vitest';
import { fanOut } from '../../src/plugin/fanOut';

const fail = (): void => {
  throw new Error('a listener failed');
};

describe('fanOut', () => {
  it('gives each event to every listener in turn, also after one that throws', () => {
    const heard: string[] = [];
    const { send } = fanOut<string>([(event) => heard.push(`first ${event}`), fail, (event) => heard.push(`last ${event}`)]);
    send('a');
    send('b');
    expect(heard).toEqual(['first a', 'last a', 'first b', 'last b']);
  });

  it('gives events to a listener from when it is added until it is removed', () => {
    const heard: string[] = [];
    const { send, add } = fanOut<string>([(event) => heard.push(`fixed ${event}`)]);
    send('a');
    const remove = add((event) => heard.push(`added ${event}`));
    send('b');
    remove();
    remove();
    send('c');
    expect(heard).toEqual(['fixed a', 'fixed b', 'added b', 'fixed c']);
  });

  it('reaches the others when an added listener throws', () => {
    const heard: string[] = [];
    const { send, add } = fanOut<string>([(event) => heard.push(`fixed ${event}`)]);
    add(fail);
    add((event) => heard.push(`last ${event}`));
    send('a');
    expect(heard).toEqual(['fixed a', 'last a']);
  });

  it('removes one of two that are the same function', () => {
    const heard: string[] = [];
    const listener = (event: string): unknown => heard.push(event);
    const { send, add } = fanOut<string>([]);
    const remove = add(listener);
    add(listener);
    remove();
    send('a');
    expect(heard).toEqual(['a']);
  });

  it('gives nothing to a listener that an earlier one removes during the event', () => {
    const heard: string[] = [];
    const removals: (() => void)[] = [];
    const { send, add } = fanOut<string>([() => removals.forEach((remove) => remove())]);
    removals.push(add((event) => heard.push(event)));
    send('a');
    expect(heard).toEqual([]);
  });
});
