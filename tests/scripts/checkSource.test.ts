import { describe, expect, it } from 'vitest';
import { sourceProblems } from '../../scripts/check-source.mjs';

const DYNAMIC_THREE_IMPORTS = ["export const load = () => import('three');", 'export const load = () => import(`three/webgpu`);'];

const IMPORTS = [
  "import { Scene } from 'three';",
  'import { Scene } from "three";',
  "import type { Scene } from 'three';",
  "import {\n  Scene,\n} from\n  'three';",
  "import 'three';",
  "export * from 'three';",
  "import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';",
  ...DYNAMIC_THREE_IMPORTS,
  "const three = require('three');",
];

const dynamicProblems = (path: string, text: string): readonly string[] =>
  DYNAMIC_THREE_IMPORTS.includes(text) ? [`${path}: contains a dynamic import`] : [];

describe('three.js in the source check', () => {
  it.each(IMPORTS)('is refused outside src/brain/: %s', (text) => {
    for (const path of ['src/plugin/main.ts', 'src/main.ts', 'src/brainy/scene.ts', 'src/plugin/brain/scene.ts']) {
      expect(sourceProblems(path, text)).toEqual([`${path}: imports three outside src/brain/`, ...dynamicProblems(path, text)]);
    }
  });

  it.each(IMPORTS)('is allowed inside src/brain/: %s', (text) => {
    expect(sourceProblems('src/brain/scene.ts', text)).toEqual(dynamicProblems('src/brain/scene.ts', text));
  });

  it.each(["export const count = 'three';", "import { a } from './three';", "import { a } from 'threefold';"])('is not seen in %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toEqual([]);
  });

  it.each(['// @ts-ignore', '/* eslint-disable */', 'declare const loose: string;'])('leaves the older refusals as they were: %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toHaveLength(1);
  });
});

describe('a dynamic import in the source check', () => {
  it.each(["await import('obsidian');", '(await import (name)).request;', 'const load = () => import\n(name);'])('is refused: %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toEqual(['src/plugin/main.ts: contains a dynamic import']);
  });

  it.each(["import { a } from './a';", "import type { A } from './a';", 'reimport(name);'])('is not seen in %s', (text) => {
    expect(sourceProblems('src/plugin/main.ts', text)).toEqual([]);
  });
});

describe('a socket call in the source check', () => {
  it.each(['createConnection(name);', 'server.listen(name);', 'socket.connect(name);', 'socket.connect ({ port });', 'server.listen();', 'server.listen({ pathname });'])(
    'is refused without { path: %s',
    (text) => {
      expect(sourceProblems('src/transport/server.ts', text)).toEqual(['src/transport/server.ts: gives a socket call something other than { path }']);
    },
  );

  it.each(['createConnection({ path: socketPath });', 'server.listen({ path });', 'socket.connect(\n  { path },\n);', 'disconnect(name);'])('allows %s', (text) => {
    expect(sourceProblems('src/transport/server.ts', text)).toEqual([]);
  });
});

describe('a timer method in the source check', () => {
  it.each(['setTimeout(run, 1).unref();', 'timer.refresh();', 'timer.hasRef ();'])('is refused outside src/launcher/: %s', (text) => {
    for (const path of ['src/transport/server.ts', 'src/launchers/main.ts']) {
      expect(sourceProblems(path, text)).toEqual([`${path}: calls a timer method that Obsidian's timers do not have`]);
    }
  });

  it.each(['setTimeout(run, 1).unref();', 'timer.refresh();', 'timer.hasRef();'])('is allowed inside src/launcher/: %s', (text) => {
    expect(sourceProblems('src/launcher/main.ts', text)).toEqual([]);
  });
});
