import type { LiveEvent, RequestEvent, ResultEvent } from '../core/events';
import { LIMITS } from '../shared/protocol';
import { clampUnit, easeOut, smooth, smoother, swell } from './ease';
import { indexOfPath } from './graph';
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

type Leg = { readonly from: number | null; readonly to: number; readonly start: number; readonly end: number };

type Agent = {
  readonly name: string;
  readonly colour: number;
  legs: readonly Leg[];
  present: boolean;
  turnedAt: number;
  presenceBefore: number;
  activeAt: number;
  heatBefore: number;
};

type EffectKind = 'arrival' | 'read' | 'change' | 'refusal';
type Effect = { readonly kind: EffectKind; readonly node: number; readonly at: number; readonly colour: number };
type Glow = { readonly peak: number; readonly attack: number; readonly life: number };

const TRAVEL_MS = 950;
const WAITING_MAX = 3;
const JOIN_MS = 900;
const LEAVE_MS = 1400;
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

const shareOfRipple = (links: number): number => 1 / Math.sqrt(1 + links / 40);

export const createActivity = ({ graph, colourOf, clock, still: startStill = false }: ActivityOptions): Activity => {
  const energy = new Float32Array(graph.nodes.length);
  const tint = new Int16Array(graph.nodes.length);
  const agents: OpenPool<AgentFrame> = { count: 0, items: [] };
  const pulses: OpenPool<PulseFrame> = { count: 0, items: [] };
  const flares: OpenPool<FlareFrame> = { count: 0, items: [] };
  const output: Mutable<BrainFrame> = { energy, tint, agents, pulses, flares, resting: true };
  const present = new Map<string, Agent>();
  let effects: Effect[] = [];
  let still = startStill;

  const nextAgent = (): Mutable<AgentFrame> => {
    const slot = agents.count;
    agents.count += 1;
    const kept = agents.items[slot];
    if (kept !== undefined) return kept;
    const made: Mutable<AgentFrame> = { name: '', colour: 0, from: null, to: null, progress: 1, presence: 0, heat: 0 };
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

  const add = (effect: Effect): void => {
    if (effects.some(({ kind, node, at, colour }) => kind === effect.kind && node === effect.node && at === effect.at && colour === effect.colour)) return;
    if (effects.length >= EFFECTS_MAX) effects.shift();
    effects.push(effect);
  };

  const send = (agent: Agent, node: number, now: number): number => {
    const current = legAt(agent.legs, now);
    const waiting = agent.legs.filter((leg) => leg.start > now && leg !== current);
    const kept = current === null ? [] : [current, ...(waiting.length >= WAITING_MAX ? [] : waiting)];
    const last = kept.at(-1);
    if (last?.to === node) {
      agent.legs = kept;
      return Math.max(now, last.end);
    }
    const start = Math.max(now, last?.end ?? now);
    const ahead = kept.filter((leg) => leg.end > now).length;
    const end = start + (still ? 0 : TRAVEL_MS / (1 + ahead));
    agent.legs = [...kept, { from: last?.to ?? null, to: node, start, end }];
    return end;
  };

  const arrivalAt = (agent: Agent | undefined, node: number, now: number): number => {
    const legs = agent?.legs.filter((leg) => leg.to === node) ?? [];
    return still ? now : Math.max(now, legs.at(-1)?.end ?? now);
  };

  const pushRequest = (event: RequestEvent, node: number | null, now: number): void => {
    if (event.origin === 'person') {
      if (node !== null) add({ kind: 'arrival', node, at: now, colour: PERSON_COLOUR });
      return;
    }
    const agent = join(event.client, now);
    warm(agent, now);
    if (node === null) return;
    const arrival = send(agent, node, now);
    add({ kind: 'arrival', node, at: Math.max(now, arrival - ARRIVAL_LEAD_MS), colour: agent.colour });
  };

  const pushResult = (event: ResultEvent, node: number | null, now: number): void => {
    const agent = event.origin === 'agent' ? present.get(event.client) : undefined;
    if (agent !== undefined) warm(agent, now);
    if (node === null) return;
    const at = arrivalAt(agent, node, now);
    if (!event.ok) {
      add({ kind: 'refusal', node, at, colour: REFUSAL_COLOUR });
      return;
    }
    const kind = METHOD_EFFECTS[event.method];
    if (kind === 'none') return;
    add({ kind, node, at, colour: event.origin === 'person' ? PERSON_COLOUR : agent?.colour ?? colourOf(event.client) });
  };

  const push = (event: LiveEvent): void => {
    const now = clock();
    const node = indexOfPath(graph, event.path);
    if (event.kind === 'request') pushRequest(event, node, now);
    else pushResult(event, node, now);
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

  const ripple = (effect: Effect, age: number): void => {
    const { start, node: neighbour, link } = graph.adjacency;
    const from = start[effect.node] ?? 0;
    const to = start[effect.node + 1] ?? 0;
    const share = shareOfRipple(to - from);
    const travelled = clampUnit((age - RIPPLE_WAIT_MS) / RIPPLE_MS);
    const travelling = !still && travelled > 0 && travelled < 1;
    const landing = still ? 0 : RIPPLE_WAIT_MS + RIPPLE_MS * RIPPLE_LANDING;
    const glow = swell(age - landing, NEIGHBOUR_GLOW.attack, NEIGHBOUR_GLOW.life) * NEIGHBOUR_GLOW.peak * share;
    for (let slot = from; slot < to; slot += 1) {
      const next = neighbour[slot] ?? 0;
      light(next, glow, effect.colour);
      if (!travelling || pulses.count >= PULSES_MAX) continue;
      const pulse = nextPulse();
      pulse.link = link[slot] ?? 0;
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
    const shown = nextAgent();
    shown.name = agent.name;
    shown.colour = agent.colour;
    shown.from = leg?.from ?? null;
    shown.to = leg?.to ?? null;
    shown.progress = still || leg === null || leg.end <= leg.start ? 1 : smoother((now - leg.start) / (leg.end - leg.start));
    shown.presence = presence;
    shown.heat = heatOf(agent, now);
    if (shown.progress < 1 || shown.heat > 0 || (agent.legs.at(-1)?.end ?? 0) > now) output.resting = false;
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
    frame,
  };
};
