import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { seedVault } from '../../dev/seed-vault.mjs';
import { sampleVault } from '../../src/brain/sample';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const newFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'gh-seed-'));
  folders.push(folder);
  return folder;
};

const write = (folder: string, path: string, text = 'mine'): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};

const filesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1));

const MARKER = '.gatehouse-sample-vault';
const NOT_OURS = 'The folder is not empty, and this script did not make it.';

const seededFolder = (): string => {
  const folder = newFolder();
  write(folder, MARKER);
  return folder;
};

const sample = sampleVault();
const noteIds = sample.nodes.flatMap(({ kind, id }) => (kind === 'note' ? [id] : []));
const known = new Set(noteIds);
const noteLinks = sample.links.filter(({ from, to }) => known.has(from) && known.has(to));

describe('seedVault', () => {
  it('writes the notes of the sample with their links, and an empty lessons folder', async () => {
    const folder = join(newFolder(), 'new');
    expect(await seedVault(folder, sample)).toEqual({ refusal: null, written: noteIds.length, kept: 0 });
    expect(new Set(filesIn(folder))).toEqual(new Set([...known, MARKER]));
    expect(readdirSync(join(folder, 'Lessons'))).toEqual([]);
    const written = noteIds.flatMap((from) =>
      [...readFileSync(join(folder, from), 'utf8').matchAll(/\[\[([^\]|]+)\|[^\]]+\]\]/gu)].map(([, to]) => `${from} > ${to ?? ''}.md`));
    expect(new Set(written)).toEqual(new Set(noteLinks.map(({ from, to }) => `${from} > ${to}`)));
  });

  it('holds the notes that the demo session reads', () => {
    expect([known.has('Projects/Harbour, plan.md'), known.has('Projects/Harbour, decisions.md')]).toEqual([true, true]);
  });

  it('takes an empty folder, and takes it again once it is seeded', async () => {
    const folder = newFolder();
    const small = { nodes: sample.nodes.filter(({ kind }) => kind === 'note').slice(0, 2), links: [] };
    expect(await seedVault(folder, small)).toEqual({ refusal: null, written: 2, kept: 0 });
    write(folder, 'my own.md');
    expect(await seedVault(folder, small)).toEqual({ refusal: null, written: 0, kept: 2 });
  });

  it.each([
    { name: 'a vault opened on a phone only', files: ['.obsidian/app.json', '.obsidian/workspace-mobile.json', 'Journal/a.md'] },
    { name: 'a vault synced to this machine without its workspace', files: ['.obsidian/app.json', '.obsidian/community-plugins.json', 'Journal/a.md'] },
    { name: 'a vault whose settings folder has another name', files: ['.config/workspace.json', 'Journal/a.md'] },
    { name: 'a folder with one file', files: ['a.txt'] },
    { name: 'a folder where the marker is a folder', files: [`${MARKER}/a.txt`] },
  ])('refuses $name', async ({ files }) => {
    const folder = newFolder();
    for (const file of files) write(folder, file);
    expect(await seedVault(folder, sample)).toEqual({ refusal: NOT_OURS });
    expect(new Set(filesIn(folder))).toEqual(new Set(files));
    expect(existsSync(join(folder, 'Lessons'))).toBe(false);
  });

  it('never writes over a file that exists', async () => {
    const folder = seededFolder();
    write(folder, 'Projects/Harbour, plan.md');
    write(folder, 'other.txt');
    expect(await seedVault(folder, sample)).toEqual({ refusal: null, written: noteIds.length - 1, kept: 1 });
    expect(readFileSync(join(folder, 'Projects/Harbour, plan.md'), 'utf8')).toBe('mine');
    expect(readFileSync(join(folder, 'other.txt'), 'utf8')).toBe('mine');
  });

  it('takes a folder with 20 notes and refuses one with 21, in any folder and any case', async () => {
    const folder = seededFolder();
    for (let index = 0; index < 19; index += 1) write(folder, `Deep/er/${index}.md`);
    write(folder, 'LAST.MD');
    expect(await seedVault(folder, sample)).toMatchObject({ refusal: null });
    const full = newFolder();
    for (let index = 0; index < 20; index += 1) write(full, `Deep/er/${index}.md`);
    write(full, 'LAST.MD');
    const before = filesIn(full);
    expect(await seedVault(full, sample)).toEqual({ refusal: 'The folder holds more than 20 Markdown files.' });
    expect(filesIn(full)).toEqual(before);
  });

  it('refuses a vault that the app has opened', async () => {
    const folder = newFolder();
    write(folder, MARKER);
    write(folder, '.obsidian/workspace.json', '{}');
    expect(await seedVault(folder, sample)).toEqual({ refusal: 'The folder is a vault that the app has opened.' });
    expect(existsSync(join(folder, 'Lessons'))).toBe(false);
  });

  it('takes a vault that holds only the plugin and was never opened', async () => {
    const folder = seededFolder();
    const elsewhere = newFolder();
    write(folder, '.obsidian/community-plugins.json', '["gatehouse"]');
    write(folder, '.obsidian/plugins/gatehouse/manifest.json', '{}');
    symlinkSync(elsewhere, join(folder, '.obsidian/plugins/linked'));
    expect(await seedVault(folder, sample)).toEqual({ refusal: null, written: noteIds.length, kept: 0 });
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('refuses a folder inside a vault', async () => {
    const vault = newFolder();
    write(vault, '.obsidian/app.json', '{}');
    expect(await seedVault(join(vault, 'new', 'deep'), sample)).toEqual({ refusal: 'The folder is inside a vault.' });
    expect(existsSync(join(vault, 'new'))).toBe(false);
  });

  it('refuses a folder that holds a link, which could lead into a vault', async () => {
    const folder = newFolder();
    const elsewhere = newFolder();
    symlinkSync(elsewhere, join(folder, 'Projects'));
    expect(await seedVault(folder, sample)).toEqual({ refusal: 'The folder holds a link to another place.' });
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});
