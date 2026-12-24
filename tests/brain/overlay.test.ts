import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentFrame, Pool } from '../../src/brain/activity';
import { createOverlay } from '../../src/brain/overlay';
import { FakeDocument } from '../fakes/dom';

const SPOT = { x: 10, y: 10, visible: true };

const agentsNamed = (...names: readonly string[]): Pool<AgentFrame> => ({
  count: names.length,
  items: names.map((name) => ({ name, colour: 0, from: null, to: null, progress: 0, presence: 1, heat: 1, light: 1, berth: 0 })),
});

beforeEach(() => vi.stubGlobal('document', new FakeDocument()));
afterEach(() => vi.unstubAllGlobals());

const openOverlay = () => {
  const asked: string[] = [];
  const host = document.createElement('div');
  const overlay = createOverlay(host, (name) => {
    asked.push(name);
    return `<${name}>`;
  });
  return { asked, host, overlay };
};

describe('the words over the brain', () => {
  it('give the name of a note through the function they are handed, once for each name', () => {
    const { asked, host, overlay } = openOverlay();
    for (const name of ['Plan', 'Plan', 'Log']) overlay.showLabel(name, SPOT);
    expect(host.textContent).toBe('<Log>');
    expect(asked).toEqual(['Plan', 'Log']);
  });

  it('give the name of a client through the same function, and take its row away with the client', () => {
    const { asked, host, overlay } = openOverlay();
    overlay.showAgents(agentsNamed('codex', 'probe'));
    overlay.showAgents(agentsNamed('codex', 'probe'));
    expect(host.textContent).toBe('<codex><probe>');
    expect(asked).toEqual(['codex', 'probe']);
    overlay.showAgents(agentsNamed('probe'));
    expect(host.textContent).toBe('<probe>');
  });
});
