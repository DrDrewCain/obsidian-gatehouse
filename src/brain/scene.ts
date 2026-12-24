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
import { approach, clampUnit, smooth } from './ease';
import type { BrainGraph } from './graph';
import { groupColour, lessonColour, lightOf } from './look';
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
  readonly graph: BrainGraph;
  readonly background: string;
  readonly still: boolean;
  readonly onPick: (node: number) => void;
  readonly onFault: (message: string) => void;
};

export type Drawing = {
  readonly brain: BrainFrame;
  readonly positions: Float64Array;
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
  readonly present: (node: number, here: boolean) => void;
  readonly weigh: (node: number, weight: number) => void;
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

type Trail = { readonly points: Float32Array; seen: boolean };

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

export const createScene = ({ canvas, graph, background, still: startStill, onPick, onFault }: SceneOptions): BrainScene => {
  const count = graph.nodes.length;
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
  const cells = columns * Math.max(1, Math.ceil(count / columns));
  const places = new Float32Array(cells * 4);
  const glows = new Float32Array(cells * 4);
  const states = new Float32Array(cells * 4);
  const looks = new Float32Array(cells * 4);
  const presence = new Float32Array(count).fill(1);
  const weights = Float32Array.from(graph.nodes, (node) => node.weight);
  const eased = new Float32Array(count * 3);
  const sizes = Float32Array.from(graph.nodes, (_, node) => sizeOf(graph, node));

  const hues = new Map(graph.groups.map((group, index) => [group, groupColour(index)]));
  for (const [node, { group, kind, weight }] of graph.nodes.entries()) {
    const hue = kind === 'lesson' ? lessonColour() : hues.get(group) ?? groupColour(0);
    looks.set([hue.r, hue.g, hue.b, sizes[node] ?? 1], node * 4);
    states.set([1, weight, 0, kind === 'lesson' ? 1 : 0], node * 4);
  }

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

  const placeTexture = nodeTexture(places, columns);
  const glowTexture = nodeTexture(glows, columns);
  const stateTexture = nodeTexture(states, columns);
  const lookTexture = nodeTexture(looks, columns);

  const uColumns = { value: columns };
  const uPixels = { value: 1 };
  const uLeast = { value: 1 };
  const uFade = { value: new Vector2(1, 2) };
  const uView = { value: new Vector2(1, 1) };
  const uBend = { value: 100 };
  const uGrow = { value: 0 };
  const uRest = { value: Math.min(1, Math.max(0.3, (600 / Math.max(1, count)) ** 0.5)) };
  const crowd = Math.min(1, (900 / Math.max(1, count)) ** 0.2);
  const uExposure = { value: 0 };
  const uAspect = { value: 1 };
  const linkLight = Math.min(0.2, 0.2 * Math.sqrt(900 / Math.max(1, graph.links.length)));
  const uLight = { value: linkLight };
  const lookups = {
    uPlace: { value: placeTexture },
    uGlow: { value: glowTexture },
    uState: { value: stateTexture },
    uLook: { value: lookTexture },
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
    uniforms: { tDiffuse: { value: null }, uBackground: { value: new Color(background) }, uExposure, uAspect },
    vertexShader: FINISH_VERTEX,
    fragmentShader: FINISH_FRAGMENT,
  });

  const nodeGeometry = quad();
  nodeGeometry.setAttribute('node', new InstancedBufferAttribute(Float32Array.from({ length: count }, (_, node) => node), 1));
  nodeGeometry.instanceCount = count;

  const linkGeometry = new InstancedBufferGeometry();
  const linkSteps = graph.links.length > LINKS_MANY ? LINK_STEPS_MANY : LINK_STEPS_FEW;
  linkGeometry.setAttribute('position', new BufferAttribute(Float32Array.from({ length: (linkSteps + 1) * 3 }, (_, slot) => (slot % 3 === 0 ? slot / 3 / linkSteps : 0)), 3));
  linkGeometry.setAttribute('ends', new InstancedBufferAttribute(Float32Array.from(graph.links.flatMap(({ source, target }) => [source, target])), 2));
  linkGeometry.instanceCount = graph.links.length;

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

  world.add(
    always(new Line<BufferGeometry, ShaderMaterial>(linkGeometry, linkMaterial)),
    always(new Mesh(nodeGeometry, nodeMaterial)),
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
    uLight.value = linkLight * (0.6 + 0.4 * pixels);
    uAspect.value = width / height;
  };

  const settleNodes = (positions: Float64Array, now: number, seconds: number): void => {
    const pull = still || !begun ? 1 : 1 - Math.exp(-11 * seconds);
    const time = now * 0.001;
    let furthest = 0;
    let top = 0;
    let bottom = 0;
    drift = approach(drift, still ? 0 : 1, 2, seconds);
    for (let node = 0; node < count; node += 1) {
      const slot = node * 3;
      for (let axis = 0; axis < 3; axis += 1) {
        const from = eased[slot + axis] ?? 0;
        eased[slot + axis] = from + ((positions[slot + axis] ?? 0) - from) * pull;
      }
      const x = eased[slot] ?? 0;
      const y = eased[slot + 1] ?? 0;
      const z = eased[slot + 2] ?? 0;
      const sway = drift * 0.9 * scale;
      places[node * 4] = x + Math.sin(time * 0.31 + z * 0.045 + node) * sway;
      places[node * 4 + 1] = y + Math.sin(time * 0.23 + x * 0.05 + node * 1.7) * sway;
      places[node * 4 + 2] = z + Math.sin(time * 0.27 + y * 0.055 + node * 2.3) * sway;
      furthest = Math.max(furthest, x * x + z * z + (y - middle) * (y - middle));
      top = Math.max(top, y);
      bottom = Math.min(bottom, y);
    }
    begun = true;
    middle = (top + bottom) / 2;
    settledRadius = Math.max(1, Math.sqrt(furthest));
    scale = Math.min(2, Math.max(0.05, settledRadius / USUAL_RADIUS));
    uGrow.value = Math.min(1, scale) * crowd;
    uBend.value = settledRadius * 1.3;
    rig.fit(settledRadius, middle, width / height);
  };

  const lightNodes = ({ energy, tint }: BrainFrame, seconds: number): void => {
    const quick = 1 - Math.exp(-9 * seconds);
    const slow = 1 - Math.exp(-2.2 * seconds);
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
      states[slot] = (states[slot] ?? 0) + ((presence[node] ?? 0) - (states[slot] ?? 0)) * slow;
      states[slot + 1] = (states[slot + 1] ?? 0) + ((weights[node] ?? 0) - (states[slot + 1] ?? 0)) * slow;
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
    const push = Math.sin(progress * Math.PI * 14) * strength * strength * 2.4 * scale;
    const right = camera.matrixWorld.elements;
    places[node * 4] = (places[node * 4] ?? 0) + (right[0] ?? 0) * push;
    places[node * 4 + 1] = (places[node * 4 + 1] ?? 0) + (right[1] ?? 0) * push;
    places[node * 4 + 2] = (places[node * 4 + 2] ?? 0) + (right[2] ?? 0) * push;
  };

  const addFlare = (flare: FlareFrame): void => {
    const slot = flare.node * 4;
    const size = sizes[flare.node] ?? 1;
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
    const phase = colour * 2.4 + (still ? 0 : clock * 0.0009);
    if (node === null) {
      const side = colour * 2.1 + 0.7;
      const away = settledRadius * 1.02;
      into.x = Math.sin(side) * away + Math.cos(phase) * 2 * scale;
      into.y = settledRadius * 0.34 + Math.sin(phase) * 2 * scale;
      into.z = Math.cos(side) * away;
      return;
    }
    const reach = ((sizes[node] ?? 1) * 1.6 + 2.2) * scale * orbit;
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

  const trailOf = (name: string): Trail => {
    const kept = trails.get(name);
    if (kept !== undefined) return kept;
    const made: Trail = { points: new Float32Array(TRAIL_POINTS * 3), seen: true };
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
    const trail = trailOf(agent.name);
    trail.seen = true;
    followTrail(trail.points, seconds);
    const { points } = trail;
    const tone = lightOf(agent.colour);
    const light = smooth(agent.presence) * (0.5 + 1.9 * agent.heat);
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
    const node = pickNearest({ places, count, matrix: viewProjection.elements, width, height, x, y, reach: PICK_REACH });
    return node !== null && (presence[node] ?? 0) > 0 ? node : null;
  };

  const draw = ({ brain, positions, exposure, now, seconds }: Drawing): void => {
    clock = now;
    settleNodes(positions, now, seconds);
    moveCamera(now, seconds);
    hover = pointer.inside && !pointer.held ? pick(pointer.x, pointer.y) : pointer.held ? hover : null;
    canvas.style.cursor = pointer.held ? 'grabbing' : hover === null ? 'grab' : 'pointer';
    lightNodes(brain, seconds);
    drawActivity(brain, seconds);
    placeTexture.needsUpdate = true;
    glowTexture.needsUpdate = true;
    stateTexture.needsUpdate = true;
    uExposure.value = exposure;
    renderer.info.reset();
    composer.render(seconds);
  };

  const spotOf = (node: number): Readonly<ScreenSpot> => {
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

  const dispose = (): void => {
    listening.abort();
    const held = [
      nodeGeometry, linkGeometry, streakGeometry, spriteGeometry,
      nodeMaterial, linkMaterial, streakMaterial, spriteMaterial, finishMaterial,
      placeTexture, glowTexture, stateTexture, lookTexture,
      renderPass, bloomPass, finishPass, composer, renderer,
    ];
    for (const item of held) item.dispose();
    renderer.forceContextLoss();
    trails.clear();
  };

  return {
    resize,
    draw,
    pick,
    hovered: () => hover,
    spotOf,
    present: (node, here) => {
      presence[node] = here ? 1 : 0;
    },
    weigh: (node, weight) => {
      weights[node] = clampUnit(weight);
    },
    setStill: (next) => {
      still = next;
      rig.setStill(next);
    },
    drawCalls: () => renderer.info.render.calls,
    dispose,
  };
};
