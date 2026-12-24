import type { StageChange } from './change';
import type { BrainGraph } from './graph';

export type Layout = {
  readonly positions: Float64Array;
  readonly step: () => void;
  readonly rebase: (change: StageChange) => void;
  readonly settled: () => boolean;
  readonly pairs: () => number;
  readonly radius: () => number;
};

const SPACING = 10;
const TOTAL_STEPS = 420;
const COOLING_FROM = 190;
const WAKING_STEPS = 70;
const START_RADIUS = 0.6;
const BESIDE = SPACING * 0.35;

const TRAP = 0.02;
const USUAL_SCALE = 95;
const CHARGE = 0.62 * TRAP * SPACING * SPACING * SPACING;
const SOFTENING = SPACING * SPACING * 0.12;
const HEARING = 1 / (SPACING * SPACING * 20);
const FRICTION = 0.72;
const LESSON_MASS = 5;
const CANOPY_PULL = 0.08;
const LESSON_TRAP = 0.25;
const NOTE_FLATNESS = 1.15;

const OPENING_ANGLE = 1.15;
const LEAF_SIZE = 6;
const MAX_DEPTH = 18;
const PUSHED_PER_STEP = 1500;

const GOLDEN_COS = -0.7373688780783197;
const GOLDEN_SIN = 0.6754902942615238;

const HASH_SCALE = 1 / 4294967296;

const mix = (value: number): number => {
  let mixed = value;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return (mixed ^ (mixed >>> 16)) >>> 0;
};

const hashOf = (text: string, seed: number): number => {
  let hash = seed;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return mix(hash);
};

const unitFrom = (id: string, seed: number): number => hashOf(id, seed) * HASH_SCALE;

const smooth = (value: number): number => {
  const held = Math.min(1, Math.max(0, value));
  return held * held * (3 - 2 * held);
};

const placeByHash = (positions: Float64Array, index: number, id: string, reach: number): void => {
  const key = id.normalize('NFC');
  positions[index * 3] = (unitFrom(key, 0x811c9dc5) * 2 - 1) * reach;
  positions[index * 3 + 1] = (unitFrom(key, 0x1b873593) * 2 - 1) * reach;
  positions[index * 3 + 2] = (unitFrom(key, 0x5bd1e995) * 2 - 1) * reach;
};

const startingPositions = (graph: BrainGraph): Float64Array => {
  const positions = new Float64Array(graph.nodes.length * 3);
  for (const [index, { id }] of graph.nodes.entries()) placeByHash(positions, index, id, START_RADIUS);
  return positions;
};

const placeBeside = (graph: BrainGraph, positions: Float64Array, placed: Uint8Array, index: number): void => {
  const { start, node } = graph.adjacency;
  const middle = [0, 0, 0];
  let near = 0;
  for (let slot = start[index] ?? 0; slot < (start[index + 1] ?? 0); slot += 1) {
    const other = node[slot] ?? 0;
    if (placed[other] === 0) continue;
    near += 1;
    for (let axis = 0; axis < 3; axis += 1) middle[axis] = (middle[axis] ?? 0) + (positions[other * 3 + axis] ?? 0);
  }
  placeByHash(positions, index, graph.nodes[index]?.id ?? '', BESIDE);
  for (let axis = 0; axis < 3; axis += 1) positions[index * 3 + axis] = (positions[index * 3 + axis] ?? 0) + (middle[axis] ?? 0) / near;
};

const carriedPositions = ({ graph, carry }: StageChange, before: Float64Array): Float64Array => {
  const positions = startingPositions(graph);
  const placed = new Uint8Array(carry.length);
  const reached: number[] = [];
  for (const [index, from] of carry.entries()) {
    if (from < 0) continue;
    positions.set(before.subarray(from * 3, from * 3 + 3), index * 3);
    placed[index] = 1;
    reached.push(index);
  }
  const { start, node } = graph.adjacency;
  for (const from of reached) {
    for (let slot = start[from] ?? 0; slot < (start[from + 1] ?? 0); slot += 1) {
      const next = node[slot] ?? 0;
      if (placed[next] === 1) continue;
      placeBeside(graph, positions, placed, next);
      placed[next] = 1;
      reached.push(next);
    }
  }
  return positions;
};

type Lobe = { readonly x: number; readonly y: number; readonly z: number };

const lobesOf = (graph: BrainGraph, reach: number): ReadonlyMap<string, Lobe> => {
  const sizes = new Map<string, number>();
  for (const { kind, group } of graph.nodes) {
    if (kind === 'note') sizes.set(group, (sizes.get(group) ?? 0) + 1);
  }
  const notes = Math.max(1, [...sizes.values()].reduce((sum, size) => sum + size, 0));
  const lobes = new Map<string, Lobe>();
  let turnX = 0.8;
  let turnY = 0.6;
  let place = 0;
  for (const group of graph.groups) {
    const size = sizes.get(group);
    if (size === undefined) continue;
    const along = 1 - (2 * (place + 0.5)) / sizes.size;
    const around = Math.sqrt(Math.max(0, 1 - along * along));
    const away = reach * Math.sqrt(1 - size / notes);
    lobes.set(group, { x: turnX * around * away * 0.95, y: turnY * around * away * 0.5, z: along * away * 1.3 });
    const nextX = turnX * GOLDEN_COS - turnY * GOLDEN_SIN;
    turnY = turnX * GOLDEN_SIN + turnY * GOLDEN_COS;
    turnX = nextX;
    place += 1;
  }
  return lobes;
};

type Spring = { readonly strength: number; readonly length: number };

const springFor = (graph: BrainGraph, source: number, target: number): Spring => {
  const from = graph.nodes[source];
  const to = graph.nodes[target];
  const ends = Math.max(1, Math.min(graph.degree[source] ?? 1, graph.degree[target] ?? 1));
  if (from?.kind === 'lesson' || to?.kind === 'lesson') return { strength: 0.03 / ends, length: SPACING * 0.8 };
  if (from?.group === to?.group) return { strength: 0.07 / ends, length: SPACING * 0.75 };
  return { strength: 0.006 / ends, length: SPACING * 2 };
};

type Octree = {
  readonly build: () => void;
  readonly push: (body: number, force: Float64Array) => number;
};

const createOctree = (positions: Float64Array, mass: Float64Array): Octree => {
  const count = mass.length;
  const capacity = count * 3 + 64;
  const order = new Int32Array(count);
  const scratch = new Int32Array(count);
  const octant = new Uint8Array(count);
  const tallies = new Int32Array((MAX_DEPTH + 2) * 9);
  const centre = new Float64Array(capacity * 3);
  const weight = new Float64Array(capacity);
  const width = new Float64Array(capacity);
  const first = new Int32Array(capacity);
  const last = new Int32Array(capacity);
  const skip = new Int32Array(capacity);
  const isLeaf = new Uint8Array(capacity);
  let cells = 0;

  const weigh = (cell: number, from: number, to: number): void => {
    let total = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let slot = from; slot < to; slot += 1) {
      const body = order[slot] ?? 0;
      const share = mass[body] ?? 0;
      total += share;
      x += share * (positions[body * 3] ?? 0);
      y += share * (positions[body * 3 + 1] ?? 0);
      z += share * (positions[body * 3 + 2] ?? 0);
    }
    weight[cell] = total;
    centre[cell * 3] = x / total;
    centre[cell * 3 + 1] = y / total;
    centre[cell * 3 + 2] = z / total;
  };

  const sortIntoOctants = (from: number, to: number, x: number, y: number, z: number, base: number): void => {
    tallies.fill(0, base, base + 9);
    for (let slot = from; slot < to; slot += 1) {
      const body = order[slot] ?? 0;
      const side =
        ((positions[body * 3] ?? 0) >= x ? 1 : 0) +
        ((positions[body * 3 + 1] ?? 0) >= y ? 2 : 0) +
        ((positions[body * 3 + 2] ?? 0) >= z ? 4 : 0);
      octant[body] = side;
      tallies[base + side + 1] = (tallies[base + side + 1] ?? 0) + 1;
    }
    for (let side = 1; side < 9; side += 1) tallies[base + side] = (tallies[base + side] ?? 0) + (tallies[base + side - 1] ?? 0);
    for (let slot = from; slot < to; slot += 1) {
      const body = order[slot] ?? 0;
      const side = octant[body] ?? 0;
      const offset = tallies[base + side] ?? 0;
      scratch[from + offset] = body;
      tallies[base + side] = offset + 1;
    }
    for (let slot = from; slot < to; slot += 1) order[slot] = scratch[slot] ?? 0;
  };

  const divide = (from: number, to: number, x: number, y: number, z: number, half: number, depth: number): void => {
    const cell = cells;
    cells += 1;
    first[cell] = from;
    last[cell] = to;
    width[cell] = half * 2;
    weigh(cell, from, to);
    const whole = to - from <= LEAF_SIZE || depth >= MAX_DEPTH || cells + 8 * (MAX_DEPTH - depth) >= capacity;
    isLeaf[cell] = whole ? 1 : 0;
    if (!whole) {
      const base = depth * 9;
      sortIntoOctants(from, to, x, y, z, base);
      const quarter = half / 2;
      let start = from;
      for (let side = 0; side < 8; side += 1) {
        const end = from + (tallies[base + side] ?? 0);
        if (end > start) {
          divide(
            start,
            end,
            x + ((side & 1) === 0 ? -quarter : quarter),
            y + ((side & 2) === 0 ? -quarter : quarter),
            z + ((side & 4) === 0 ? -quarter : quarter),
            quarter,
            depth + 1,
          );
        }
        start = end;
      }
    }
    skip[cell] = cells;
  };

  const build = (): void => {
    cells = 0;
    let reach = 0;
    for (let slot = 0; slot < positions.length; slot += 1) reach = Math.max(reach, Math.abs(positions[slot] ?? 0));
    for (let body = 0; body < count; body += 1) order[body] = body;
    if (count > 0) divide(0, count, 0, 0, 0, reach + 1e-6, 0);
  };

  const push = (body: number, force: Float64Array): number => {
    const x = positions[body * 3] ?? 0;
    const y = positions[body * 3 + 1] ?? 0;
    const z = positions[body * 3 + 2] ?? 0;
    let pushX = 0;
    let pushY = 0;
    let pushZ = 0;
    let pairs = 0;
    let cell = 0;
    while (cell < cells) {
      const awayX = x - (centre[cell * 3] ?? 0);
      const awayY = y - (centre[cell * 3 + 1] ?? 0);
      const awayZ = z - (centre[cell * 3 + 2] ?? 0);
      const apart = awayX * awayX + awayY * awayY + awayZ * awayZ;
      const size = width[cell] ?? 0;
      const leaf = isLeaf[cell] === 1;
      const from = first[cell] ?? 0;
      const to = last[cell] ?? 0;
      if (leaf && to - from <= LEAF_SIZE) {
        for (let slot = from; slot < to; slot += 1) {
          const other = order[slot] ?? 0;
          if (other === body) continue;
          const nearX = x - (positions[other * 3] ?? 0);
          const nearY = y - (positions[other * 3 + 1] ?? 0);
          const nearZ = z - (positions[other * 3 + 2] ?? 0);
          const square = nearX * nearX + nearY * nearY + nearZ * nearZ + SOFTENING;
          const share = (mass[other] ?? 0) / (square * Math.sqrt(square) * (1 + square * HEARING));
          const nudge = nearX === 0 && nearY === 0 && nearZ === 0 ? (body < other ? -1 : 1) : 0;
          pushX += (nearX + nudge) * share;
          pushY += nearY * share;
          pushZ += nearZ * share;
          pairs += 1;
        }
        cell = skip[cell] ?? cells;
      } else if (leaf || size * size < OPENING_ANGLE * OPENING_ANGLE * apart) {
        const square = apart + SOFTENING;
        const share = (weight[cell] ?? 0) / (square * Math.sqrt(square) * (1 + square * HEARING));
        pushX += awayX * share;
        pushY += awayY * share;
        pushZ += awayZ * share;
        pairs += 1;
        cell = skip[cell] ?? cells;
      } else {
        cell += 1;
      }
    }
    force[body * 3] = pushX;
    force[body * 3 + 1] = pushY;
    force[body * 3 + 2] = pushZ;
    return pairs;
  };

  return { build, push };
};

type Phase = 'opening' | 'arriving' | 'settled';
type Hold = 'free' | 'rising' | 'held';

type Field = {
  readonly graph: BrainGraph;
  readonly living: number;
  readonly count: number;
  readonly positions: Float64Array;
  readonly velocity: Float64Array;
  readonly crowding: Float64Array;
  readonly mass: Float64Array;
  readonly anchor: Float64Array;
  readonly isLesson: Uint8Array;
  readonly storey: Float64Array;
  readonly holds: readonly Hold[];
  readonly free: readonly number[];
  readonly springs: readonly (Spring & { readonly source: number; readonly target: number })[];
  readonly tree: Octree;
};

type Frame = { readonly scale: number; readonly lobes: ReadonlyMap<string, Lobe> };

const frameFor = (graph: BrainGraph): Frame => {
  const count = Math.max(1, graph.nodes.length);
  const scale = SPACING * Math.sqrt(Math.sqrt(count)) * Math.sqrt(Math.sqrt(Math.sqrt(count)));
  return { scale, lobes: lobesOf(graph, scale * 0.41) };
};

const storeyHeightOf = ({ scale }: Frame): number => scale * 0.17;

const carriedTriples = (values: Float64Array, carry: Int32Array): Float64Array => {
  const kept = new Float64Array(carry.length * 3);
  for (const [index, from] of carry.entries()) {
    if (from >= 0) kept.set(values.subarray(from * 3, from * 3 + 3), index * 3);
  }
  return kept;
};

type FieldInput = {
  readonly graph: BrainGraph;
  readonly living: number;
  readonly frame: Frame;
  readonly positions: Float64Array;
  readonly velocity: Float64Array;
  readonly crowding: Float64Array;
  readonly holds: readonly Hold[];
};

const createField = ({ graph, living, frame, positions, velocity, crowding, holds }: FieldInput): Field => {
  const count = graph.nodes.length;
  const mass = new Float64Array(count);
  const anchor = new Float64Array(count * 3);
  const isLesson = new Uint8Array(count);
  const storey = new Float64Array(count);
  const storeyHeight = storeyHeightOf(frame);
  for (const [index, node] of graph.nodes.entries()) {
    const lesson = node.kind === 'lesson';
    const lobe = lesson ? undefined : frame.lobes.get(node.group);
    isLesson[index] = lesson ? 1 : 0;
    mass[index] = lesson ? LESSON_MASS : 1;
    storey[index] = storeyHeight * (node.level + 1 + (unitFrom(node.id, 0x27d4eb2f) - 0.5) * 0.2);
    anchor[index * 3] = lobe?.x ?? 0;
    anchor[index * 3 + 1] = lobe?.y ?? 0;
    anchor[index * 3 + 2] = lobe?.z ?? 0;
  }
  const springs = graph.links.flatMap(({ source, target }) =>
    source >= living || target >= living || (holds[source] !== 'free' && holds[target] !== 'free') ? [] : [{ source, target, ...springFor(graph, source, target) }]);
  const free = holds.flatMap((hold, index) => (hold === 'free' ? [index] : []));
  return { graph, living, count, positions, velocity, crowding, mass, anchor, isLesson, storey, holds, free, springs, tree: createOctree(positions, mass) };
};

export const createLayout = (opening: BrainGraph): Layout => {
  let frame = frameFor(opening);
  let phase: Phase = 'opening';
  let steps = 0;
  let pairs = 0;
  let extent = START_RADIUS;
  let ceiling: number | null = null;
  let late: Uint8Array = new Uint8Array(opening.nodes.length);
  let field = createField({
    graph: opening,
    living: opening.nodes.length,
    frame,
    positions: startingPositions(opening),
    velocity: new Float64Array(opening.nodes.length * 3),
    crowding: new Float64Array(opening.nodes.length * 3),
    holds: opening.nodes.map(() => 'free'),
  });

  const topOfNotes = (onlyHeld: boolean): number | null => {
    const { living, isLesson, positions, holds } = field;
    let top: number | null = null;
    for (let index = 0; index < living; index += 1) {
      if (isLesson[index] === 1 || (onlyHeld && holds[index] !== 'held')) continue;
      top = Math.max(top ?? 0, positions[index * 3 + 1] ?? 0);
    }
    return top;
  };

  const measure = (): void => {
    const { positions } = field;
    let furthest = 0;
    for (let slot = 0; slot < positions.length; slot += 3) {
      const x = positions[slot] ?? 0;
      const y = positions[slot + 1] ?? 0;
      const z = positions[slot + 2] ?? 0;
      furthest = Math.max(furthest, x * x + y * y + z * z);
    }
    extent = Math.sqrt(furthest);
  };

  const pullSprings = (heat: number): void => {
    const { graph, springs, positions, velocity, isLesson } = field;
    for (const { source, target, strength, length } of springs) {
      const awayX = (positions[target * 3] ?? 0) - (positions[source * 3] ?? 0);
      const awayY = (positions[target * 3 + 1] ?? 0) - (positions[source * 3 + 1] ?? 0);
      const awayZ = (positions[target * 3 + 2] ?? 0) - (positions[source * 3 + 2] ?? 0);
      const apart = Math.sqrt(awayX * awayX + awayY * awayY + awayZ * awayZ) + 1e-9;
      const pull = ((apart - length) / apart) * strength * heat;
      const sourceDegree = graph.degree[source] ?? 1;
      const targetDegree = graph.degree[target] ?? 1;
      const sourceShare = targetDegree / (sourceDegree + targetDegree);
      const sourcePull = pull * (isLesson[target] === 1 && isLesson[source] === 0 ? 0.1 : sourceShare);
      const targetPull = pull * (isLesson[source] === 1 && isLesson[target] === 0 ? 0.1 : 1 - sourceShare);
      velocity[source * 3] = (velocity[source * 3] ?? 0) + awayX * sourcePull;
      velocity[source * 3 + 1] = (velocity[source * 3 + 1] ?? 0) + awayY * sourcePull;
      velocity[source * 3 + 2] = (velocity[source * 3 + 2] ?? 0) + awayZ * sourcePull;
      velocity[target * 3] = (velocity[target * 3] ?? 0) - awayX * targetPull;
      velocity[target * 3 + 1] = (velocity[target * 3 + 1] ?? 0) - awayY * targetPull;
      velocity[target * 3 + 2] = (velocity[target * 3 + 2] ?? 0) - awayZ * targetPull;
    }
  };

  const pullHome = (index: number, heat: number): void => {
    const { positions, velocity, anchor, isLesson } = field;
    const { scale } = frame;
    const spread = Math.min(1, (USUAL_SCALE * USUAL_SCALE) / (scale * scale));
    const pull = TRAP * spread * heat * (isLesson[index] === 1 ? LESSON_TRAP : 1);
    velocity[index * 3] = (velocity[index * 3] ?? 0) + ((anchor[index * 3] ?? 0) - (positions[index * 3] ?? 0)) * pull;
    velocity[index * 3 + 1] =
      (velocity[index * 3 + 1] ?? 0) + ((anchor[index * 3 + 1] ?? 0) - (positions[index * 3 + 1] ?? 0)) * pull * NOTE_FLATNESS;
    velocity[index * 3 + 2] = (velocity[index * 3 + 2] ?? 0) + ((anchor[index * 3 + 2] ?? 0) - (positions[index * 3 + 2] ?? 0)) * pull;
  };

  const canopyHeight = (index: number, top: number): number => {
    const { positions, storey } = field;
    const { scale } = frame;
    const x = positions[index * 3] ?? 0;
    const z = positions[index * 3 + 2] ?? 0;
    const outward = (x * x + z * z) / (scale * scale);
    return top + (storey[index] ?? 0) - storeyHeightOf(frame) * 0.4 * (outward / (1 + outward));
  };

  const heightWanted = (index: number, top: number): number | null => {
    if (field.isLesson[index] === 1) return canopyHeight(index, top);
    if (ceiling === null || (field.positions[index * 3 + 1] ?? 0) <= ceiling) return null;
    return ceiling;
  };

  const moveNode = (index: number, top: number, limit: number, heat: number): void => {
    const { positions, velocity, holds } = field;
    const aside = holds[index] === 'free' ? 1 : 0;
    const wanted = heightWanted(index, top);
    const x = (velocity[index * 3] ?? 0) * aside;
    const y = wanted === null ? velocity[index * 3 + 1] ?? 0 : 0;
    const z = (velocity[index * 3 + 2] ?? 0) * aside;
    const kept = limit / Math.sqrt(limit * limit + x * x + y * y + z * z);
    const climb = wanted === null ? 0 : (wanted - (positions[index * 3 + 1] ?? 0)) * CANOPY_PULL * heat;
    positions[index * 3] = (positions[index * 3] ?? 0) + x * kept;
    positions[index * 3 + 1] = (positions[index * 3 + 1] ?? 0) + y * kept + (climb * limit) / Math.sqrt(limit * limit + climb * climb);
    positions[index * 3 + 2] = (positions[index * 3 + 2] ?? 0) + z * kept;
    velocity[index * 3] = x * kept * FRICTION;
    velocity[index * 3 + 1] = y * kept * FRICTION;
    velocity[index * 3 + 2] = z * kept * FRICTION;
  };

  const moveNodes = (limit: number, heat: number): void => {
    const { count, velocity, holds } = field;
    const top = ceiling ?? topOfNotes(false) ?? 0;
    for (let index = 0; index < count; index += 1) {
      if (holds[index] === 'held') velocity.fill(0, index * 3, index * 3 + 3);
      else moveNode(index, top, limit, heat);
    }
    measure();
  };

  const settleLate = (holds: readonly Hold[]): void => {
    const { graph, living, positions, velocity, crowding } = field;
    field = createField({ graph, living, frame, positions, velocity, crowding, holds });
    late = new Uint8Array(graph.nodes.length);
    ceiling = topOfNotes(true);
    phase = field.free.length > 0 || holds.includes('rising') ? 'arriving' : 'settled';
  };

  const endPhase = (): void => {
    steps = 0;
    settleLate(field.holds.map((_, index) => (phase === 'opening' && late[index] === 1 ? 'free' : 'held')));
  };

  const step = (): void => {
    pairs = 0;
    if (phase === 'settled' || field.count === 0) return;
    const { free, crowding, velocity, tree } = field;
    const waking = smooth(steps / WAKING_STEPS);
    const heat = 1 - smooth((steps - COOLING_FROM) / (TOTAL_STEPS - COOLING_FROM));
    const limit = frame.scale * (0.0015 + 0.03 * waking) * (0.02 + 0.98 * heat);
    tree.build();
    const charge = CHARGE * heat * (0.1 + 0.9 * waking);
    const turns = Math.max(1, Math.ceil(free.length / PUSHED_PER_STEP));
    for (let slot = steps % turns; slot < free.length; slot += turns) pairs += tree.push(free[slot] ?? 0, crowding);
    for (let slot = 0; slot < velocity.length; slot += 1) velocity[slot] = (velocity[slot] ?? 0) + (crowding[slot] ?? 0) * charge;
    for (const index of free) pullHome(index, heat);
    pullSprings(heat);
    moveNodes(limit, heat);
    steps += 1;
    if (steps >= TOTAL_STEPS) endPhase();
  };

  const holdAfter = ({ graph, living, carry }: StageChange, index: number): Hold => {
    const from = carry[index] ?? -1;
    if (index >= living) return 'held';
    if (from < 0 || phase === 'opening') return 'free';
    const before = field.graph.nodes[from];
    const now = graph.nodes[index];
    const hold = field.holds[from] ?? 'held';
    if (hold === 'free') return 'free';
    return now?.kind === 'lesson' && (before?.level !== now.level || before.kind !== now.kind) ? 'rising' : hold;
  };

  const rebase = (change: StageChange): void => {
    const { graph, living, carry } = change;
    if (living > 0 && carry.subarray(0, living).every((from) => from < 0)) {
      phase = 'opening';
      steps = 0;
      ceiling = null;
    }
    const canonical = frameFor(graph);
    frame = phase === 'opening' ? canonical : { scale: frame.scale, lobes: new Map([...canonical.lobes, ...frame.lobes]) };
    const holds = graph.nodes.map((_, index) => holdAfter(change, index));
    const positions = carriedPositions(change, field.positions);
    const velocity = carriedTriples(field.velocity, carry);
    const crowding = carriedTriples(field.crowding, carry);
    const wasLate = late;
    field = createField({ graph, living, frame, positions, velocity, crowding, holds });
    late = Uint8Array.from(carry, (from) => (from < 0 ? (steps > WAKING_STEPS ? 1 : 0) : wasLate[from] ?? 0));
    measure();
    if (phase === 'opening') return;
    ceiling = topOfNotes(true);
    if (holds.every((hold) => hold === 'held')) {
      phase = 'settled';
      return;
    }
    const stirred = carry.some((from, index) => (from < 0 ? index < living : holds[index] === 'rising'));
    if (phase === 'settled') steps = 0;
    else if (stirred) steps = Math.min(steps, COOLING_FROM);
    phase = 'arriving';
  };

  return {
    get positions() {
      return field.positions;
    },
    step,
    rebase,
    settled: () => phase === 'settled' || field.count === 0,
    pairs: () => pairs,
    radius: () => extent,
  };
};
