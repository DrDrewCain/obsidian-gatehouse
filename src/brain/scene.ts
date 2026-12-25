import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Line,
  Matrix4,
  Mesh,
  NearestFilter,
  NoBlending,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { Object3D } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { AgentFrame, BrainFrame, FlareFrame, PulseFrame } from './activity';
import { createCameraRig, FIELD_OF_VIEW, pickNearest } from './camera';
import type { Point } from './camera';
import type { Stage, StageChange } from './change';
import { watchContext } from './contextWatch';
import { approach, clampUnit, smooth } from './ease';
import type { BrainGraph } from './graph';
import type { Growth } from './growth';
import { BACKGROUND, groupColour, lessonColour, lightOf } from './look';
import {
  FINISH_FRAGMENT,
  FINISH_VERTEX,
  LINK_FRAGMENT,
  LINK_VERTEX,
  NODE_FRAGMENT,
  NODE_VERTEX,
  SPRITE_FRAGMENT,
  SPRITE_VERTEX,
  STREAK_FRAGMENT,
  STREAK_VERTEX,
} from './shaders';

export type SceneOptions = {
  readonly canvas: HTMLCanvasElement;
  readonly stage: Stage;
  readonly still: boolean;
  readonly onPick: (node: number) => void;
  readonly onFault: (message: string) => void;
  readonly onContextLost: (lost: boolean) => void;
};

export type Drawing = {
  readonly brain: BrainFrame;
  readonly positions: Float64Array | null;
  readonly growth: Growth;
  readonly exposure: number;
  readonly now: number;
  readonly seconds: number;
};

export type ScreenSpot = { x: number; y: number; visible: boolean };

export type BrainScene = {
  readonly resize: (width: number, height: number, ratio: number) => void;
  readonly draw: (drawing: Drawing) => void;
  readonly pick: (x: number, y: number) => number | null;
  readonly hovered: () => number | null;
  readonly spotOf: (node: number) => Readonly<ScreenSpot>;
  readonly rebase: (change: StageChange, positions: Float64Array) => void;
  readonly setStill: (still: boolean) => void;
  readonly drawCalls: () => number;
  readonly dispose: () => void;
};

const PIXEL_RATIO_MAX = 2;
const TRAIL_POINTS = 24;
const AGENTS_MAX = 16;
const STREAKS_MAX = 2048 + AGENTS_MAX * TRAIL_POINTS;
const SPRITES_MAX = AGENTS_MAX + 128;
const PICK_REACH = 16;
const CLICK_SLACK = 5;
const LINK_STEPS_FEW = 14;
const LINK_STEPS_MANY = 6;
const LINKS_MANY = 6000;
const USUAL_RADIUS = 80;
const QUAD_CORNERS = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
const QUAD_FACES = [0, 1, 2, 0, 2, 3];

const EASE_RATE = 2.2;
const EASE_NEAR = 0.002;

type Trail = { readonly points: Float32Array; berth: number; seen: boolean };

type Store = {
  readonly graph: BrainGraph;
  readonly living: number;
  readonly count: number;
  readonly places: Float32Array<ArrayBuffer>;
  readonly glows: Float32Array<ArrayBuffer>;
  readonly states: Float32Array<ArrayBuffer>;
  readonly looks: Float32Array<ArrayBuffer>;
  readonly lookGoals: Float32Array;
  readonly eased: Float32Array;
  readonly phases: Float32Array;
  readonly columns: number;
  readonly textures: readonly [place: DataTexture, glow: DataTexture, state: DataTexture, look: DataTexture];
  readonly nodeGeometry: InstancedBufferGeometry;
  readonly linkGeometry: InstancedBufferGeometry;
  readonly grown: InstancedBufferAttribute;
};

const dynamicAttribute = (count: number, size: number): InstancedBufferAttribute => {
  const attribute = new InstancedBufferAttribute(new Float32Array(count * size), size);
  attribute.setUsage(DynamicDrawUsage);
  return attribute;
};

const send = (attribute: InstancedBufferAttribute, count: number): void => {
  attribute.clearUpdateRanges();
  if (count === 0) return;
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
};

const quad = (): InstancedBufferGeometry => {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(QUAD_CORNERS), 3));
  geometry.setIndex(QUAD_FACES);
  return geometry;
};

const nodeTexture = (values: Float32Array<ArrayBuffer>, columns: number): DataTexture => {
  const texture = new DataTexture(values, columns, values.length / 4 / columns, RGBAFormat, FloatType);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
};

const always = <Shape extends Object3D>(shape: Shape): Shape => {
  shape.frustumCulled = false;
  return shape;
};

const sizeOf = (graph: BrainGraph, node: number): number => {
  const shape = graph.nodes[node];
  if (shape?.kind === 'lesson') return 1.15 + 0.3 * Math.min(4, shape.level);
  return Math.min(4.2, 0.62 + 0.44 * Math.sqrt(graph.degree[node] ?? 0));
};

const nodeGeometryFor = (count: number): InstancedBufferGeometry => {
  const geometry = quad();
  geometry.setAttribute('node', new InstancedBufferAttribute(Float32Array.from({ length: count }, (_, node) => node), 1));
  geometry.instanceCount = count;
  return geometry;
};

const linkGeometryFor = (graph: BrainGraph, grown: InstancedBufferAttribute): InstancedBufferGeometry => {
  const geometry = new InstancedBufferGeometry();
  const steps = graph.links.length > LINKS_MANY ? LINK_STEPS_MANY : LINK_STEPS_FEW;
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from({ length: (steps + 1) * 3 }, (_, slot) => (slot % 3 === 0 ? slot / 3 / steps : 0)), 3));
  geometry.setAttribute('ends', new InstancedBufferAttribute(Float32Array.from(graph.links.flatMap(({ source, target }) => [source, target])), 2));
  geometry.setAttribute('grown', grown);
  geometry.instanceCount = graph.links.length;
  return geometry;
};

const lookOf = (graph: BrainGraph, node: number, hues: ReadonlyMap<string, Color>): readonly [number, number, number, number] => {
  const shape = graph.nodes[node];
  const hue = shape?.kind === 'lesson' ? lessonColour() : hues.get(shape?.group ?? '') ?? groupColour(0);
  return [hue.r, hue.g, hue.b, sizeOf(graph, node)];
};

const createStore = ({ graph, living }: Stage, hues: ReadonlyMap<string, Color>): Store => {
  const count = graph.nodes.length;
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
  const cells = columns * Math.max(1, Math.ceil(count / columns));
  const places = new Float32Array(cells * 4);
  const glows = new Float32Array(cells * 4);
  const states = new Float32Array(cells * 4);
  const looks = new Float32Array(cells * 4);
  for (const [node, { kind }] of graph.nodes.entries()) {
    looks.set(lookOf(graph, node, hues), node * 4);
    states[node * 4 + 3] = kind === 'lesson' ? 1 : 0;
  }
  const grown = new InstancedBufferAttribute(new Float32Array(graph.links.length), 1);
  grown.setUsage(DynamicDrawUsage);
  return {
    graph,
    living,
    count,
    places,
    glows,
    states,
    looks,
    lookGoals: looks.slice(),
    eased: new Float32Array(count * 3),
    phases: Float32Array.from(graph.nodes, (_, node) => node),
    columns,
    textures: [nodeTexture(places, columns), nodeTexture(glows, columns), nodeTexture(states, columns), nodeTexture(looks, columns)],
    nodeGeometry: nodeGeometryFor(count),
    linkGeometry: linkGeometryFor(graph, grown),
    grown,
  };
};

const disposeStore = ({ textures, nodeGeometry, linkGeometry }: Store): void => {
  for (const item of [...textures, nodeGeometry, linkGeometry]) item.dispose();
};

const copyCell = (from: Float32Array, source: number, to: Float32Array, target: number, size: number): void => {
  to.set(from.subarray(source * size, source * size + size), target * size);
};

const carryStore = (before: Store, after: Store, { carry }: StageChange, positions: Float64Array): void => {
  let phase = before.phases.reduce((most, value) => Math.max(most, value), 0);
  for (const [node, from] of carry.entries()) {
    if (from < 0) {
      phase += 1;
      after.phases[node] = phase;
      after.eased.set(positions.subarray(node * 3, node * 3 + 3), node * 3);
      after.places.set(after.eased.subarray(node * 3, node * 3 + 3), node * 4);
      continue;
    }
    after.phases[node] = before.phases[from] ?? 0;
    copyCell(before.eased, from, after.eased, node, 3);
    copyCell(before.places, from, after.places, node, 4);
    copyCell(before.glows, from, after.glows, node, 4);
    copyCell(before.states, from, after.states, node, 4);
    copyCell(before.looks, from, after.looks, node, 4);
    if (node >= after.living) copyCell(before.lookGoals, from, after.lookGoals, node, 4);
  }
};

const crowdingOf = (notes: number, links: number): { readonly rest: number; readonly crowd: number; readonly link: number } => ({
  rest: Math.min(1, Math.max(0.3, (600 / Math.max(1, notes)) ** 0.5)),
  crowd: Math.min(1, (900 / Math.max(1, notes)) ** 0.2),
  link: Math.min(0.2, 0.2 * Math.sqrt(900 / Math.max(1, links))),
});

export const createScene = ({ canvas, stage, still: startStill, onPick, onFault, onContextLost }: SceneOptions): BrainScene => {
  const hues = new Map<string, Color>();
  const learnHues = ({ groups }: BrainGraph): void => {
    for (const group of groups) {
      if (!hues.has(group)) hues.set(group, groupColour(hues.size));
    }
  };
  learnHues(stage.graph);
  let store = createStore(stage, hues);
  let crowdGoal = crowdingOf(stage.living, stage.livingLinks);
  const crowdNow = { ...crowdGoal };

  const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.info.autoReset = false;
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const logs = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)];
    onFault(logs.filter((log) => log !== null && log !== '').join('\n'));
  };

  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 6000);
  const viewProjection = new Matrix4();
  const world = new Scene();
  const rig = createCameraRig(startStill);

  const [firstPlace, firstGlow, firstState, firstLook] = store.textures;
  const uColumns = { value: store.columns };
  const uPixels = { value: 1 };
  const uLeast = { value: 1 };
  const uFade = { value: new Vector2(1, 2) };
  const uView = { value: new Vector2(1, 1) };
  const uBend = { value: 100 };
  const uGrow = { value: 0 };
  const uRest = { value: 1 };
  const uExposure = { value: 0 };
  const uAspect = { value: 1 };
  const uLight = { value: 0 };
  const lookups = {
    uPlace: { value: firstPlace },
    uGlow: { value: firstGlow },
    uState: { value: firstState },
    uLook: { value: firstLook },
    uColumns,
    uFade,
  };

  const additive = { blending: AdditiveBlending, transparent: true, depthTest: false, depthWrite: false } as const;
  const nodeMaterial = new ShaderMaterial({ ...additive, uniforms: { ...lookups, uPixels, uLeast, uGrow, uRest }, vertexShader: NODE_VERTEX, fragmentShader: NODE_FRAGMENT });
  const linkMaterial = new ShaderMaterial({ ...additive, uniforms: { ...lookups, uLight, uBend }, vertexShader: LINK_VERTEX, fragmentShader: LINK_FRAGMENT });
  const streakMaterial = new ShaderMaterial({ ...additive, uniforms: { uView, uPixels }, vertexShader: STREAK_VERTEX, fragmentShader: STREAK_FRAGMENT });
  const spriteMaterial = new ShaderMaterial({ ...additive, uniforms: {}, vertexShader: SPRITE_VERTEX, fragmentShader: SPRITE_FRAGMENT });
  const finishMaterial = new ShaderMaterial({
    blending: NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: { tDiffuse: { value: null }, uBackground: { value: new Color(BACKGROUND) }, uExposure, uAspect },
    vertexShader: FINISH_VERTEX,
    fragmentShader: FINISH_FRAGMENT,
  });

  const streakGeometry = quad();
  const streakHead = dynamicAttribute(STREAKS_MAX, 4);
  const streakTail = dynamicAttribute(STREAKS_MAX, 4);
  const streakTone = dynamicAttribute(STREAKS_MAX, 3);
  const streakGlow = dynamicAttribute(STREAKS_MAX, 3);
  streakGeometry.setAttribute('head', streakHead);
  streakGeometry.setAttribute('tail', streakTail);
  streakGeometry.setAttribute('tone', streakTone);
  streakGeometry.setAttribute('glow', streakGlow);

  const streakAttributes = [streakHead, streakTail, streakTone, streakGlow];

  const spriteGeometry = quad();
  const spritePlace = dynamicAttribute(SPRITES_MAX, 4);
  const spriteTone = dynamicAttribute(SPRITES_MAX, 3);
  const spriteForm = dynamicAttribute(SPRITES_MAX, 2);
  spriteGeometry.setAttribute('place', spritePlace);
  spriteGeometry.setAttribute('tone', spriteTone);
  spriteGeometry.setAttribute('form', spriteForm);
  const spriteAttributes = [spritePlace, spriteTone, spriteForm];

  const linkShape = always(new Line<BufferGeometry, ShaderMaterial>(store.linkGeometry, linkMaterial));
  const nodeShape = always(new Mesh<BufferGeometry, ShaderMaterial>(store.nodeGeometry, nodeMaterial));
  world.add(
    linkShape,
    nodeShape,
    always(new Mesh(streakGeometry, streakMaterial)),
    always(new Mesh(spriteGeometry, spriteMaterial)),
  );

  const composer = new EffectComposer(renderer, new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, samples: 4 }));
  const renderPass = new RenderPass(world, camera);
  const bloomPass = new UnrealBloomPass(new Vector2(4, 4), 0.2, 0.3, 0.95);
  const softness = bloomPass.materialHighPassFilter.uniforms['smoothWidth'];
  if (softness !== undefined) softness.value = 0.6;
  const finishPass = new ShaderPass(finishMaterial);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(finishPass);

  const trails = new Map<string, Trail>();
  const spot: ScreenSpot = { x: 0, y: 0, visible: false };
  const pointer = { x: 0, y: 0, inside: false, held: false, id: -1, travelled: 0 };
  const start: Point = { x: 0, y: 0, z: 0 };
  const end: Point = { x: 0, y: 0, z: 0 };
  const point: Point = { x: 0, y: 0, z: 0 };
  let width = 1;
  let height = 1;
  let streaks = 0;
  let sprites = 0;
  let settledRadius = 1;
  let middle = 0;
  let scale = 1;
  let drift = startStill ? 0 : 1;
  let still = startStill;
  let begun = false;
  let pixelRatio = 1;
  let looksEasing = false;
  let linksEasing = true;
  let hover: number | null = null;
  let clock = 0;

  const resize = (nextWidth: number, nextHeight: number, ratio: number): void => {
    width = Math.max(4, Math.floor(nextWidth));
    height = Math.max(4, Math.floor(nextHeight));
    const pixels = Math.min(PIXEL_RATIO_MAX, ratio);
    renderer.setPixelRatio(pixels);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(pixels);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    uView.value.set(width * pixels, height * pixels);
    uPixels.value = (height * pixels) / (2 * Math.tan((FIELD_OF_VIEW * Math.PI) / 360));
    uLeast.value = 0.8 * pixels;
    pixelRatio = pixels;
    uAspect.value = width / height;
  };

  const settleNodes = (positions: Float64Array | null, growth: Growth, now: number, seconds: number): void => {
    const { count, eased, places, phases } = store;
    const grown = growth.nodes();
    const pull = still || !begun ? 1 : 1 - Math.exp(-11 * seconds);
    const time = now * 0.001;
    let furthest = 0;
    let top = 0;
    let bottom = 0;
    drift = approach(drift, still ? 0 : 1, 2, seconds);
    for (let node = 0; node < count; node += 1) {
      const slot = node * 3;
      if (positions !== null) {
        for (let axis = 0; axis < 3; axis += 1) {
          const from = eased[slot + axis] ?? 0;
          eased[slot + axis] = from + ((positions[slot + axis] ?? 0) - from) * pull;
        }
      }
      const x = eased[slot] ?? 0;
      const y = eased[slot + 1] ?? 0;
      const z = eased[slot + 2] ?? 0;
      const phase = phases[node] ?? 0;
      const part = grown[node] ?? 0;
      const sway = drift * 0.9 * scale;
      places[node * 4] = x + Math.sin(time * 0.31 + z * 0.045 + phase) * sway;
      places[node * 4 + 1] = y + Math.sin(time * 0.23 + x * 0.05 + phase * 1.7) * sway;
      places[node * 4 + 2] = z + Math.sin(time * 0.27 + y * 0.055 + phase * 2.3) * sway;
      furthest = Math.max(furthest, (x * x + z * z + (y - middle) * (y - middle)) * part * part);
      top = Math.max(top, y * part);
      bottom = Math.min(bottom, y * part);
    }
    if (positions !== null) begun = true;
    middle = (top + bottom) / 2;
    settledRadius = Math.max(1, Math.sqrt(furthest));
    scale = Math.min(2, Math.max(0.05, settledRadius / USUAL_RADIUS));
    crowdNow.rest = approach(crowdNow.rest, crowdGoal.rest, EASE_RATE, seconds);
    crowdNow.crowd = approach(crowdNow.crowd, crowdGoal.crowd, EASE_RATE, seconds);
    crowdNow.link = approach(crowdNow.link, crowdGoal.link, EASE_RATE, seconds);
    uRest.value = crowdNow.rest;
    uLight.value = crowdNow.link * (0.6 + 0.4 * pixelRatio);
    uGrow.value = Math.min(1, scale) * crowdNow.crowd;
    uBend.value = settledRadius * 1.3;
    rig.fit(settledRadius, middle, width / height);
  };

  const easeLook = (values: Float32Array, slot: number, goal: number, seconds: number): void => {
    const value = values[slot] ?? 0;
    if (value === goal) return;
    const next = approach(value, goal, EASE_RATE, seconds);
    values[slot] = Math.abs(next - goal) < EASE_NEAR ? goal : next;
    looksEasing = true;
  };

  const easeLooks = (seconds: number): void => {
    if (!looksEasing) return;
    const { graph, count, looks, lookGoals, states, textures } = store;
    looksEasing = false;
    for (let node = 0; node < count; node += 1) {
      for (let slot = node * 4; slot < node * 4 + 4; slot += 1) easeLook(looks, slot, lookGoals[slot] ?? 0, seconds);
      easeLook(states, node * 4 + 3, graph.nodes[node]?.kind === 'lesson' ? 1 : 0, seconds);
    }
    textures[3].needsUpdate = true;
  };

  const growLinks = (growth: Growth): void => {
    if (!linksEasing) return;
    store.grown.copyArray(growth.links());
    store.grown.needsUpdate = true;
    linksEasing = !growth.resting();
  };

  const lightNodes = ({ energy, tint }: BrainFrame, growth: Growth, seconds: number): void => {
    const { graph, count, places, glows, states } = store;
    const grown = growth.nodes();
    const weights = growth.weights();
    const quick = 1 - Math.exp(-9 * seconds);
    for (let node = 0; node < count; node += 1) {
      const slot = node * 4;
      const lit = energy[node] ?? 0;
      places[slot + 3] = lit;
      if (lit > 0) {
        const tone = lightOf(tint[node] ?? 0);
        const change = lit < 0.03 ? 1 : quick;
        glows[slot] = (glows[slot] ?? 0) + (tone.r - (glows[slot] ?? 0)) * change;
        glows[slot + 1] = (glows[slot + 1] ?? 0) + (tone.g - (glows[slot + 1] ?? 0)) * change;
        glows[slot + 2] = (glows[slot + 2] ?? 0) + (tone.b - (glows[slot + 2] ?? 0)) * change;
      }
      states[slot] = grown[node] ?? 0;
      states[slot + 1] = weights[node] ?? 0;
      states[slot + 2] = (states[slot + 2] ?? 0) * (1 - quick);
    }
    if (hover === null) return;
    states[hover * 4 + 2] = (states[hover * 4 + 2] ?? 0) + quick;
    const { start: starts, node: neighbours } = graph.adjacency;
    for (let slot = starts[hover] ?? 0; slot < (starts[hover + 1] ?? 0); slot += 1) {
      const near = (neighbours[slot] ?? 0) * 4 + 2;
      states[near] = (states[near] ?? 0) + quick;
    }
  };

  const addSprite = (x: number, y: number, z: number, radius: number, tone: Color, light: number, ring: number, band: number): void => {
    if (sprites >= SPRITES_MAX) return;
    spritePlace.setXYZW(sprites, x, y, z, radius);
    spriteTone.setXYZ(sprites, tone.r * light, tone.g * light, tone.b * light);
    spriteForm.setXY(sprites, ring, band);
    sprites += 1;
  };

  const shake = ({ node, progress, strength }: FlareFrame): void => {
    if (still) return;
    const { places } = store;
    const push = Math.sin(progress * Math.PI * 14) * strength * strength * 2.4 * scale;
    const right = camera.matrixWorld.elements;
    places[node * 4] = (places[node * 4] ?? 0) + (right[0] ?? 0) * push;
    places[node * 4 + 1] = (places[node * 4 + 1] ?? 0) + (right[1] ?? 0) * push;
    places[node * 4 + 2] = (places[node * 4 + 2] ?? 0) + (right[2] ?? 0) * push;
  };

  const addFlare = (flare: FlareFrame): void => {
    const { places, looks } = store;
    const slot = flare.node * 4;
    const size = looks[slot + 3] ?? 1;
    const x = places[slot] ?? 0;
    const y = places[slot + 1] ?? 0;
    const z = places[slot + 2] ?? 0;
    const tone = lightOf(flare.colour);
    if (flare.kind === 'refusal') {
      addSprite(x, y, z, (size * 3 + 7) * scale, tone, flare.strength * 2.6, 0, 1);
      addSprite(x, y, z, (size * 2 + 3) * scale, tone, flare.strength * 1.1, 1, 0.09);
      return;
    }
    const radius = (size * 2 + flare.progress * 26) * scale;
    addSprite(x, y, z, radius, tone, flare.strength * 1.05, 1, 0.085 - 0.067 * flare.progress);
  };

  const curvePoint = (from: number, to: number, along: number): void => {
    const { places } = store;
    const ax = places[from * 4] ?? 0;
    const ay = places[from * 4 + 1] ?? 0;
    const az = places[from * 4 + 2] ?? 0;
    const bx = places[to * 4] ?? 0;
    const by = places[to * 4 + 1] ?? 0;
    const bz = places[to * 4 + 2] ?? 0;
    const span = Math.sqrt((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2);
    const lean = 0.5 * (1 - 0.42 * clampUnit(span / uBend.value));
    const back = 1 - along;
    point.x = ax * back * back + (ax + bx) * lean * 2 * back * along + bx * along * along;
    point.y = ay * back * back + (ay + by) * lean * 2 * back * along + by * along * along;
    point.z = az * back * back + (az + bz) * lean * 2 * back * along + bz * along * along;
  };

  const addPulse = ({ from, to, progress, strength, colour }: PulseFrame): void => {
    if (streaks >= STREAKS_MAX) return;
    const tone = lightOf(colour);
    const thick = 0.42 * scale;
    curvePoint(from, to, progress);
    streakHead.setXYZW(streaks, point.x, point.y, point.z, thick);
    curvePoint(from, to, Math.max(0, progress - 0.34));
    streakTail.setXYZW(streaks, point.x, point.y, point.z, thick * 0.3);
    streakTone.setXYZ(streaks, tone.r, tone.g, tone.b);
    streakGlow.setXYZ(streaks, strength * 2.8, 0, 1);
    streaks += 1;
  };

  const restingPlace = (node: number | null, colour: number, orbit: number, into: Point): void => {
    const { places, looks } = store;
    const phase = colour * 2.4 + (still ? 0 : clock * 0.0009);
    if (node === null) {
      const side = colour * 2.1 + 0.7;
      const away = settledRadius * 1.02;
      into.x = Math.sin(side) * away + Math.cos(phase) * 2 * scale;
      into.y = settledRadius * 0.34 + Math.sin(phase) * 2 * scale;
      into.z = Math.cos(side) * away;
      return;
    }
    const reach = ((looks[node * 4 + 3] ?? 1) * 1.6 + 2.2) * scale * orbit;
    into.x = (places[node * 4] ?? 0) + Math.cos(phase) * reach;
    into.y = (places[node * 4 + 1] ?? 0) + Math.sin(phase * 0.7 + colour) * reach * 0.55;
    into.z = (places[node * 4 + 2] ?? 0) + Math.sin(phase) * reach;
  };

  const sparkPlace = ({ from, to, progress, colour }: AgentFrame): void => {
    restingPlace(from, colour, 1 - smooth(progress / 0.25), start);
    restingPlace(to, colour, smooth((progress - 0.78) / 0.22), end);
    const span = Math.sqrt((start.x - end.x) ** 2 + (start.y - end.y) ** 2 + (start.z - end.z) ** 2);
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const midZ = (start.z + end.z) / 2;
    const out = (span * 0.42) / (Math.sqrt(midX * midX + midY * midY + midZ * midZ) + settledRadius * 0.15);
    const back = 1 - progress;
    const bow = 2 * back * progress;
    point.x = start.x * back * back + (midX + midX * out) * bow + end.x * progress * progress;
    point.y = start.y * back * back + (midY + midY * out + span * 0.12) * bow + end.y * progress * progress;
    point.z = start.z * back * back + (midZ + midZ * out) * bow + end.z * progress * progress;
  };

  const trailOf = ({ name, berth }: AgentFrame): Trail => {
    const kept = trails.get(name);
    if (kept?.berth === berth) return kept;
    const made: Trail = { points: new Float32Array(TRAIL_POINTS * 3), berth, seen: true };
    for (let slot = 0; slot < TRAIL_POINTS; slot += 1) made.points.set([point.x, point.y, point.z], slot * 3);
    trails.set(name, made);
    return made;
  };

  const followTrail = (points: Float32Array, seconds: number): void => {
    const pull = still ? 1 : 1 - Math.exp(-52 * seconds);
    points[0] = point.x;
    points[1] = point.y;
    points[2] = point.z;
    for (let slot = 3; slot < points.length; slot += 1) {
      points[slot] = (points[slot] ?? 0) + ((points[slot - 3] ?? 0) - (points[slot] ?? 0)) * pull;
    }
  };

  const addSpark = (agent: AgentFrame, seconds: number): void => {
    sparkPlace(agent);
    const trail = trailOf(agent);
    trail.seen = true;
    followTrail(trail.points, seconds);
    const { points } = trail;
    const tone = lightOf(agent.colour);
    const light = smooth(agent.presence) * agent.light * (0.5 + 1.9 * agent.heat);
    addSprite(point.x, point.y, point.z, (6.5 + 3.5 * agent.heat) * scale, tone, light * 1.7, 0, 1);
    for (let slot = 0; slot < TRAIL_POINTS - 1 && streaks < STREAKS_MAX; slot += 1) {
      const ahead = 1 - slot / (TRAIL_POINTS - 1);
      const behind = 1 - (slot + 1) / (TRAIL_POINTS - 1);
      const thick = 1.15 * scale;
      streakHead.setXYZW(streaks, points[slot * 3] ?? 0, points[slot * 3 + 1] ?? 0, points[slot * 3 + 2] ?? 0, thick * ahead);
      streakTail.setXYZW(streaks, points[slot * 3 + 3] ?? 0, points[slot * 3 + 4] ?? 0, points[slot * 3 + 5] ?? 0, thick * behind);
      streakTone.setXYZ(streaks, tone.r, tone.g, tone.b);
      streakGlow.setXYZ(streaks, light * ahead * ahead, light * behind * behind, 0);
      streaks += 1;
    }
  };

  const drawActivity = ({ agents, pulses, flares }: BrainFrame, seconds: number): void => {
    streaks = 0;
    sprites = 0;
    for (let index = 0; index < flares.count; index += 1) {
      const flare = flares.items[index];
      if (flare?.kind === 'refusal') shake(flare);
    }
    for (const trail of trails.values()) trail.seen = false;
    for (let index = 0; index < Math.min(agents.count, AGENTS_MAX); index += 1) {
      const agent = agents.items[index];
      if (agent !== undefined) addSpark(agent, seconds);
    }
    for (const [name, trail] of trails) {
      if (!trail.seen) trails.delete(name);
    }
    for (let index = 0; index < flares.count; index += 1) {
      const flare = flares.items[index];
      if (flare !== undefined) addFlare(flare);
    }
    for (let index = 0; index < pulses.count; index += 1) {
      const pulse = pulses.items[index];
      if (pulse !== undefined) addPulse(pulse);
    }
    streakGeometry.instanceCount = streaks;
    spriteGeometry.instanceCount = sprites;
    for (const attribute of streakAttributes) send(attribute, streaks);
    for (const attribute of spriteAttributes) send(attribute, sprites);
  };

  const moveCamera = (now: number, seconds: number): void => {
    rig.step(now, seconds);
    camera.position.set(rig.eye.x, rig.eye.y, rig.eye.z);
    camera.lookAt(rig.focus.x, rig.focus.y, rig.focus.z);
    camera.updateMatrixWorld();
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const distance = Math.hypot(rig.eye.x - rig.focus.x, rig.eye.y - rig.focus.y, rig.eye.z - rig.focus.z);
    uFade.value.set(distance - settledRadius * 0.75, distance + settledRadius * 0.95);
  };

  const pick = (x: number, y: number): number | null => {
    const { places, living } = store;
    return pickNearest({ places, count: living, matrix: viewProjection.elements, width, height, x, y, reach: PICK_REACH });
  };

  const draw = ({ brain, positions, growth, exposure, now, seconds }: Drawing): void => {
    clock = now;
    settleNodes(positions, growth, now, seconds);
    moveCamera(now, seconds);
    hover = pointer.inside && !pointer.held ? pick(pointer.x, pointer.y) : pointer.held ? hover : null;
    canvas.style.cursor = pointer.held ? 'grabbing' : hover === null ? 'grab' : 'pointer';
    lightNodes(brain, growth, seconds);
    easeLooks(seconds);
    growLinks(growth);
    drawActivity(brain, seconds);
    const [place, glow, state] = store.textures;
    place.needsUpdate = true;
    glow.needsUpdate = true;
    state.needsUpdate = true;
    uExposure.value = exposure;
    renderer.info.reset();
    composer.render(seconds);
  };

  const rebase = (change: StageChange, positions: Float64Array): void => {
    learnHues(change.graph);
    const before = store;
    const after = createStore(change, hues);
    carryStore(before, after, change, positions);
    store = after;
    const [place, glow, state, look] = after.textures;
    lookups.uPlace.value = place;
    lookups.uGlow.value = glow;
    lookups.uState.value = state;
    lookups.uLook.value = look;
    uColumns.value = after.columns;
    nodeShape.geometry = after.nodeGeometry;
    linkShape.geometry = after.linkGeometry;
    disposeStore(before);
    crowdGoal = crowdingOf(change.living, change.livingLinks);
    looksEasing = true;
    linksEasing = true;
    const moved = hover === null ? -1 : change.moved[hover] ?? -1;
    hover = moved < 0 || moved >= change.living ? null : moved;
  };

  const spotOf = (node: number): Readonly<ScreenSpot> => {
    const { places } = store;
    const { elements } = viewProjection;
    const x = places[node * 4] ?? 0;
    const y = places[node * 4 + 1] ?? 0;
    const z = places[node * 4 + 2] ?? 0;
    const row = (offset: number): number =>
      (elements[offset] ?? 0) * x + (elements[offset + 4] ?? 0) * y + (elements[offset + 8] ?? 0) * z + (elements[offset + 12] ?? 0);
    const depth = row(3);
    spot.visible = depth > 0;
    spot.x = ((row(0) / depth) * 0.5 + 0.5) * width;
    spot.y = (0.5 - (row(1) / depth) * 0.5) * height;
    return spot;
  };

  const follow = (event: PointerEvent): void => {
    const box = canvas.getBoundingClientRect();
    pointer.x = event.clientX - box.left;
    pointer.y = event.clientY - box.top;
  };

  const pointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || pointer.held) return;
    follow(event);
    pointer.inside = true;
    pointer.held = true;
    pointer.id = event.pointerId;
    pointer.travelled = 0;
    hover = pick(pointer.x, pointer.y);
    canvas.setPointerCapture(event.pointerId);
  };

  const pointerMove = (event: PointerEvent): void => {
    if (pointer.held && event.pointerId !== pointer.id) return;
    const { x, y } = pointer;
    follow(event);
    pointer.inside = true;
    if (!pointer.held) return;
    pointer.travelled += Math.abs(pointer.x - x) + Math.abs(pointer.y - y);
    if (pointer.travelled > CLICK_SLACK) rig.drag((pointer.x - x) / width, (pointer.y - y) / height, performance.now());
  };

  const letGo = (event: PointerEvent): boolean => {
    if (!pointer.held || event.pointerId !== pointer.id) return false;
    pointer.held = false;
    if (event.pointerType !== 'mouse') pointer.inside = false;
    return true;
  };

  const pointerUp = (event: PointerEvent): void => {
    if (!letGo(event) || pointer.travelled > CLICK_SLACK) return;
    const node = pick(pointer.x, pointer.y);
    if (node !== null) onPick(node);
  };

  const pointerCancel = (event: PointerEvent): void => {
    letGo(event);
  };

  const pointerLeave = (): void => {
    if (!pointer.held) pointer.inside = false;
  };

  const wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1;
    rig.zoom(event.deltaY * lines * (event.ctrlKey ? 6 : 1), performance.now());
  };

  const listening = new AbortController();
  const { signal } = listening;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', pointerDown, { signal });
  canvas.addEventListener('pointermove', pointerMove, { signal });
  canvas.addEventListener('pointerup', pointerUp, { signal });
  canvas.addEventListener('pointercancel', pointerCancel, { signal });
  canvas.addEventListener('pointerleave', pointerLeave, { signal });
  canvas.addEventListener('wheel', wheel, { signal, passive: false });
  watchContext(canvas, onContextLost, signal);

  const dispose = (): void => {
    listening.abort();
    const held = [
      streakGeometry, spriteGeometry,
      nodeMaterial, linkMaterial, streakMaterial, spriteMaterial, finishMaterial,
      renderPass, bloomPass, finishPass, composer, renderer,
    ];
    for (const item of held) item.dispose();
    disposeStore(store);
    renderer.forceContextLoss();
    trails.clear();
  };

  return {
    resize,
    draw,
    pick,
    hovered: () => hover,
    spotOf,
    rebase,
    setStill: (next) => {
      still = next;
      rig.setStill(next);
    },
    drawCalls: () => renderer.info.render.calls,
    dispose,
  };
};
