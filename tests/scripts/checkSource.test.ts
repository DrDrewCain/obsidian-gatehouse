import { describe, expect, it } from 'vitest';
import { sourceProblems } from '../../scripts/check-source.mjs';

const IMPORTS = [
  "import { Scene } from 'three';",
  'import { Scene } from "three";',
  "import type { Scene } from 'three';",
  "import {\n  Scene,\n} from\n  'three';",
  "import 'three';",
  "export * from 'three';",
  "import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';",
  "export const load = () => import('three');",
  "export const load = () => import(`three/webgpu`);",
  "const three = require('three');",
];

describe('three.js in the source check', () => {
  it.each(IMPORTS)('is refused outside src/brain/: %s', (text) => {
    for (const path of ['src/plugin/main.ts', 'src/main.ts', 'src/brainy/scene.ts', 'src/plugin/brain/scene.ts']) {
      expect(sourceProblems(path, text)).toEqual([`${path}: imports three outside src/brain/`]);
    }
  });

  it.each(IMPORTS)('is allowed inside src/brain/: %s', (text) => {
    expect(sourceProblems('src/brain/scene.ts', text)).toEqual([]);
  });

  it.each(["export const count = 'three';", "import { a } from './three';", "import { a } from 'threefold';"])('is not seen in %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toEqual([]);
  });

  it.each(['// @ts-ignore', '/* eslint-disable */', 'declare const loose: string;'])('leaves the older refusals as they were: %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toHaveLength(1);
  });
});
