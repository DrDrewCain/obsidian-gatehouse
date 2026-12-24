import { describe, expect, it } from 'vitest';
import { createActivity } from '../../src/brain/activity';
import type { Activity, AgentFrame } from '../../src/brain/activity';
import { changeStage, openStage, pruneStage } from '../../src/brain/change';
import type { Rename, StageChange } from '../../src/brain/change';
import { buildGraph } from '../../src/brain/graph';
import type { BrainGraph } from '../../src/brain/graph';
import type { LiveEvent, RequestEvent, ResultEvent } from '../../src/core/events';

const AGENT = 'codex';
const COLOUR = 3;

const vault = (names: readonly string[], links: readonly (readonly [string, string])[] = []): BrainGraph =>
  buildGraph({ nodes: names.map((name) => ({ kind: 'note', id: `${name}.md` })), links: links.map(([from, to]) => ({ from: `${from}.md`, to: `${to}.md` })) });

const request = (name: string, method: RequestEvent['method'] = 'notes.read'): RequestEvent => ({
  kind: 'request', time: '', origin: 'agent', client: AGENT, method, path: `${name}.md`, heading: null,
});
const result = (name: string, method: RequestEvent['method'] = 'notes.read'): ResultEvent => ({
  kind: 'result', time: '', origin: 'agent', client: AGENT, method, path: `${name}.md`, ok: true, code: null, changeId: null,
});

type Bench = {
  readonly activity: Activity;
  readonly at: (now: number, ...events: readonly LiveEvent[]) => void;
  readonly change: (now: number, next: BrainGraph, renamed?: readonly Rename[]) => StageChange;
  readonly prune: (now: number) => void;
  readonly agent: (now: number) => AgentFrame;
  readonly nodeAt: (now: number) => string | null;
};

const bench = (graph: BrainGraph, still = false): Bench => {
  const time = { now: 0 };
  let stage = openStage(graph);
  const activity = createActivity({ graph, colourOf: () => COLOUR, clock: () => time.now, still });
  const agent = (now: number): AgentFrame => {
    const found = activity.frame(now).agents.items[0];
    if (found === undefined || activity.frame(now).agents.count === 0) throw new Error('no agent');
    return { ...found };
  };
  return {
    activity,
    agent,
    at: (now, ...events) => {
      time.now = now;
      for (const event of events) activity.push(event);
    },
    change: (now, next, renamed) => {
      time.now = now;
      const made = changeStage(stage, next, renamed);
      stage = made;
      activity.rebase(made);
      return made;
    },
    prune: (now) => {
      time.now = now;
      const made = pruneStage(stage);
      stage = made;
      activity.rebase(made);
    },
    nodeAt: (now) => stage.graph.nodes[agent(now).to ?? -1]?.id ?? null,
  };
};

const energies = (activity: Activity, now: number): readonly number[] => [...activity.frame(now).energy];

describe('activity whose graph changes', () => {
  it('keeps the energy, the colour and the pulses of the nodes that stay', () => {
    const graph = vault(['b', 'c', 'd'], [['b', 'c'], ['b', 'd']]);
    const { activity, at, change } = bench(graph);
    at(0, result('b', 'notes.append'));
    for (const now of [200, 700, 1200, 1900]) {
      const { activity: other, at: play, change: alter } = bench(graph);
      play(0, result('b', 'notes.append'));
      const before = energies(other, now);
      const pulses = other.frame(now).pulses.count;
      const made = alter(now, vault(['a', 'b', 'c', 'cc', 'd'], [['b', 'c'], ['b', 'cc'], ['b', 'a']]));
      const frame = other.frame(now);
      expect([...made.carry].map((from) => (from < 0 ? 0 : before[from]))).toEqual([...frame.energy]);
      expect(frame.pulses.count).toBe(pulses);
      expect(frame.tint[1]).toBe(COLOUR);
    }
    change(500, graph);
    expect(energies(activity, 500)).toHaveLength(3);
  });

  it('keeps the energy of a renamed node under its new name', () => {
    const { activity, at, change } = bench(vault(['a', 'b']));
    at(0, result('a'));
    const [before] = energies(activity, 400);
    change(400, vault(['b', 'z']), [{ from: 'a.md', to: 'z.md' }]);
    expect(energies(activity, 400)).toEqual([0, before]);
    at(400, request('z'));
    expect(activity.frame(2400).agents.items[0]?.to).toBe(1);
  });

  it('keeps a spark on its way, and the light that waits for it', () => {
    const { activity, at, change, agent, nodeAt } = bench(vault(['b', 'c']));
    at(0, request('b'));
    at(3000, request('c'), result('c', 'notes.append'));
    const before = agent(3400);
    change(3400, vault(['a', 'b', 'c'], [['a', 'c']]));
    expect(agent(3400)).toMatchObject({ from: 1, to: 2, progress: before.progress, light: 1 });
    expect(nodeAt(4200)).toBe('c.md');
    expect(activity.frame(4100).flares).toMatchObject({ count: 1 });
    expect(activity.frame(4100).flares.items[0]?.node).toBe(2);
  });

  it('sends a read that has not begun along the links of the new graph', () => {
    const { activity, at, change } = bench(vault(['a', 'b', 'c'], [['a', 'b']]));
    at(0, request('a'), result('a'));
    change(300, vault(['a', 'b', 'c'], [['a', 'c']]));
    const frame = activity.frame(1700);
    expect(frame.pulses.items.slice(0, frame.pulses.count).map(({ to }) => to)).toEqual([2]);
  });

  it.each([false, true])('stops a spark where it is and fades it when its node goes (less motion: %s)', (still) => {
    const { activity, at, change, agent, prune } = bench(vault(['a', 'b']), still);
    activity.setClients([AGENT]);
    at(0, request('a'));
    at(3000, request('b'), result('b'));
    const before = agent(3400);
    change(3400, vault(['a']));
    const frozen = agent(3400);
    expect(frozen).toMatchObject({ from: before.from, to: 1, progress: before.progress, light: 1, presence: 1 });
    const fading = Array.from({ length: 100 }, (_, index) => agent(3400 + index * 14));
    expect(fading.every(({ progress, berth, to }) => progress === frozen.progress && berth === frozen.berth && to === 1)).toBe(true);
    expect(Math.max(...fading.slice(1).map(({ light }, index) => (fading[index]?.light ?? 0) - light))).toBeLessThan(0.05);
    expect(fading.at(-1)?.light).toBeLessThan(0.02);
    const after = agent(4900);
    expect(after).toMatchObject({ from: null, to: null, presence: 1, berth: frozen.berth + 1 });
    expect(after.light).toBeLessThan(0.1);
    prune(6000);
    expect(agent(8000)).toMatchObject({ to: null, light: 1, presence: 1 });
    expect(activity.frame(8000).energy).toHaveLength(1);
  });

  it('fades a spark that rests on a node that goes', () => {
    const { at, change, agent } = bench(vault(['a', 'b']));
    at(0, request('b'));
    change(4000, vault(['a']));
    expect(agent(4000)).toMatchObject({ to: 1, progress: 1, light: 1 });
    expect(agent(4700).light).toBeLessThan(0.7);
    expect(agent(8000)).toMatchObject({ to: null, light: 1 });
  });

  it('takes a spark that lost its node to the next one from beside the graph, and no light comes before it', () => {
    const { activity, at, change, agent } = bench(vault(['a', 'b', 'c']));
    at(0, request('b'));
    at(3000, request('c'));
    change(3400, vault(['a', 'b']));
    at(3600, request('a'), result('a', 'notes.append'));
    expect(agent(3700)).toMatchObject({ to: 2 });
    const travelling = agent(5000);
    expect(travelling).toMatchObject({ from: null, to: 0 });
    expect(travelling.progress).toBeLessThan(0.5);
    expect(activity.frame(5000).energy[0]).toBe(0);
    expect(agent(6500)).toMatchObject({ to: 0, progress: 1, light: 1 });
    expect(activity.frame(6000).flares.count).toBe(1);
  });

  it('goes on to a node it was to visit after the one that went, with its light', () => {
    const { activity, at, change, agent } = bench(vault(['a', 'b', 'c']));
    at(0, request('a'));
    at(3000, request('c'));
    at(3100, request('b'), result('b', 'notes.append'));
    change(3400, vault(['a', 'b']));
    const seen = Array.from({ length: 300 }, (_, index) => 3400 + index * 16).map((now) => ({ flares: activity.frame(now).flares.count, agent: agent(now) }));
    const flared = seen.find(({ flares }) => flares > 0);
    expect(flared?.agent).toMatchObject({ from: null, to: 1 });
    expect(flared?.agent.progress).toBeGreaterThan(0.97);
  });

  it('goes on past a second node that goes while the spark is still fading from the first', () => {
    const { at, change, agent, nodeAt } = bench(vault(['a', 'b', 'c', 'd']));
    at(0, request('d'));
    change(3000, vault(['a', 'b', 'c']));
    at(3100, request('b'));
    at(3150, request('c'));
    change(3300, vault(['a', 'c']));
    expect(agent(3300)).toMatchObject({ progress: 1 });
    expect(agent(3300).light).toBeGreaterThan(0.8);
    expect(nodeAt(9000)).toBe('c.md');
  });

  it('skips a waiting node that goes and keeps to the way it is on', () => {
    const { at, change, agent, nodeAt } = bench(vault(['a', 'b', 'c', 'd']));
    at(0, request('a'));
    at(3000, request('b'));
    at(3050, request('c'));
    at(3100, request('d'));
    const before = agent(3300);
    change(3300, vault(['a', 'b', 'd']));
    expect(agent(3300).progress).toBe(before.progress);
    expect(nodeAt(3300)).toBe('b.md');
    const seen = new Set(Array.from({ length: 300 }, (_, index) => nodeAt(3300 + index * 16)));
    expect([...seen]).toEqual(['b.md', 'd.md']);
  });

  it('forgets a node it came from once that node has been pruned, without a jump', () => {
    const { at, change, agent, prune } = bench(vault(['a', 'b']));
    at(0, request('b'));
    at(3000, request('a'));
    change(4500, vault(['a']));
    const before = agent(7000);
    prune(7000);
    expect(agent(7000)).toEqual({ ...before, from: null });
  });
});

describe('an event for a note the graph does not hold yet', () => {
  it('is shown when the note arrives, spark first', () => {
    const { activity, at, change, agent } = bench(vault(['a', 'b']));
    at(0, request('a'));
    at(3000, request('new', 'notes.create'));
    at(3010, result('new', 'notes.create'));
    expect(agent(3100)).toMatchObject({ to: 0, progress: 1 });
    change(3200, vault(['a', 'b', 'new'], [['new', 'a']]));
    expect(agent(3200)).toMatchObject({ from: 0, to: 2, progress: 0 });
    expect(activity.frame(3600).flares.count).toBe(0);
    expect(activity.frame(4300).flares.items[0]).toMatchObject({ kind: 'change', node: 2 });
    expect(activity.frame(4300).flares.count).toBe(1);
  });

  it('is shown once', () => {
    const { at, change, agent } = bench(vault(['a']));
    at(3000, request('new', 'notes.create'));
    change(3100, vault(['a', 'new']));
    at(3200, request('a'));
    change(4000, vault(['a', 'b', 'new']));
    expect(agent(9000).to).toBe(0);
  });

  it('is let go when the note does not come within a few seconds', () => {
    const { at, change, agent } = bench(vault(['a']));
    at(0, request('new', 'notes.create'));
    change(9000, vault(['a', 'new']));
    expect(agent(9000)).toMatchObject({ to: null });
  });

  it('does not call a spark back from where it has gone since', () => {
    const { activity, at, change, agent } = bench(vault(['a']));
    at(0, request('new', 'notes.create'), result('new', 'notes.create'));
    at(100, request('a'));
    change(300, vault(['a', 'new']));
    expect(agent(300)).toMatchObject({ to: 0 });
    expect(agent(4000)).toMatchObject({ to: 0 });
    expect(activity.frame(700).flares.items[0]?.node).toBe(1);
  });
});
