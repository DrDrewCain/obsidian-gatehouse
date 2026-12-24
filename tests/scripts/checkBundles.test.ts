import { describe, expect, it } from 'vitest';
import { bundleProblems } from '../../scripts/check-bundles.mjs';
import type { BundleRecord } from '../../scripts/check-bundles.mjs';

const MAIN = 'dist/main.meta.json';
const LAUNCHER = 'dist/launcher.meta.json';
const PNPM_THREE = 'node_modules/.pnpm/three@0.188.0/node_modules/three/build/three.module.js';

const holding = (...inputs: readonly string[]): BundleRecord => ({
  inputs: Object.fromEntries(['src/plugin/main.ts', ...inputs].map((input) => [input, { imports: [] }])),
  outputs: {},
});

const importing = (module: string): BundleRecord => ({ inputs: { 'src/a.ts': { imports: [{ path: module, external: true }] } }, outputs: {} });

const outside = (metaPath: string, input: string): string => `${metaPath}: bundled input outside src/: ${input}`;

const THREE_FILES = [PNPM_THREE, 'node_modules/.pnpm/three@0.188.0/node_modules/three/examples/jsm/postprocessing/Pass.js', 'node_modules/three/build/three.module.js'];

const OTHER_FILES = [
  'node_modules/other/index.js',
  'node_modules/three-extras/index.js',
  'node_modules/@other/three/index.js',
  'node_modules/.pnpm/notthree@1.0.0/node_modules/notthree/index.js',
  'node_modules/.pnpm/notthree@1.0.0/node_modules/three/index.js',
  'node_modules/.pnpm/three-extras@1.0.0/node_modules/three-extras/index.js',
  'node_modules/three/node_modules/other/index.js',
  'vendor/node_modules/three/index.js',
  'dev/three/index.js',
];

describe('the files in a bundle', () => {
  it.each(THREE_FILES)('may be %s in main', (input) => {
    expect(bundleProblems(MAIN, holding(input))).toEqual([]);
  });

  it.each(THREE_FILES)('may not be %s in launcher', (input) => {
    expect(bundleProblems(LAUNCHER, holding(input))).toEqual([outside(LAUNCHER, input)]);
  });

  it.each(OTHER_FILES)('may not be %s in main', (input) => {
    expect(bundleProblems(MAIN, holding(input))).toEqual([outside(MAIN, input)]);
  });

  it.each(['src/brain/harness.ts', 'src/brain/sample.ts'])('may not be %s in main, which only the demo page needs', (input) => {
    expect(bundleProblems(MAIN, holding(input))).toEqual([`${MAIN}: holds ${input}, which belongs to the demo page`]);
  });

  it('may be the rest of the brain in main', () => {
    expect(bundleProblems(MAIN, holding('src/brain/view.ts', 'src/brain/scene.ts'))).toEqual([]);
  });
});

describe('the imports of a bundle', () => {
  it('are held to the list of that bundle', () => {
    expect(bundleProblems(MAIN, importing('obsidian'))).toEqual([]);
    expect(bundleProblems(MAIN, importing('node:fs'))).toEqual([]);
    expect(bundleProblems(LAUNCHER, importing('obsidian'))).toEqual([`${LAUNCHER}: src/a.ts imports obsidian, which is not on the list`]);
    expect(bundleProblems(MAIN, importing('three'))).toEqual([`${MAIN}: src/a.ts imports three, which is not on the list`]);
  });

  it('need a list', () => {
    expect(bundleProblems('dist/other.meta.json', holding())).toEqual(['dist/other.meta.json: no import list for bundle other']);
  });
});
