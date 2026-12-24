import { basename, dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { bundleProblems } from '../../scripts/check-bundles.mjs';
import type { BundleRecord } from '../../scripts/check-bundles.mjs';

const MAIN = 'dist/main.meta.json';
const LAUNCHER = 'dist/launcher.meta.json';
const PINNED = '0.188.0';
const PNPM_THREE = 'node_modules/.pnpm/three@0.188.0/node_modules/three/build/three.module.js';

const holding = (...inputs: readonly string[]): BundleRecord => ({
  inputs: Object.fromEntries(['src/plugin/main.ts', ...inputs].map((input) => [input, { imports: [] }])),
  outputs: {},
});

const importing = (module: string): BundleRecord => ({ inputs: { 'src/a.ts': { imports: [{ path: module, external: true }] } }, outputs: {} });

const outside = (metaPath: string, input: string): string => `${metaPath}: bundled input outside src/: ${input}`;

const THREE_FILES = [PNPM_THREE, 'node_modules/.pnpm/three@0.188.0/node_modules/three/examples/jsm/postprocessing/Pass.js'];

const OTHER_FILES = [
  'node_modules/three/build/three.module.js',
  'node_modules/.pnpm/three@0.188.0_patch_hash=abcdef/node_modules/three/build/three.module.js',
  'node_modules/.pnpm/three@0.188.0(peer@1.0.0)/node_modules/three/build/three.module.js',
  'node_modules/.pnpm/three@0.188.01/node_modules/three/build/three.module.js',
  'node_modules/.pnpm/three@0x188.0/node_modules/three/build/three.module.js',
  'node_modules/.pnpm/three@file+vendor+anything/node_modules/three/index.js',
  'node_modules/.pnpm/three@https+++example.invalid+three.tgz/node_modules/three/index.js',
  'node_modules/.pnpm/three@0.1.0/node_modules/three/index.js',
  'node_modules/.pnpm/three@0.188.0/node_modules/three/node_modules/other/index.js',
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
    expect(bundleProblems(MAIN, holding(input), PINNED)).toEqual([]);
  });

  it.each(THREE_FILES)('may not be %s in launcher', (input) => {
    expect(bundleProblems(LAUNCHER, holding(input), PINNED)).toEqual([outside(LAUNCHER, input)]);
  });

  it.each(OTHER_FILES)('may not be %s in main', (input) => {
    expect(bundleProblems(MAIN, holding(input), PINNED)).toEqual([outside(MAIN, input)]);
  });

  it.each(['src/brain/harness.ts', 'src/brain/sample.ts'])('may not be %s in main, which only the demo page needs', (input) => {
    expect(bundleProblems(MAIN, holding(input), PINNED)).toEqual([`${MAIN}: holds ${input}, which belongs to the demo page`]);
  });

  it('may be the rest of the brain in main', () => {
    expect(bundleProblems(MAIN, holding('src/brain/view.ts', 'src/brain/scene.ts'), PINNED)).toEqual([]);
  });
});

describe('the version of three', () => {
  it.each(['0.187.0', '^0.188.0', undefined])('is refused in main when package.json names %s', (pinned) => {
    expect(bundleProblems(MAIN, holding(PNPM_THREE), pinned)).toEqual([outside(MAIN, PNPM_THREE)]);
  });
});

describe('a file that imports three', () => {
  const bundled = async (sourcefile: string, contents: string): Promise<BundleRecord> => {
    const resolveDir = resolve(dirname(sourcefile));
    const { metafile } = await build({ stdin: { contents, resolveDir, sourcefile: basename(sourcefile), loader: 'ts' }, bundle: true, format: 'cjs', platform: 'node', metafile: true, write: false, logLevel: 'silent' });
    return metafile;
  };

  const SPELLINGS = [
    "import { Vector3 } from /* c */ 'three';\nexport const length = new Vector3(1, 2, 2).length();\n",
    "import { Vector3 } from '../../node_modules/three/build/three.module.js';\nexport const length = new Vector3(1, 2, 2).length();\n",
  ];

  it.each(SPELLINGS)('is a problem under src/plugin/: %s', async (contents) => {
    expect(bundleProblems(MAIN, await bundled('src/plugin/x.ts', contents), PINNED)).toEqual([`${MAIN}: src/plugin/x.ts imports three, which only src/brain/ may`]);
  });

  it.each(SPELLINGS)('is none under src/brain/: %s', async (contents) => {
    expect(bundleProblems(MAIN, await bundled('src/brain/x.ts', contents), PINNED)).toEqual([]);
  });

  it('is named once however many files of three it imports', () => {
    const second = PNPM_THREE.replace('three.module', 'three.core');
    const meta: BundleRecord = { inputs: { 'src/brainless.ts': { imports: [{ path: PNPM_THREE }, { path: second }] }, [PNPM_THREE]: { imports: [{ path: second }] }, [second]: { imports: [] } }, outputs: {} };
    expect(bundleProblems(MAIN, meta, PINNED)).toEqual([`${MAIN}: src/brainless.ts imports three, which only src/brain/ may`]);
  });
});

describe('the imports of a bundle', () => {
  it('are held to the list of that bundle', () => {
    expect(bundleProblems(MAIN, importing('obsidian'), PINNED)).toEqual([]);
    expect(bundleProblems(MAIN, importing('node:fs'), PINNED)).toEqual([]);
    expect(bundleProblems(LAUNCHER, importing('obsidian'), PINNED)).toEqual([`${LAUNCHER}: src/a.ts imports obsidian, which is not on the list`]);
    expect(bundleProblems(MAIN, importing('three'), PINNED)).toEqual([`${MAIN}: src/a.ts imports three, which is not on the list`]);
  });

  it('need a list', () => {
    expect(bundleProblems('dist/other.meta.json', holding(), PINNED)).toEqual(['dist/other.meta.json: no import list for bundle other']);
  });
});
