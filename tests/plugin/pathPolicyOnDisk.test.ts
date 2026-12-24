import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkPath } from '../../src/core/pathPolicy';
import type { PathPolicyConfig } from '../../src/core/pathPolicy';
import type { RealPathPort } from '../../src/core/ports';
import { createNodeRealPath } from '../../src/plugin/nodeRealPath';
import { err } from '../../src/shared/result';
import { createFakeRealPath } from '../core/fakeRealPath';
import { DEFAULTS, ROWS, RULES, SETUP_DATA, expand, show } from '../core/pathPolicyRows';
import type { Row, Setup, SetupData, SetupPorts } from '../core/pathPolicyRows';

const LINK_SPELLED_BY_CASE_ONLY = '/vault/LINKED';

const volumeIgnoresCase = (): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'gatehouse-probe-'));
  try {
    writeFileSync(join(probe, 'Probe.md'), '');
    return existsSync(join(probe, 'probe.md'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
};

const CASE_IGNORED = volumeIgnoresCase();

const FAKE_PORTS: SetupPorts = {
  fixture: createFakeRealPath(SETUP_DATA.fixture),
  aliases: createFakeRealPath(SETUP_DATA.aliases),
  stored: createFakeRealPath(SETUP_DATA.stored),
};

const linkKeys = (data: SetupData): ReadonlySet<string> => new Set(Object.keys(data.links));

const leadingParts = (path: string): readonly string[] => {
  const segments = path.normalize('NFC').split('/');
  return segments.map((_segment, index) => segments.slice(0, index + 1).join('/'));
};

const goesThroughLink = (row: Row, data: SetupData): boolean => {
  const keys = linkKeys(data);
  return row.inputs.some((input) => typeof input === 'string' && leadingParts(input).some((part) => keys.has(`${data.root}/${part}`)));
};

const namesCaseOnlyLink = (row: Row): boolean => JSON.stringify(row).includes('LINKED');

const runsOnDisk = (row: Row): boolean => {
  const setup = row.setup ?? 'fixture';
  if (CASE_IGNORED && namesCaseOnlyLink(row)) return false;
  if (setup === 'aliases') return true;
  return setup === 'fixture' && goesThroughLink(row, SETUP_DATA.fixture);
};

const DISK_ROWS = ROWS.filter(runsOnDisk);

const keptLinks = (data: SetupData): readonly (readonly [string, string])[] =>
  Object.entries(data.links).filter(([key]) => !(CASE_IGNORED && key === LINK_SPELLED_BY_CASE_ONLY));

const writeFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
};

const buildOnDisk = (area: string, data: SetupData): RealPathPort => {
  for (const file of data.files) writeFile(`${area}${file}`);
  for (const [key, target] of keptLinks(data)) {
    mkdirSync(dirname(`${area}${key}`), { recursive: true });
    symlinkSync(`${area}${target}`, `${area}${key}`);
  }
  const vaultBase = `${area}${data.root}`;
  return createNodeRealPath(vaultBase, (vaultPath) => `${vaultBase}/${vaultPath}`);
};

const areas: string[] = [];
const onDisk = new Map<Setup | 'hiddenLink', RealPathPort>();

const HIDDEN_LINK: SetupData = {
  root: '/vault',
  files: ['/vault/Notes/guide.md', '/vault/Notes/plain.md'],
  links: { '/vault/.claude/CLAUDE.md': '/vault/Notes/guide.md' },
};

beforeAll(() => {
  const build = (name: Setup | 'hiddenLink', data: SetupData): void => {
    const area = mkdtempSync(join(tmpdir(), 'gatehouse-policy-'));
    areas.push(area);
    onDisk.set(name, buildOnDisk(area, data));
  };
  build('fixture', SETUP_DATA.fixture);
  build('aliases', SETUP_DATA.aliases);
  build('hiddenLink', HIDDEN_LINK);
});

afterAll(() => {
  for (const area of areas) rmSync(area, { recursive: true, force: true });
});

const portOnDisk = (name: Setup | 'hiddenLink'): RealPathPort => {
  const port = onDisk.get(name);
  if (port === undefined) throw new Error('The set-up was not built on disk.');
  return port;
};

const DISK_CASES = DISK_ROWS.flatMap((row) => expand(FAKE_PORTS)(row).map((testCase) => ({ ...testCase, setup: row.setup ?? 'fixture' })));

describe('checkPath over a real file system', () => {
  it('runs rows of both set-ups', () => {
    expect(DISK_ROWS.some((row) => row.setup === undefined)).toBe(true);
    expect(DISK_ROWS.some((row) => row.setup === 'aliases')).toBe(true);
  });

  for (const { title, input, purpose, config, port, expected, setup } of DISK_CASES) {
    it(title, () => {
      expect(checkPath(input, purpose, config, port)).toStrictEqual(expected);
      expect(checkPath(input, purpose, config, portOnDisk(setup))).toStrictEqual(expected);
    });
  }

  it('refuses a write to the note that a link in a hidden folder gives a protected name: .claude/CLAUDE.md leads to Notes/guide.md', () => {
    const port = portOnDisk('hiddenLink');
    expect(checkPath('Notes/guide.md', 'write', DEFAULTS, port)).toStrictEqual(err(RULES.protected));
    expect(checkPath('Notes/plain.md', 'write', DEFAULTS, port)).toStrictEqual({ ok: true, value: 'Notes/plain.md' });
  });

  if (CASE_IGNORED) {
    const LINKED_ONLY: PathPolicyConfig = { ...DEFAULTS, readableLinkedFolders: ['Linked'] };

    it(`refuses to read LINKED/c.md with readableLinkedFolders ${show(['Linked'])}, although the volume finds the same folder under that spelling`, () => {
      const port = portOnDisk('fixture');
      const location = port.locate(`${port.vaultRoot}/LINKED/c.md`);
      expect(location.kind).toBe('real');
      expect(checkPath('LINKED/c.md', 'read', LINKED_ONLY, port)).toStrictEqual(err(RULES.outside));
    });

    it('refuses to write notes/GUIDE.md when AGENTS.md is a link to Notes/guide.md, because both real paths come back in the stored spelling', () => {
      expect(checkPath('notes/GUIDE.md', 'write', DEFAULTS, portOnDisk('aliases'))).toStrictEqual(err(RULES.protected));
    });
  }
});
