import { describe, expect, it } from 'vitest';
import { createActivity, METHOD_EFFECTS, PERSON_COLOUR, REFUSAL_COLOUR } from '../../src/brain/activity';
import type { Activity, AgentFrame, BrainFrame, FlareFrame, PulseFrame } from '../../src/brain/activity';
import { buildGraph } from '../../src/brain/graph';
import type { LiveEvent, RequestEvent, ResultEvent } from '../../src/core/events';
import { PERSON } from '../../src/core/events';
import { METHODS } from '../../src/shared/protocol';

const graph = buildGraph({
  nodes: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ kind: 'note', id: `${name}.md` })),
  links: [{ from: 'a.md', to: 'b.md' }, { from: 'c.md', to: 'a.md' }, { from: 'd.md', to: 'e.md' }],
});
const [A, B, C, D] = [0, 1, 2, 3];
const AGENT = 'claude-code';
const LONG = 60_000;

const request = (changes: Partial<RequestEvent> = {}): RequestEvent => ({
  kind: 'request', time: '2026-01-01T00:00:00.000Z', origin: 'agent', client: AGENT, method: 'notes.read', path: 'a.md', heading: null, ...changes,
});
const result = (changes: Partial<ResultEvent> = {}): ResultEvent => ({
  kind: 'result', time: '2026-01-01T00:00:00.000Z', origin: 'agent', client: AGENT, method: 'notes.read', path: 'a.md', ok: true, code: null, changeId: null, ...changes,
});

type Bench = {
  readonly activity: Activity;
  readonly at: (now: number, ...events: readonly LiveEvent[]) => void;
};

const bench = (still = false): Bench => {
  const time = { now: 0 };
  const activity = createActivity({ graph, colourOf: (name) => name.length, clock: () => time.now, still });
  const at = (now: number, ...events: readonly LiveEvent[]): void => {
    time.now = now;
    for (const event of events) activity.push(event);
  };
  return { activity, at };
};

const agentsIn = (frame: BrainFrame): readonly AgentFrame[] => frame.agents.items.slice(0, frame.agents.count).map((agent) => ({ ...agent }));
const pulsesIn = (frame: BrainFrame): readonly PulseFrame[] => frame.pulses.items.slice(0, frame.pulses.count).map((pulse) => ({ ...pulse }));
const flaresIn = (frame: BrainFrame): readonly FlareFrame[] => frame.flares.items.slice(0, frame.flares.count).map((flare) => ({ ...flare }));
const energyAt = (activity: Activity, now: number, node: number): number => activity.frame(now).energy[node] ?? Number.NaN;

type Seen = { readonly now: number; readonly energy: readonly number[]; readonly agents: readonly AgentFrame[]; readonly pulses: readonly PulseFrame[]; readonly flares: readonly FlareFrame[] };

const watch = (activity: Activity, from: number, to: number): readonly Seen[] =>
  Array.from({ length: Math.floor((to - from) / 16) + 1 }, (_, index): Seen => {
    const now = from + index * 16;
    const frame = activity.frame(now);
    return { now, energy: [...frame.energy], agents: agentsIn(frame), pulses: pulsesIn(frame), flares: flaresIn(frame) };
  });

const peak = (seen: readonly Seen[], node: number): number => Math.max(...seen.map(({ energy }) => energy[node] ?? 0));

describe('a request', () => {
  it("sends that client's spark to the node and raises the node as it arrives", () => {
    const { activity, at } = bench();
    at(0, request());
    const seen = watch(activity, 0, 2000);
    const travel = seen.map(({ agents }) => agents[0]?.progress ?? Number.NaN);
    expect(seen[0]?.agents[0]).toMatchObject({ name: AGENT, colour: AGENT.length, from: null, to: A, progress: 0 });
    expect(travel.every((value, index) => index === 0 || value >= (travel[index - 1] ?? 0))).toBe(true);
    expect(travel.at(-1)).toBe(1);
    expect(seen[0]?.energy[A]).toBe(0);
    expect(peak(seen, A)).toBeGreaterThan(0.4);
    expect(seen.find(({ energy }) => (energy[A] ?? 0) > 0.05)?.agents[0]?.progress).toBeGreaterThan(0.6);
    expect(peak(seen, B)).toBe(0);
  });

  it('starts and ends the travel gently', () => {
    const { activity, at } = bench();
    at(0, request());
    const seen = watch(activity, 0, 2000).map(({ agents }) => agents[0]?.progress ?? 0);
    const strides = seen.slice(1).map((value, index) => value - (seen[index] ?? 0));
    const moving = strides.filter((stride) => stride > 0);
    const fastest = Math.max(...strides);
    expect(moving[0]).toBeLessThan(fastest / 4);
    expect(moving.at(-1)).toBeLessThan(fastest / 4);
  });

  it('leaves from the node the spark is at', () => {
    const { activity, at } = bench();
    at(0, request());
    at(3000, request({ path: 'd.md' }));
    expect(agentsIn(activity.frame(3000))[0]).toMatchObject({ from: A, to: D, progress: 0 });
  });

  it('finishes the way it is on before it turns to the next node', () => {
    const { activity, at } = bench();
    at(0, request());
    at(200, request({ path: 'd.md' }));
    const seen = watch(activity, 200, 4000);
    expect(seen[0]?.agents[0]?.to).toBe(A);
    const turn = seen.findIndex(({ agents }) => agents[0]?.to === D);
    expect(seen[turn - 1]?.agents[0]?.progress).toBeGreaterThan(0.97);
    expect(seen[turn]?.agents[0]?.progress).toBeLessThan(0.1);
    expect(seen.at(-1)?.agents[0]).toMatchObject({ from: A, to: D, progress: 1 });
  });

  it('keeps up with a client that asks faster than a spark can travel', () => {
    const { activity, at } = bench();
    const paths = ['a.md', 'd.md', 'b.md', 'c.md'];
    for (let index = 0; index < 80; index += 1) at(index * 50, request({ path: paths[index % 4] ?? 'a.md' }));
    expect(agentsIn(activity.frame(4000 + 2000))[0]).toMatchObject({ to: C, progress: 1 });
  });

  it('gives each client its own spark', () => {
    const { activity, at } = bench();
    at(0, request(), request({ client: 'codex', path: 'd.md' }));
    expect(agentsIn(activity.frame(2000)).map(({ name, colour, to }) => [name, colour, to])).toEqual([[AGENT, AGENT.length, A], ['codex', 5, D]]);
  });
});

describe('a result that is ok', () => {
  it('glows and sends a faint pulse along each link to neighbours that glow less', () => {
    const { activity, at } = bench();
    at(0, request());
    at(2000, result());
    const seen = watch(activity, 2000, 6000);
    const pulses = seen.flatMap((frame) => frame.pulses);
    expect(new Set(pulses.map(({ link, from, to }) => `${link}:${from}:${to}`))).toEqual(new Set([`0:${A}:${B}`, `1:${A}:${C}`]));
    expect(Math.max(...pulses.map(({ strength }) => strength))).toBeLessThan(0.8);
    expect(peak(seen, A)).toBeGreaterThan(peak(seen, B));
    expect(peak(seen, B)).toBeGreaterThan(0.1);
    expect(peak(seen, C)).toBeCloseTo(peak(seen, B), 5);
    expect(peak(seen, D)).toBe(0);
    expect(seen.flatMap((frame) => frame.flares)).toEqual([]);
  });

  it('lights a neighbour only once the pulse has reached it', () => {
    const { activity, at } = bench();
    at(0, result());
    const seen = watch(activity, 0, 4000);
    const lit = seen.find(({ energy }) => (energy[B] ?? 0) > 0.02);
    expect(lit?.pulses[0]?.progress ?? 1).toBeGreaterThan(0.75);
  });

  it('waits for the spark that is still on its way', () => {
    const { activity, at } = bench();
    at(0, request());
    at(5, result({ method: 'notes.append' }));
    const early = watch(activity, 5, 600);
    expect(early.flatMap(({ flares, pulses }) => [...flares, ...pulses])).toEqual([]);
    const flaring = watch(activity, 600, 4000).find(({ flares }) => flares.length > 0);
    expect(flaring?.agents[0]).toMatchObject({ to: A });
    expect(flaring?.agents[0]?.progress).toBeGreaterThan(0.97);
  });

  it('shows one flare for changes that waited for the same arrival', () => {
    const { activity, at } = bench();
    at(0, request());
    at(5, result({ method: 'notes.append' }), result({ method: 'notes.append' }), result({ method: 'notes.append' }));
    const most = Math.max(...watch(activity, 5, 4000).map(({ flares }) => flares.length));
    expect(most).toBe(1);
  });

  const methods = METHODS.flatMap((method) => (method === 'hello' ? [] : [method]));

  it.each(methods)('draws the right thing for %s', (method) => {
    const { activity, at } = bench();
    at(0, result({ method }));
    const seen = watch(activity, 0, 4000);
    const flares = seen.flatMap((frame) => frame.flares);
    const changes = !['vault.info', 'notes.list', 'notes.search', 'notes.read', 'notes.open', 'changes.list', 'lessons.recall', 'lessons.review'].includes(method);
    expect(METHOD_EFFECTS[method]).toBe(changes ? 'change' : 'read');
    expect(flares.length > 0).toBe(changes);
    expect(flares.every(({ kind, node, colour }) => kind === 'change' && node === A && colour === AGENT.length)).toBe(true);
    expect(peak(seen, A)).toBeGreaterThan(0.5);
  });

  it('opens a flare from nothing to its full size and lets it thin out', () => {
    const { activity, at } = bench();
    at(0, result({ method: 'notes.replace' }));
    const flares = watch(activity, 0, 4000).flatMap((frame) => frame.flares);
    expect(flares[0]?.progress).toBeLessThan(0.1);
    expect(flares.at(-1)?.progress).toBeGreaterThan(0.95);
    expect(flares.at(-1)?.strength).toBeLessThan(0.1);
  });
});

describe('a result that is not ok', () => {
  it.each(['notes.read', 'notes.replace', 'unknown'] as const)('makes a short red shiver for %s and nothing travels', (method) => {
    const { activity, at } = bench();
    at(0, result({ method, ok: false, code: 'CONFLICT' }));
    const seen = watch(activity, 0, 4000);
    const flares = seen.flatMap((frame) => frame.flares);
    expect(new Set(flares.map(({ kind, node, colour }) => `${kind}:${node}:${colour}`))).toEqual(new Set([`refusal:${A}:${REFUSAL_COLOUR}`]));
    expect(seen.flatMap((frame) => frame.pulses)).toEqual([]);
    expect(peak(seen, B)).toBe(0);
    expect(seen.filter(({ flares: live }) => live.length > 0).at(-1)?.now).toBeLessThan(1200);
  });
});

describe('a client that was turned away', () => {
  it('does not warm the spark of the one of that name that is here', () => {
    const { activity, at } = bench();
    activity.setClients([AGENT]);
    at(1000, result({ method: 'hello', path: null, ok: false, code: 'RATE_LIMITED' }));
    expect(Math.max(...watch(activity, 1000, 2000).map(({ agents }) => agents[0]?.heat ?? Number.NaN))).toBe(0);
  });
});

describe('the origin', () => {
  it('shows a person in white and moves no spark, even under the name of an agent', () => {
    const { activity, at } = bench();
    at(0, request());
    at(3000, request({ origin: 'person', path: 'd.md' }), result({ origin: 'person', method: 'changes.undo', path: 'd.md' }));
    const seen = watch(activity, 3000, 6000);
    expect(seen.every(({ agents }) => agents.length === 1 && agents[0]?.to === A)).toBe(true);
    expect(new Set(seen.flatMap(({ flares }) => flares.map(({ colour }) => colour)))).toEqual(new Set([PERSON_COLOUR]));
    expect(new Set(seen.flatMap(({ pulses }) => pulses.map(({ colour }) => colour)))).toEqual(new Set([PERSON_COLOUR]));
    expect(peak(seen, D)).toBeGreaterThan(0.5);
  });

  it('brings no spark for a person who has done nothing else', () => {
    const { activity, at } = bench();
    at(0, request({ origin: 'person', client: PERSON }));
    expect(activity.frame(100).agents.count).toBe(0);
  });

  it("moves the spark of an agent that took the person's name", () => {
    const { activity, at } = bench();
    at(0, request({ client: PERSON }));
    expect(agentsIn(activity.frame(2000))[0]).toMatchObject({ name: PERSON, colour: PERSON.length, to: A });
  });

  it("does not wait for an agent's spark before it shows what the person did", () => {
    const { activity, at } = bench();
    at(0, request(), result({ origin: 'person', method: 'changes.undo' }));
    expect(watch(activity, 0, 200).some(({ flares }) => flares.length > 0)).toBe(true);
  });
});

describe('an event with nowhere to go', () => {
  it.each([[null], ['gone.md'], ['']])('moves nothing for the path %s and still counts as the client being active', (path) => {
    const { activity, at } = bench();
    activity.setClients([AGENT]);
    expect(agentsIn(activity.frame(0))[0]).toMatchObject({ to: null, heat: 0 });
    at(10_000, request({ path, method: 'notes.search' }), result({ path, method: 'notes.search' }));
    const seen = watch(activity, 10_000, 14_000);
    expect(seen.every(({ energy }) => energy.every((value) => value === 0))).toBe(true);
    expect(seen.flatMap(({ pulses, flares }) => [...pulses, ...flares])).toEqual([]);
    expect(seen.every(({ agents }) => agents[0]?.to === null)).toBe(true);
    expect(Math.max(...seen.map(({ agents }) => agents[0]?.heat ?? 0))).toBeGreaterThan(0.8);
  });

  it('leaves the spark where it was', () => {
    const { activity, at } = bench();
    at(0, request());
    at(3000, request({ path: null, method: 'vault.info' }));
    expect(agentsIn(activity.frame(3100))[0]).toMatchObject({ to: A, progress: 1 });
  });
});

describe('time', () => {
  it('brings everything to rest', () => {
    const { activity, at } = bench();
    at(0, request(), result({ method: 'notes.append' }), result({ ok: false, code: 'INTERNAL' }), request({ client: 'codex', path: 'd.md' }), result({ client: 'codex', path: 'd.md' }));
    expect(activity.frame(500).resting).toBe(false);
    const frame = activity.frame(LONG);
    expect([...frame.energy]).toEqual([0, 0, 0, 0, 0]);
    expect(pulsesIn(frame)).toEqual([]);
    expect(flaresIn(frame)).toEqual([]);
    expect(agentsIn(frame).map(({ heat, progress }) => [heat, progress])).toEqual([[0, 1], [0, 1]]);
    expect(frame.resting).toBe(true);
  });

  it('keeps every number between 0 and 1 and lets nothing snap', () => {
    const { activity, at } = bench();
    for (let index = 0; index < 30; index += 1) at(index * 40, request(), result({ method: index % 2 === 0 ? 'notes.read' : 'notes.append' }));
    const seen = watch(activity, 1200, 9000);
    for (const [index, { energy, agents, pulses, flares }] of seen.entries()) {
      const units = [...energy, ...agents.flatMap(({ progress, presence, heat }) => [progress, presence, heat]), ...pulses.flatMap(({ progress, strength }) => [progress, strength]), ...flares.flatMap(({ progress, strength }) => [progress, strength])];
      expect(units.every((value) => value >= 0 && value <= 1)).toBe(true);
      const before = seen[index - 1]?.energy ?? energy;
      expect(Math.max(...energy.map((value, node) => Math.abs(value - (before[node] ?? 0))))).toBeLessThan(0.25);
    }
  });

  it('names the colour behind the light on a node', () => {
    const { activity, at } = bench();
    at(0, result({ client: 'codex' }));
    expect(activity.frame(150).tint[A]).toBe(5);
    at(20_000, result({ ok: false, code: 'NOT_FOUND' }));
    expect(activity.frame(20_100).tint[A]).toBe(REFUSAL_COLOUR);
  });

  it('reuses the frame it hands out', () => {
    const { activity, at } = bench();
    at(0, request(), result());
    const first = activity.frame(900);
    const held = { energy: first.energy, agent: first.agents.items[0], pulse: first.pulses.items[0] };
    const second = activity.frame(916);
    expect(second.energy).toBe(held.energy);
    expect(second.agents.items[0]).toBe(held.agent);
    expect(second.pulses.items[0]).toBe(held.pulse);
  });
});

describe('the clients', () => {
  it('fade in when they join and wait beside the graph', () => {
    const { activity } = bench();
    activity.setClients([AGENT]);
    expect(agentsIn(activity.frame(0))[0]).toMatchObject({ name: AGENT, from: null, to: null, presence: 0 });
    expect(agentsIn(activity.frame(5000))[0]?.presence).toBe(1);
  });

  it('fade out when they leave, a little in each frame', () => {
    const { activity, at } = bench();
    activity.setClients([AGENT, 'codex']);
    at(5000);
    activity.setClients(['codex']);
    const fading = watch(activity, 5000, 9000).map(({ agents }) => agents.find(({ name }) => name === AGENT)?.presence ?? 0);
    expect(fading[0]).toBe(1);
    expect(Math.max(...fading.slice(1).map((value, index) => (fading[index] ?? 0) - value))).toBeLessThan(0.1);
    expect(fading.at(-1)).toBe(0);
    expect(agentsIn(activity.frame(9000)).map(({ name }) => name)).toEqual(['codex']);
  });

  it('come back from where the fade had got to', () => {
    const { activity, at } = bench();
    activity.setClients([AGENT]);
    at(5000);
    activity.setClients([]);
    at(5600);
    const before = agentsIn(activity.frame(5600))[0]?.presence ?? 0;
    activity.setClients([AGENT]);
    const after = agentsIn(activity.frame(5600))[0]?.presence ?? 0;
    expect(after).toBeCloseTo(before, 6);
    expect(before).toBeGreaterThan(0);
    expect(agentsIn(activity.frame(9000))[0]?.presence).toBe(1);
  });

  it('do not come back for a result that lands after they left', () => {
    const { activity, at } = bench();
    activity.setClients([AGENT]);
    at(5000);
    activity.setClients([]);
    activity.frame(9000);
    at(9000, result());
    expect(activity.frame(9100).agents.count).toBe(0);
    expect(energyAt(activity, 9150, A)).toBeGreaterThan(0.2);
  });

  it('keep their spark when the same names are given again', () => {
    const { activity, at } = bench();
    at(0, request());
    at(3000);
    activity.setClients([AGENT]);
    expect(agentsIn(activity.frame(3000))[0]).toMatchObject({ to: A, progress: 1, presence: 1 });
  });
});

describe('for a person who asked for less motion', () => {
  it('changes states in place: no travel, no pulse, no growing ring', () => {
    const { activity, at } = bench(true);
    at(0, request(), result({ method: 'notes.append' }), result());
    const seen = watch(activity, 0, 4000);
    expect(seen.every(({ agents }) => agents[0]?.progress === 1 && agents[0]?.to === A)).toBe(true);
    expect(seen.flatMap(({ pulses }) => pulses)).toEqual([]);
    expect(new Set(seen.flatMap(({ flares }) => flares.map(({ progress }) => progress))).size).toBe(1);
    expect(peak(seen, A)).toBeGreaterThan(0.5);
    expect(peak(seen, B)).toBeGreaterThan(0.1);
  });

  it('can be asked for at any moment', () => {
    const { activity, at } = bench();
    at(0, request());
    activity.setStill(true);
    expect(agentsIn(activity.frame(16))[0]).toMatchObject({ to: A, progress: 1 });
  });
});
