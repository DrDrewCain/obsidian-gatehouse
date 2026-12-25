import type { LiveEvent } from '../core/events';
import { createActivity } from './activity';
import { changeStage, hasLeaving, openStage, pruneStage } from './change';
import type { Rename, StageChange } from './change';
import { smooth } from './ease';
import { createFrameMeter, readoutOf } from './frameMeter';
import type { BrainGraph } from './graph';
import { createGrowth } from './growth';
import { createLayout } from './layout';
import { BACKGROUND } from './look';
import { createOverlay } from './overlay';
import { createScene } from './scene';

export type BrainViewOptions = {
  readonly host: HTMLElement;
  readonly graph: BrainGraph;
  readonly colourOf: (name: string) => number;
  readonly shownName: (name: string) => string;
  readonly onOpen: (id: string) => void;
  readonly onFault: (message: string) => void;
  readonly onContextLost: (lost: boolean) => void;
};

export type BrainView = {
  readonly push: (event: LiveEvent) => void;
  readonly setClients: (names: readonly string[]) => void;
  readonly setGraph: (next: BrainGraph, renamed?: readonly Rename[]) => void;
  readonly readout: () => string;
  readonly dispose: () => void;
};

const STEP_SECONDS = 1 / 60;
const STEPS_PER_FRAME = 2;
const FRAME_SECONDS_MAX = 0.05;
const UNSEEN_BUDGET_MS = 10;
const FADE_IN_SECONDS = 1.6;

const titleOf = (id: string): string => id.slice(id.lastIndexOf('/') + 1).replace(/\.md$/u, '');

export const createBrainView = ({ host, graph, colourOf, shownName, onOpen, onFault, onContextLost }: BrainViewOptions): BrainView => {
  const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' });
  host.style.position = 'relative';
  host.style.overflow = 'hidden';
  host.style.backgroundColor = BACKGROUND;
  host.append(canvas);

  const clock = (): number => performance.now();
  let contextLost = false;
  let stage = openStage(graph);
  const meter = createFrameMeter();
  const layout = createLayout(graph);
  const growth = createGrowth(stage);
  const activity = createActivity({ graph, colourOf, clock, still: lessMotion.matches });
  const scene = createScene({
    canvas,
    stage,
    still: lessMotion.matches,
    onPick: (node) => {
      const id = stage.graph.nodes[node]?.id;
      if (id !== undefined) onOpen(id);
    },
    onFault,
    onContextLost: (lost) => {
      contextLost = lost;
      pauseOrResume();
      onContextLost(lost);
    },
  });
  const overlay = createOverlay(host, shownName);
  const listening = new AbortController();
  let onScreen = true;
  let waiting: number | null = null;
  let last = clock();
  let owed = 0;
  let shownFor = 0;
  let resumed = true;

  const take = (change: StageChange): void => {
    stage = change;
    layout.rebase(change);
    activity.rebase(change);
    growth.rebase(change);
    scene.rebase(change, layout.positions);
  };

  const setGraph = (next: BrainGraph, renamed?: readonly Rename[]): void => {
    take(changeStage(stage, next, renamed));
    if (waiting === null && hasLeaving(stage)) take(pruneStage(stage));
  };

  const unfold = (seconds: number): void => {
    if (layout.settled()) return;
    if (lessMotion.matches) {
      const until = clock() + UNSEEN_BUDGET_MS;
      while (!layout.settled() && clock() < until) layout.step();
      return;
    }
    owed = Math.min(owed + seconds, STEP_SECONDS * STEPS_PER_FRAME);
    while (owed >= STEP_SECONDS) {
      layout.step();
      owed -= STEP_SECONDS;
    }
  };

  const drawFrame = (): void => {
    waiting = null;
    const now = clock();
    const seconds = Math.min(FRAME_SECONDS_MAX, Math.max(0, (now - last) / 1000));
    if (!resumed) meter.add(now - last);
    resumed = false;
    last = now;
    unfold(seconds);
    growth.step(seconds, !lessMotion.matches || layout.settled());
    if (hasLeaving(stage) && growth.spent()) take(pruneStage(stage));
    if (!lessMotion.matches || layout.settled()) shownFor += seconds;
    const brain = activity.frame(now);
    const positions = lessMotion.matches && !layout.settled() ? null : layout.positions;
    scene.draw({ brain, positions, growth, exposure: smooth(shownFor / FADE_IN_SECONDS), now, seconds });
    overlay.showAgents(brain.agents);
    const hovered = scene.hovered();
    const node = hovered === null ? undefined : stage.graph.nodes[hovered];
    overlay.showLabel(node === undefined ? null : titleOf(node.id), hovered === null ? null : scene.spotOf(hovered));
    schedule();
  };

  const inSight = (): boolean => onScreen && !contextLost && !document.hidden;

  const schedule = (): void => {
    if (waiting === null && inSight()) waiting = requestAnimationFrame(drawFrame);
  };

  const pauseOrResume = (): void => {
    if (inSight()) {
      if (waiting === null) {
        last = clock();
        resumed = true;
      }
      schedule();
      return;
    }
    if (waiting !== null) cancelAnimationFrame(waiting);
    waiting = null;
  };

  const fitHost = (): void => {
    if (host.clientWidth > 0 && host.clientHeight > 0) scene.resize(host.clientWidth, host.clientHeight, window.devicePixelRatio);
  };

  const applyMotion = (): void => {
    activity.setStill(lessMotion.matches);
    scene.setStill(lessMotion.matches);
  };

  const sizes = new ResizeObserver(fitHost);
  const sight = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)?.isIntersecting ?? onScreen;
    pauseOrResume();
  });
  sizes.observe(host);
  sight.observe(canvas);
  document.addEventListener('visibilitychange', pauseOrResume, { signal: listening.signal });
  window.addEventListener('resize', fitHost, { signal: listening.signal });
  lessMotion.addEventListener('change', applyMotion, { signal: listening.signal });
  fitHost();
  schedule();

  return {
    push: activity.push,
    setClients: activity.setClients,
    setGraph,
    readout: () => readoutOf({ notes: stage.living, links: stage.livingLinks, drawCalls: scene.drawCalls(), times: meter.read() }),
    dispose: () => {
      onScreen = false;
      pauseOrResume();
      listening.abort();
      sizes.disconnect();
      sight.disconnect();
      overlay.dispose();
      scene.dispose();
      canvas.remove();
    },
  };
};
