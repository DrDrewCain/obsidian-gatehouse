import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agentHue } from '../../src/brain/look';

const COLOUR_COUNT = 8;
const styles = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');

const ruleOf = (selector: string): string | undefined => {
  const start = `\n${selector} {\n`;
  const at = styles.indexOf(start);
  if (at === -1) return undefined;
  return styles.slice(at + start.length, styles.indexOf('}', at)).trim();
};

describe('the colours of the clients in styles.css', () => {
  it.each(Array.from({ length: COLOUR_COUNT }, (_, index) => index))('colour %i is the one the brain gives that agent', (index) => {
    expect(ruleOf(`.gatehouse-colour-${index}`)).toBe(`background-color: ${agentHue(index)};`);
  });

  it('are as many as the brain has', () => {
    expect(agentHue(COLOUR_COUNT)).toBe(agentHue(0));
    expect(new Set(Array.from({ length: COLOUR_COUNT }, (_, index) => agentHue(index))).size).toBe(COLOUR_COUNT);
    expect(ruleOf(`.gatehouse-colour-${COLOUR_COUNT}`)).toBeUndefined();
  });

  it('stand in a dot with a thin ring in the border colour of the theme', () => {
    expect(ruleOf('.gatehouse-dot')).toContain('box-shadow: 0 0 0 1px var(--background-modifier-border);');
  });
});

describe('what Gatehouse itself says in the adopt dialog', () => {
  it('is in the normal colour at the normal size, and does not scroll', () => {
    const rule = ruleOf('.gatehouse-own');
    expect(rule).toContain('color: var(--text-normal);');
    expect(rule).toContain('font-size: var(--font-ui-medium);');
    expect(rule).not.toMatch(/overflow-y|max-height/u);
  });
});

describe('the line about lost graphics', () => {
  it('is light on the dark stage and lets the pointer through', () => {
    const rule = ruleOf('.gatehouse-brain-lost');
    expect(rule).toContain('background-color: #05070d;');
    expect(rule).toContain('color: #dfe5f2;');
    expect(rule).toContain('pointer-events: none;');
  });
});
