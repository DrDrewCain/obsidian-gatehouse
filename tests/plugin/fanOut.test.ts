import { describe, expect, it } from 'vitest';
import { fanOut } from '../../src/plugin/fanOut';

describe('fanOut', () => {
  it('gives each event to every listener in turn, also after one that throws', () => {
    const heard: string[] = [];
    const send = fanOut<string>([
      (event) => heard.push(`first ${event}`),
      () => {
        throw new Error('a listener failed');
      },
      (event) => heard.push(`last ${event}`),
    ]);
    send('a');
    send('b');
    expect(heard).toEqual(['first a', 'last a', 'first b', 'last b']);
  });
});
