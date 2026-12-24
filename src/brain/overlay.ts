import type { AgentFrame, Pool } from './activity';
import { agentHue } from './look';
import type { ScreenSpot } from './scene';

export type Overlay = {
  readonly showAgents: (agents: Pool<AgentFrame>) => void;
  readonly showLabel: (text: string | null, spot: Readonly<ScreenSpot> | null) => void;
  readonly dispose: () => void;
};

type Row = { readonly root: HTMLElement; opacity: string };

const TEXT = 'var(--brain-text, #dfe5f2)';
const SURFACE = 'var(--brain-surface, rgba(10, 14, 24, 0.78))';
const EDGE = 'var(--brain-edge, rgba(190, 205, 240, 0.16))';
const FONT = 'var(--brain-font, system-ui, -apple-system, "Segoe UI", sans-serif)';

const box = (style: Partial<CSSStyleDeclaration>): HTMLElement => {
  const element = document.createElement('div');
  Object.assign(element.style, style);
  return element;
};

const createRow = ({ name, colour }: AgentFrame, shownName: (name: string) => string): Row => {
  const root = box({ display: 'flex', alignItems: 'center', gap: '9px', opacity: '0' });
  const hue = agentHue(colour);
  const dot = box({ width: '8px', height: '8px', borderRadius: '50%', flex: 'none', background: hue, boxShadow: `0 0 10px ${hue}` });
  const text = box({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
  text.textContent = shownName(name);
  root.append(dot, text);
  return { root, opacity: '0' };
};

export const createOverlay = (host: HTMLElement, shownName: (name: string) => string): Overlay => {
  const legend = box({
    position: 'absolute', left: '22px', bottom: '20px', display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '40%',
    color: TEXT, font: `500 13px/1.3 ${FONT}`, pointerEvents: 'none',
  });
  const label = box({
    position: 'absolute', left: '0', top: '0', padding: '5px 10px', borderRadius: '7px', maxWidth: '320px', overflow: 'hidden',
    textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: TEXT, background: SURFACE, border: `1px solid ${EDGE}`,
    font: `500 12.5px/1.35 ${FONT}`, opacity: '0', transition: 'opacity 160ms ease', pointerEvents: 'none', willChange: 'transform',
  });
  host.append(legend, label);
  const rows = new Map<string, Row>();
  let shown: string | null = null;

  const rowFor = (agent: AgentFrame): Row => {
    const kept = rows.get(agent.name);
    if (kept !== undefined) return kept;
    const made = createRow(agent, shownName);
    rows.set(agent.name, made);
    legend.append(made.root);
    return made;
  };

  const isPresent = (name: string, agents: Pool<AgentFrame>): boolean => {
    for (let index = 0; index < agents.count; index += 1) {
      if (agents.items[index]?.name === name) return true;
    }
    return false;
  };

  const showAgents = (agents: Pool<AgentFrame>): void => {
    for (let index = 0; index < agents.count; index += 1) {
      const agent = agents.items[index];
      if (agent === undefined) continue;
      const row = rowFor(agent);
      const opacity = (agent.presence * (0.62 + 0.38 * agent.heat)).toFixed(2);
      if (row.opacity === opacity) continue;
      row.opacity = opacity;
      row.root.style.opacity = opacity;
    }
    for (const [name, row] of rows) {
      if (isPresent(name, agents)) continue;
      row.root.remove();
      rows.delete(name);
    }
  };

  const showLabel = (text: string | null, spot: Readonly<ScreenSpot> | null): void => {
    const seen = text !== null && spot !== null && spot.visible;
    if (!seen) {
      if (shown !== null) label.style.opacity = '0';
      shown = null;
      return;
    }
    if (shown !== text) {
      label.textContent = shownName(text);
      label.style.opacity = '1';
      shown = text;
    }
    const left = Math.min(Math.max(spot.x + 16, 8), Math.max(8, host.clientWidth - label.offsetWidth - 8));
    const top = Math.min(Math.max(spot.y - label.offsetHeight - 12, 8), Math.max(8, host.clientHeight - label.offsetHeight - 8));
    label.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
  };

  return {
    showAgents,
    showLabel,
    dispose: () => {
      legend.remove();
      label.remove();
      rows.clear();
    },
  };
};
