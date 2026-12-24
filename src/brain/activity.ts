import type { LiveEvent, RequestEvent, ResultEvent } from '../core/events';
import { LIMITS } from '../shared/protocol';
import type { StageChange } from './change';
import { clampUnit, easeOut, smooth, smoother, swell } from './ease';
import { indexOfPath, neighboursOf } from './graph';
import type { BrainGraph } from './graph';

export const PERSON_COLOUR = -1;
export const REFUSAL_COLOUR = -2;

export type MethodEffect = 'read' | 'change' | 'none';

export const METHOD_EFFECTS: Readonly<Record<ResultEvent['method'], MethodEffect>> = {
  'vault.info': 'read',
  'notes.list': 'read',
  'notes.search': 'read',
  'notes.read': 'read',
  'notes.open': 'read',
  'notes.create': 'change',
  'notes.append': 'change',
  'notes.insertAfterHeading': 'change',
  'notes.replace': 'change',
  'notes.setProperty': 'change',
  'changes.list': 'read',
  'changes.undo': 'change',
  'lessons.recall': 'read',
  'lessons.remember': 'change',
  'lessons.mark': 'change',
  'lessons.review': 'read',
  hello: 'none',
  unknown: 'none',
};

export type AgentFrame = {
  readonly name: string;
  readonly colour: number;
  readonly from: number | null;
  readonly to: number | null;
  readonly progress: number;
  readonly presence: number;
  readonly heat: number;
  readonly light: number;
  readonly berth: number;
};

export type PulseFrame = {
  readonly link: number;
  readonly from: number;
  readonly to: number;
  readonly progress: number;
  readonly strength: number;
  readonly colour: number;
};

export type FlareFrame = {
  readonly kind: 'change' | 'refusal';
  readonly node: number;
  readonly progress: number;
  readonly strength: number;
  readonly colour: number;
};

export type Pool<Item> = { readonly count: number; readonly items: readonly Item[] };

export type BrainFrame = {
  readonly energy: Float32Array;
  readonly tint: Int16Array;
  readonly agents: Pool<AgentFrame>;
  readonly pulses: Pool<PulseFrame>;
  readonly flares: Pool<FlareFrame>;
  readonly resting: boolean;
};

export type Activity = {
  readonly push: (event: LiveEvent) => void;
  readonly setClients: (names: readonly string[]) => void;
  readonly setStill: (still: boolean) => void;
  readonly rebase: (change: StageChange) => void;
  readonly frame: (now: number) => BrainFrame;
};

export type ActivityOptions = {
  readonly graph: BrainGraph;
  readonly colourOf: (name: string) => number;
  readonly clock: () => number;
  readonly still?: boolean;
};

type Mutable<Type> = { -readonly [Key in keyof Type]: Type[Key] };
type OpenPool<Item> = { count: number; items: Mutable<Item>[] };

type Leg = { readonly id: number; readonly from: number | null; readonly to: number; readonly start: number; readonly end: number };
type Loss = { readonly from: number | null; readonly to: number | null; readonly progress: number; readonly light: number; readonly at: number };

type Agent = {
  readonly name: string;
  readonly colour: number;
  legs: readonly Leg[];
  loss: Loss | null;
  berth: number;
  present: boolean;
  turnedAt: number;
  presenceBefore: number;
  activeAt: number;
  heatBefore: number;
};

type EffectKind = 'arrival' | 'read' | 'change' | 'refusal';
type Reach = { readonly nodes: readonly number[]; readonly links: readonly number[]; readonly share: number };
type Effect = { readonly kind: EffectKind; readonly node: number; readonly at: number; readonly colour: number; readonly leg: number | null; reach: Reach | null };
type Arrival = { readonly at: number; readonly leg: number | null };
type Unplaced = { readonly event: LiveEvent; readonly at: number };
type Glow = { readonly peak: number; readonly attack: number; readonly life: number };

const TRAVEL_MS = 950;
const WAITING_MAX = 3;
const JOIN_MS = 900;
const LEAVE_MS = 1400;
const LOSS_MS = 1400;
const UNPLACED_MS = 3000;
const UNPLACED_MAX = 32;
const WARM_MS = 250;
const ARRIVAL_LEAD_MS = 150;
const RIPPLE_WAIT_MS = 130;
const RIPPLE_MS = 1150;
const RIPPLE_LANDING = 0.8;
const RIPPLE_STRENGTH = 0.7;
const RING_MS = 1500;
const SHIVER_MS = 620;
const STILL_RING = 0.55;
const EFFECTS_MAX = 96;
const PULSES_MAX = 2048;

const GLOWS: Readonly<Record<EffectKind, Glow>> = {
  arrival: { peak: 0.6, attack: 230, life: 1700 },
  read: { peak: 0.85, attack: 150, life: 2500 },
  change: { peak: 1, attack: 150, life: 3200 },
  refusal: { peak: 0.6, attack: 60, life: 700 },
};

const NEIGHBOUR_GLOW: Glow = { peak: 0.42, attack: 190, life: 1500 };
const EFFECT_LIFE_MS = Math.max(GLOWS.change.life, RIPPLE_WAIT_MS + RIPPLE_MS + NEIGHBOUR_GLOW.life);

const presenceOf = (agent: Agent, now: number): number => {
  const target = agent.present ? 1 : 0;
  const passed = smooth((now - agent.turnedAt) / (agent.present ? JOIN_MS : LEAVE_MS));
  return clampUnit(agent.presenceBefore + (target - agent.presenceBefore) * passed);
};

const heatOf = (agent: Agent, now: number): number => {
  const age = now - agent.activeAt;
  if (age >= LIMITS.liveActiveMs) return 0;
  const warmed = agent.heatBefore + (1 - agent.heatBefore) * smooth(age / WARM_MS);
  return clampUnit(warmed * (1 - smooth((age - WARM_MS) / (LIMITS.liveActiveMs - WARM_MS))));
};

const legAt = (legs: readonly Leg[], now: number): Leg | null => {
  let current: Leg | null = null;
  for (const leg of legs) {
    if (current === null || leg.start <= now) current = leg;
  }
  return current;
};

const lossEnd = ({ loss }: Agent): number => (loss === null ? Number.NEGATIVE_INFINITY : loss.at + LOSS_MS);

const lightOfSpark = (agent: Agent, now: number): number => {
  const { loss } = agent;
  if (loss === null) return 1;
  if (now < lossEnd(agent)) return loss.light * (1 - smooth((now - loss.at) / LOSS_MS));
  return smooth((now - lossEnd(agent)) / JOIN_MS);
};

const shareOfRipple = (links: number): number => 1 / Math.sqrt(1 + links / 40);

export const createActivity = ({ graph: opening, colourOf, clock, still: startStill = false }: ActivityOptions): Activity => {
  let graph = opening;
  let energy = new Float32Array(graph.nodes.length);
  let tint = new Int16Array(graph.nodes.length);
  const agents: OpenPool<AgentFrame> = { count: 0, items: [] };
  const pulses: OpenPool<PulseFrame> = { count: 0, items: [] };
  const flares: OpenPool<FlareFrame> = { count: 0, items: [] };
  const output: Mutable<BrainFrame> = { energy, tint, agents, pulses, flares, resting: true };
  const present = new Map<string, Agent>();
  let effects: Effect[] = [];
  let unplaced: readonly Unplaced[] = [];
  let legsMade = 0;
  let still = startStill;

  const nextAgent = (): Mutable<AgentFrame> => {
    const slot = agents.count;
    agents.count += 1;
    const kept = agents.items[slot];
    if (kept !== undefined) return kept;
    const made: Mutable<AgentFrame> = { name: '', colour: 0, from: null, to: null, progress: 1, presence: 0, heat: 0, light: 1, berth: 0 };
    agents.items.push(made);
    return made;
  };

  const nextPulse = (): Mutable<PulseFrame> => {
    const slot = pulses.count;
    pulses.count += 1;
    const kept = pulses.items[slot];
    if (kept !== undefined) return kept;
    const made: Mutable<PulseFrame> = { link: 0, from: 0, to: 0, progress: 0, strength: 0, colour: 0 };
    pulses.items.push(made);
    return made;
  };

  const nextFlare = (): Mutable<FlareFrame> => {
    const slot = flares.count;
    flares.count += 1;
    const kept = flares.items[slot];
    if (kept !== undefined) return kept;
    const made: Mutable<FlareFrame> = { kind: 'change', node: 0, progress: 0, strength: 0, colour: 0 };
    flares.items.push(made);
    return made;
  };

  const turn = (agent: Agent, here: boolean, now: number): void => {
    if (agent.present === here) return;
    agent.presenceBefore = presenceOf(agent, now);
    agent.present = here;
    agent.turnedAt = now;
  };

  const join = (name: string, now: number): Agent => {
    const known = present.get(name);
    if (known !== undefined) {
      turn(known, true, now);
      return known;
    }
    const agent: Agent = {
      name,
      colour: colourOf(name),
      legs: [],
      loss: null,
      berth: 0,
      present: true,
      turnedAt: now,
      presenceBefore: 0,
      activeAt: Number.NEGATIVE_INFINITY,
      heatBefore: 0,
    };
    present.set(name, agent);
    return agent;
  };

  const warm = (agent: Agent, now: number): void => {
    agent.heatBefore = heatOf(agent, now);
    agent.activeAt = now;
  };

  const makeLeg = (from: number | null, to: number, start: number, end: number): Leg => {
    legsMade += 1;
    return { id: legsMade, from, to, start, end };
  };

  const add = (kind: EffectKind, node: number, { at, leg }: Arrival, colour: number): void => {
    if (effects.some((effect) => kind === effect.kind && node === effect.node && at === effect.at && colour === effect.colour)) return;
    if (effects.length >= EFFECTS_MAX) effects.shift();
    effects.push({ kind, node, at, colour, leg, reach: null });
  };

  const send = (agent: Agent, node: number, now: number): Arrival => {
    const current = legAt(agent.legs, now);
    const waiting = agent.legs.filter((leg) => leg.start > now && leg !== current);
    const kept = current === null ? [] : [current, ...(waiting.length >= WAITING_MAX ? [] : waiting)];
    const last = kept.at(-1);
    if (last?.to === node) {
      agent.legs = kept;
      return { at: Math.max(now, last.end), leg: last.id };
    }
    const start = Math.max(now, last?.end ?? now, lossEnd(agent));
    const ahead = kept.filter((leg) => leg.end > now).length;
    const leg = makeLeg(last?.to ?? null, node, start, start + (still ? 0 : TRAVEL_MS / (1 + ahead)));
    agent.legs = [...kept, leg];
    return { at: leg.end, leg: leg.id };
  };

  const arrivalAt = (agent: Agent | undefined, node: number, now: number): Arrival => {
    const leg = agent?.legs.filter(({ to }) => to === node).at(-1);
    if (leg === undefined || leg.end <= now) return { at: now, leg: null };
    return { at: leg.end, leg: leg.id };
  };

  const agentOf = (event: LiveEvent): Agent | undefined => (event.origin === 'agent' ? present.get(event.client) : undefined);

  const colourFor = (event: LiveEvent): number => (event.origin === 'person' ? PERSON_COLOUR : agentOf(event)?.colour ?? colourOf(event.client));

  const showRequest = (event: RequestEvent, node: number, now: number): void => {
    const agent = agentOf(event);
    const arrival = agent === undefined ? { at: now, leg: null } : send(agent, node, now);
    const lead = agent === undefined ? 0 : ARRIVAL_LEAD_MS;
    add('arrival', node, { at: Math.max(now, arrival.at - lead), leg: arrival.leg }, colourFor(event));
  };

  const showResult = (event: ResultEvent, node: number, now: number): void => {
    const arrival = arrivalAt(agentOf(event), node, now);
    if (!event.ok) {
      add('refusal', node, arrival, REFUSAL_COLOUR);
      return;
    }
    const kind = METHOD_EFFECTS[event.method];
    if (kind !== 'none') add(kind, node, arrival, colourFor(event));
  };

  const showEvent = (event: LiveEvent, node: number, now: number): void => {
    if (event.kind === 'request') showRequest(event, node, now);
    else showResult(event, node, now);
  };

  const greet = (event: LiveEvent, now: number): void => {
    if (event.method === 'hello') return;
    if (event.origin === 'agent' && event.kind === 'request') join(event.client, now);
    const agent = agentOf(event);
    if (agent !== undefined) warm(agent, now);
  };

  const isOvertaken = (waiting: LiveEvent, event: LiveEvent): boolean =>
    event.kind === 'request' && waiting.kind === 'request' && waiting.origin === event.origin && waiting.client === event.client;

  const push = (event: LiveEvent): void => {
    const now = clock();
    greet(event, now);
    if (event.path === null) return;
    unplaced = unplaced.filter((waiting) => !isOvertaken(waiting.event, event));
    const node = indexOfPath(graph, event.path);
    if (node === null) unplaced = [...unplaced, { event, at: now }].slice(-UNPLACED_MAX);
    else showEvent(event, node, now);
  };

  const showUnplaced = (now: number): void => {
    const waiting = unplaced.filter(({ at }) => now - at < UNPLACED_MS);
    unplaced = waiting.filter(({ event }) => indexOfPath(graph, event.path) === null);
    for (const { event } of waiting) {
      const node = indexOfPath(graph, event.path);
      if (node !== null) showEvent(event, node, now);
    }
  };

  const moveReach = ({ nodes, links, share }: Reach, change: StageChange, linkMoved: ReadonlyMap<number, number>): Reach => {
    const kept = nodes.flatMap((node, slot) => {
      const to = change.moved[node] ?? -1;
      return to < 0 ? [] : [{ node: to, link: linkMoved.get(links[slot] ?? -1) ?? -1 }];
    });
    return { nodes: kept.map(({ node }) => node), links: kept.map(({ link }) => link), share };
  };

  const moveEffects = (change: StageChange): void => {
    const linkMoved = new Map([...change.linkCarry.entries()].map(([index, from]) => [from, index]));
    effects = effects.flatMap((effect) => {
      const node = change.moved[effect.node] ?? -1;
      return node < 0 ? [] : [{ ...effect, node, reach: effect.reach === null ? null : moveReach(effect.reach, change, linkMoved) }];
    });
  };

  const dropWaitingLight = (leg: Leg, now: number): void => {
    effects = effects.filter((effect) => effect.leg !== leg.id || effect.at <= now);
  };

  const progressOf = (leg: Leg, now: number): number =>
    still || leg.end <= leg.start ? 1 : smoother((now - leg.start) / (leg.end - leg.start));

  const lose = (agent: Agent, current: Leg, onward: Leg | undefined, now: number): void => {
    if (agent.loss !== null) agent.berth += 1;
    agent.loss = { from: current.from, to: current.to, progress: progressOf(current, now), light: lightOfSpark(agent, now), at: now };
    dropWaitingLight(current, now);
    if (onward === undefined) {
      agent.legs = [];
      return;
    }
    const start = lossEnd(agent);
    const leg = { ...onward, from: null, start, end: start + (still ? 0 : TRAVEL_MS) };
    agent.legs = [leg];
    effects = effects.map((effect) => (effect.leg === leg.id ? { ...effect, at: effect.at + leg.end - onward.end } : effect));
  };

  const moveAgent = (agent: Agent, { moved, living }: StageChange, now: number): void => {
    const nodeAfter = (node: number | null): number | null => {
      const to = node === null ? -1 : moved[node] ?? -1;
      return to < 0 ? null : to;
    };
    if (agent.loss !== null) agent.loss = { ...agent.loss, from: nodeAfter(agent.loss.from), to: nodeAfter(agent.loss.to) };
    const legs = agent.legs.flatMap((leg): readonly Leg[] => {
      const to = nodeAfter(leg.to);
      return to === null ? [] : [{ ...leg, from: nodeAfter(leg.from), to }];
    });
    const current = still ? legs.at(-1) ?? null : legAt(legs, now);
    if (current === null) {
      agent.legs = [];
      return;
    }
    const waiting = legs.filter((leg) => leg !== current && leg.start > now);
    for (const leg of waiting) {
      if (leg.to >= living) dropWaitingLight(leg, now);
    }
    const onward = waiting.filter((leg) => leg.to < living);
    if (current.to >= living && now >= lossEnd(agent)) {
      lose(agent, current, onward.at(-1), now);
      return;
    }
    if (current.to >= living) dropWaitingLight(current, now);
    const kept: Leg[] = current.to >= living ? [] : [current];
    for (const leg of onward) {
      const from = kept.at(-1)?.to ?? null;
      if (from !== leg.to) kept.push({ ...leg, from });
    }
    agent.legs = kept;
  };

  const rebase = (change: StageChange): void => {
    const now = clock();
    const tints = tint;
    graph = change.graph;
    energy = new Float32Array(change.carry.length);
    tint = Int16Array.from(change.carry, (from) => (from < 0 ? 0 : tints[from] ?? 0));
    output.energy = energy;
    output.tint = tint;
    moveEffects(change);
    for (const agent of present.values()) moveAgent(agent, change, now);
    showUnplaced(now);
  };

  const setClients = (names: readonly string[]): void => {
    const now = clock();
    for (const name of names) join(name, now);
    for (const agent of present.values()) turn(agent, names.includes(agent.name), now);
  };

  const light = (node: number, amount: number, colour: number): void => {
    if (amount <= (energy[node] ?? 0)) return;
    energy[node] = amount;
    tint[node] = colour;
  };

  const reachOf = (node: number): Reach => {
    const near = neighboursOf(graph, node);
    return { nodes: near.map((neighbour) => neighbour.node), links: near.map(({ link }) => link), share: shareOfRipple(near.length) };
  };

  const ripple = (effect: Effect, age: number): void => {
    const reach = effect.reach ?? reachOf(effect.node);
    effect.reach = reach;
    const { nodes, links, share } = reach;
    const travelled = clampUnit((age - RIPPLE_WAIT_MS) / RIPPLE_MS);
    const travelling = !still && travelled > 0 && travelled < 1;
    const landing = still ? 0 : RIPPLE_WAIT_MS + RIPPLE_MS * RIPPLE_LANDING;
    const glow = swell(age - landing, NEIGHBOUR_GLOW.attack, NEIGHBOUR_GLOW.life) * NEIGHBOUR_GLOW.peak * share;
    for (let slot = 0; slot < nodes.length; slot += 1) {
      const next = nodes[slot] ?? 0;
      const link = links[slot] ?? -1;
      light(next, glow, effect.colour);
      if (!travelling || link < 0 || pulses.count >= PULSES_MAX) continue;
      const pulse = nextPulse();
      pulse.link = link;
      pulse.from = effect.node;
      pulse.to = next;
      pulse.progress = smooth(travelled);
      pulse.strength = RIPPLE_STRENGTH * share * smooth(travelled * 6) * (1 - 0.65 * smooth(travelled));
      pulse.colour = effect.colour;
    }
  };

  const flare = (effect: Effect, kind: FlareFrame['kind'], age: number, life: number): void => {
    if (age < 0 || age >= life) return;
    const passed = age / life;
    const shown = nextFlare();
    shown.kind = kind;
    shown.node = effect.node;
    shown.progress = still ? STILL_RING : kind === 'change' ? easeOut(passed) : passed;
    shown.strength = still ? swell(age, life * 0.15, life) : 1 - smooth(passed);
    shown.colour = effect.colour;
  };

  const show = (effect: Effect, now: number): void => {
    const age = now - effect.at;
    if (age < 0) return;
    const glow = GLOWS[effect.kind];
    light(effect.node, swell(age, glow.attack, glow.life) * glow.peak, effect.colour);
    if (effect.kind === 'read' || effect.kind === 'change') ripple(effect, age);
    if (effect.kind === 'change') flare(effect, 'change', age, RING_MS);
    if (effect.kind === 'refusal') flare(effect, 'refusal', age, SHIVER_MS);
  };

  const showAgent = (agent: Agent, now: number): void => {
    const presence = presenceOf(agent, now);
    if (!agent.present && presence <= 0) {
      present.delete(agent.name);
      return;
    }
    const leg = still ? agent.legs.at(-1) ?? null : legAt(agent.legs, now);
    const lost = now < lossEnd(agent) ? agent.loss : null;
    const shown = nextAgent();
    shown.name = agent.name;
    shown.colour = agent.colour;
    shown.from = lost === null ? leg?.from ?? null : lost.from;
    shown.to = lost === null ? leg?.to ?? null : lost.to;
    shown.progress = lost?.progress ?? (leg === null ? 1 : progressOf(leg, now));
    shown.light = lightOfSpark(agent, now);
    shown.berth = agent.berth + (agent.loss !== null && lost === null ? 1 : 0);
    shown.presence = presence;
    shown.heat = heatOf(agent, now);
    if (shown.progress < 1 || shown.light < 1 || shown.heat > 0 || (agent.legs.at(-1)?.end ?? 0) > now) output.resting = false;
    if (presence !== (agent.present ? 1 : 0)) output.resting = false;
  };

  const dropSpent = (now: number): void => {
    const oldest = effects[0];
    if (oldest === undefined || now - oldest.at < EFFECT_LIFE_MS) return;
    effects = effects.filter((effect) => now - effect.at < EFFECT_LIFE_MS);
  };

  const frame = (now: number): BrainFrame => {
    dropSpent(now);
    energy.fill(0);
    agents.count = 0;
    pulses.count = 0;
    flares.count = 0;
    output.resting = effects.length === 0;
    for (const effect of effects) show(effect, now);
    for (const agent of present.values()) showAgent(agent, now);
    return output;
  };

  return {
    push,
    setClients,
    setStill: (next) => {
      still = next;
    },
    rebase,
    frame,
  };
};
