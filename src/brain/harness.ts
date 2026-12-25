import { buildGraph } from './graph';
import { CLAUDE, CODEX, LOOP_MS, readSize, sampleVault, sessionFor } from './sample';
import type { Act, Beat } from './sample';
import { createBrainView } from './view';
import type { BrainView } from './view';

const TICK_MS = 16;
const TICK_MAX_MS = 100;
const NOTE_SHOWN_MS = 2600;
const READOUT_MS = 500;
const LOST_TEXT = 'The picture is gone for a moment. It comes back by itself. If it does not, close this tab and open it again.';

const colourOf = (name: string): number => Math.max(0, [CLAUDE, CODEX].indexOf(name));

const perform = (view: BrainView, act: Act): void => {
  switch (act.kind) {
    case 'event':
      view.push(act.event);
      return;
    case 'clients':
      view.setClients(act.names);
      return;
    case 'graph':
      view.setGraph(buildGraph(act.vault));
  }
};

const start = (host: HTMLElement, notice: HTMLElement): void => {
  const say = (text: string): void => {
    notice.textContent = text;
    notice.hidden = false;
  };
  window.addEventListener('error', (event) => say(event.message));
  const vault = sampleVault(readSize(window.location.search));
  let hideAt = Number.POSITIVE_INFINITY;
  let measuring = false;
  let measuredAt = 0;
  const view = createBrainView({
    host,
    graph: buildGraph(vault),
    colourOf,
    shownName: (name) => name,
    onOpen: (id) => {
      measuring = false;
      say(id);
      hideAt = performance.now() + NOTE_SHOWN_MS;
    },
    onFault: say,
    onContextLost: (lost) => {
      measuring = false;
      hideAt = Number.POSITIVE_INFINITY;
      if (lost) say(LOST_TEXT);
      else notice.hidden = true;
    },
  });
  let loop = 0;
  let beats: readonly Beat[] = sessionFor(vault, loop);
  let next = 0;
  let playhead = 0;
  let last = performance.now();

  const tick = (): void => {
    const now = performance.now();
    if (!document.hidden) playhead += Math.min(TICK_MAX_MS, now - last);
    last = now;
    if (measuring && now - measuredAt >= READOUT_MS) {
      measuredAt = now;
      say(view.readout());
    }
    if (now > hideAt) {
      notice.hidden = true;
      hideAt = Number.POSITIVE_INFINITY;
    }
    for (let beat = beats[next]; beat !== undefined && beat.at <= playhead; beat = beats[next]) {
      perform(view, beat.act);
      next += 1;
    }
    if (playhead < LOOP_MS) return;
    loop += 1;
    beats = sessionFor(vault, loop);
    next = 0;
    playhead = 0;
  };

  const ticking = window.setInterval(tick, TICK_MS);
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    window.clearInterval(ticking);
    view.dispose();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'd' || event.repeat) return;
    measuring = !measuring;
    measuredAt = 0;
    hideAt = Number.POSITIVE_INFINITY;
    notice.hidden = !measuring;
  });
};

const host = document.getElementById('brain');
const notice = document.getElementById('notice');
if (host !== null && notice !== null) start(host, notice);
