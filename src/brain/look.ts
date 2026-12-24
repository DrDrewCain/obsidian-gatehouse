import { Color } from 'three';
import { PERSON_COLOUR, REFUSAL_COLOUR } from './activity';

const GROUP_HUES = ['#7f9be0', '#5fb3ad', '#c9a36f', '#a98bd0', '#86b07c', '#c98593', '#6fa9cf', '#b7ab86'] as const;
const LESSON_HUE = '#e6dcc0';
const AGENT_HUES = ['#ff9d3c', '#2fd0ff', '#b77bff', '#8fe04a', '#ff74c4', '#ffe04d', '#4de0b0', '#7d9bff'] as const;
const PERSON_HUE = '#e4e9f5';
const REFUSAL_HUE = '#ff2b2b';

export const DEFAULT_BACKGROUND = '#05070d';

const wrap = (index: number, length: number): number => ((Math.trunc(index) % length) + length) % length;

export const agentHue = (index: number): string => AGENT_HUES[wrap(index, AGENT_HUES.length)] ?? AGENT_HUES[0];

const AGENT_COLOURS = AGENT_HUES.map((hue) => new Color(hue));
const PERSON_LIGHT = new Color(PERSON_HUE);
const REFUSAL_LIGHT = new Color(REFUSAL_HUE);

export const lightOf = (colour: number): Color => {
  if (colour === PERSON_COLOUR) return PERSON_LIGHT;
  if (colour === REFUSAL_COLOUR) return REFUSAL_LIGHT;
  return AGENT_COLOURS[wrap(colour, AGENT_COLOURS.length)] ?? PERSON_LIGHT;
};

export const groupColour = (index: number): Color => new Color(GROUP_HUES[wrap(index, GROUP_HUES.length)] ?? GROUP_HUES[0]);

export const lessonColour = (): Color => new Color(LESSON_HUE);
