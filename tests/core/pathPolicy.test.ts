import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTECTED_NAMES, READ_EXTENSIONS, WRITE_EXTENSIONS, checkPath, normalizeVaultPath } from '../../src/core/pathPolicy';
import type { PathPolicyConfig, PathPurpose } from '../../src/core/pathPolicy';
import type { RealLocation, RealPathPort } from '../../src/core/ports';
import { LIMITS } from '../../src/shared/protocol';
import type { BridgeError } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { createFakeRealPath } from './fakeRealPath';
import { DEFAULTS, EVERY_PURPOSE, ROWS, RULES, SETUP_DATA, expand, show } from './pathPolicyRows';
import type { SetupPorts } from './pathPolicyRows';

const fs = createFakeRealPath(SETUP_DATA.fixture);
const aliases = createFakeRealPath(SETUP_DATA.aliases);
const stored = createFakeRealPath(SETUP_DATA.stored);
const SETUPS: SetupPorts = { fixture: fs, aliases, stored };

const CASES = ROWS.flatMap(expand(SETUPS));

type Recording = { readonly port: RealPathPort; readonly asked: string[]; readonly listings: (readonly string[])[] };

const recordingPort = (port: RealPathPort): Recording => {
  const asked: string[] = [];
  const listings: (readonly string[])[] = [];
  const locate = (absolutePath: string): RealLocation => {
    asked.push(absolutePath);
    return port.locate(absolutePath);
  };
  const listedPaths = (): readonly string[] => {
    const listed = port.listedPaths();
    listings.push(listed);
    return listed;
  };
  return { port: { vaultRoot: port.vaultRoot, locate, listedPaths }, asked, listings };
};

const listingNothing = (port: RealPathPort): RealPathPort => ({ ...port, listedPaths: () => [] });

describe('createFakeRealPath', () => {
  it.each([
    { name: 'a file', path: '/vault/Notes/a.md', expected: { kind: 'real', path: '/vault/Notes/a.md' } },
    { name: 'a folder', path: '/vault/Notes/Sub', expected: { kind: 'real', path: '/vault/Notes/Sub' } },
    { name: 'the root', path: '/vault', expected: { kind: 'real', path: '/vault' } },
    { name: 'a file through a link to outside', path: '/vault/Linked/c.md', expected: { kind: 'real', path: '/outside/linked/c.md' } },
    { name: 'a link to the root', path: '/vault/Notes/root.md', expected: { kind: 'real', path: '/vault' } },
    { name: 'a missing file', path: '/vault/Notes/new.md', expected: { kind: 'absent' } },
    { name: 'a missing file under a dangling link', path: '/vault/Notes/gonedir/new.md', expected: { kind: 'absent' } },
    { name: 'a link whose target file is missing', path: '/vault/Notes/gone.md', expected: { kind: 'unresolved' } },
    { name: 'a link whose target folder is missing', path: '/vault/Notes/gonedir', expected: { kind: 'unresolved' } },
    { name: 'a link outside whose target is missing', path: '/vault/Linked/dead.md', expected: { kind: 'unresolved' } },
    { name: 'a loop of links', path: '/vault/Notes/loop', expected: { kind: 'unresolved' } },
    { name: 'a path through a loop of links', path: '/vault/Notes/loop/x.md', expected: { kind: 'unresolved' } },
  ])('locates $name as $expected.kind', ({ path, expected }) => {
    expect(fs.locate(path)).toStrictEqual(expected);
  });

  it('gives the root as the vault root', () => {
    expect(fs.vaultRoot).toBe('/vault');
  });

  it('lists every file, link and folder under the root once, relative to the root', () => {
    const port = createFakeRealPath({
      root: '/v',
      files: ['/v/a.md', '/v/d/e/f.md', '/x/out.md'],
      links: { '/v/l.md': '/v/a.md', '/v/d/gone.md': '/v/none.md', '/v/k': '/x', '/x/in': '/v/d' },
    });
    expect([...port.listedPaths()].sort()).toStrictEqual(['a.md', 'd', 'd/e', 'd/e/f.md', 'd/gone.md', 'k', 'l.md']);
  });

  it('lists the links of the fixture, but nothing behind a link and nothing outside the root', () => {
    const listed = fs.listedPaths();
    expect(listed).toEqual(expect.arrayContaining(['AGENTS.md', 'Notes/CLAUDE.md', 'Linked', 'Notes/gone.md']));
    expect(listed).not.toContain('Linked/c.md');
    expect(listed.filter((path) => path.includes('old') && path !== 'Notes/old')).toStrictEqual([]);
    expect(listed.filter((path) => path.startsWith('/'))).toStrictEqual([]);
  });

  it('throws for a root that ends with a slash', () => {
    expect(() => createFakeRealPath({ root: '/v/', files: [], links: {} })).toThrow(new Error('The root of a fake real path must not end with a slash.'));
  });

  it.each(Object.entries(SETUPS).map(([name, port]) => ({ name, port })))('locates every path that the $name set-up lists', ({ port }) => {
    const absent = port.listedPaths().filter((listed) => port.locate(`${port.vaultRoot}/${listed}`).kind === 'absent');
    expect(absent).toStrictEqual([]);
  });

  it.each(['/vault/Team', '/vault/Old', '/vault/Journal'])('locates %s, a folder above a link, as a real path', (path) => {
    expect(aliases.locate(path)).toStrictEqual({ kind: 'real', path });
  });
});

describe('path policy constants', () => {
  it('lists the read and write extensions and the default protected names', () => {
    expect(READ_EXTENSIONS).toStrictEqual(['md', 'canvas', 'base']);
    expect(WRITE_EXTENSIONS).toStrictEqual(['md']);
    expect(DEFAULT_PROTECTED_NAMES).toStrictEqual(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
  });
});

describe('checkPath', () => {
  for (const { title, input, purpose, config, port, expected } of CASES) {
    it(title, () => {
      expect(checkPath(input, purpose, config, port)).toStrictEqual(expected);
    });
  }

  it('measures the U+0958 path as 255 bytes as sent and 507 after normalising', () => {
    const path = '\u0958'.repeat(84) + '.md';
    expect(Buffer.byteLength(path, 'utf8')).toBe(LIMITS.maxSegmentBytes);
    expect(Buffer.byteLength(path.normalize('NFC'), 'utf8')).toBe(507);
  });

  it('refuses a path that grows past the length limit only when normalised', () => {
    const path = Array.from({ length: 13 }, () => '\u0958'.repeat(40)).join('/');
    expect(path.length).toBeLessThanOrEqual(LIMITS.maxPathLength);
    expect(path.normalize('NFC').length).toBeGreaterThan(LIMITS.maxPathLength);
    expect(Math.max(...path.normalize('NFC').split('/').map((segment) => Buffer.byteLength(segment, 'utf8')))).toBeLessThanOrEqual(
      LIMITS.maxSegmentBytes,
    );
    expect(checkPath(path, 'folder', DEFAULTS, fs)).toStrictEqual(err(RULES.shape));
  });

  it('never puts an absolute path in a refusal message', () => {
    const messages = CASES.map(({ input, purpose, config, port }) => checkPath(input, purpose, config, port)).flatMap((result) =>
      result.ok ? [] : [result.error.message],
    );
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.filter((message) => message.includes('/vault') || message.includes('/outside'))).toStrictEqual([]);
  });

  it('never repeats the request in a refusal message', () => {
    const result = checkPath('Notes/zzz-marker.txt', 'read', DEFAULTS, fs);
    expect(result).toStrictEqual(err(RULES.notReadable));
    expect(JSON.stringify(result)).not.toContain('zzz-marker');
  });

  it('asks about the whole target, then each shorter leading part, and never about the root', () => {
    const recording = recordingPort(listingNothing(fs));
    expect(checkPath('Deep/Er/new.md', 'create', DEFAULTS, recording.port)).toStrictEqual(ok('Deep/Er/new.md'));
    expect(recording.asked).toStrictEqual(['/vault/Deep/Er/new.md', '/vault/Deep/Er', '/vault/Deep']);
  });

  it('stops asking at the first leading part that is not absent', () => {
    const recording = recordingPort(listingNothing(fs));
    expect(checkPath('Notes/Deep/new.md', 'create', DEFAULTS, recording.port)).toStrictEqual(ok('Notes/Deep/new.md'));
    expect(recording.asked).toStrictEqual(['/vault/Notes/Deep/new.md', '/vault/Notes/Deep', '/vault/Notes']);
  });

  it('asks about the linked folder in the spelling of the request, not of the entry', () => {
    const recording = recordingPort(listingNothing(fs));
    const config = { ...DEFAULTS, readableLinkedFolders: ['/Cafe\u0301/'] };
    expect(checkPath('Caf\u00e9/c.md', 'read', config, recording.port)).toStrictEqual(ok('Caf\u00e9/c.md'));
    expect(recording.asked).toStrictEqual(['/vault/Caf\u00e9/c.md', '/vault/Caf\u00e9']);
  });

  it('asks about the path as sent, with nothing removed', () => {
    const recording = recordingPort(listingNothing(fs));
    expect(checkPath('Notes/a\u200d.md', 'write', DEFAULTS, recording.port)).toStrictEqual(ok('Notes/a\u200d.md'));
    expect(recording.asked).toStrictEqual(['/vault/Notes/a\u200d.md', '/vault/Notes']);
  });

  it('does not ask about the real location when the requested path breaks a rule', () => {
    const recording = recordingPort(fs);
    expect(checkPath('.obsidian/app.md', 'read', DEFAULTS, recording.port)).toStrictEqual(err(RULES.hidden));
    expect(recording.asked).toStrictEqual([]);
  });

  it('refuses a linked folder whose entry is absent', () => {
    const config = { ...DEFAULTS, readableLinkedFolders: ['Linked/newdir'] };
    expect(checkPath('Linked/newdir/x.md', 'read', config, fs)).toStrictEqual(err(RULES.linkedFolderMissing));
  });

  it('refuses a linked folder whose entry is unresolved', () => {
    const port: RealPathPort = {
      vaultRoot: fs.vaultRoot,
      locate: (absolutePath) => (absolutePath === '/vault/Linked' ? { kind: 'unresolved' } : fs.locate(absolutePath)),
      listedPaths: fs.listedPaths,
    };
    const config = { ...DEFAULTS, readableLinkedFolders: ['Linked'] };
    expect(checkPath('Linked/c.md', 'read', config, port)).toStrictEqual(err(RULES.linkedFolderMissing));
  });

  it('treats nothing as lying under an empty root', () => {
    const port: RealPathPort = { vaultRoot: '', locate: fs.locate, listedPaths: fs.listedPaths };
    expect(checkPath('Notes/a.md', 'read', DEFAULTS, port)).toStrictEqual(err(RULES.outside));
  });

  it('accepts through any one linked-folder entry that passes', () => {
    const config = { ...DEFAULTS, readableLinkedFolders: ['Linked', 'Linked/escape'] };
    expect(checkPath('Linked/escape/e.md', 'read', config, fs)).toStrictEqual(ok('Linked/escape/e.md'));
  });

  it('applies the configuration folder rule to the real location relative to a linked folder', () => {
    const config = { ...DEFAULTS, configDir: 'inner', readableLinkedFolders: ['Linked'] };
    expect(checkPath('Linked/inner/d.md', 'read', config, fs)).toStrictEqual(err(RULES.configDir));
  });

  it('protects what lies under a listed path behind a link when the port lists it', () => {
    const port: RealPathPort = { ...aliases, listedPaths: () => [...aliases.listedPaths(), 'Shortcut/sub'] };
    const config = { ...DEFAULTS, protectedPaths: ['Shortcut/sub'] };
    expect(checkPath('Notes/Real/sub/b.md', 'write', config, port)).toStrictEqual(err(RULES.protected));
  });

  it('does not list the vault for a read or a folder', () => {
    const reading = recordingPort(aliases);
    expect(checkPath('Notes/guide.md', 'read', DEFAULTS, reading.port)).toStrictEqual(ok('Notes/guide.md'));
    const listing = recordingPort(aliases);
    expect(checkPath('Notes', 'folder', DEFAULTS, listing.port)).toStrictEqual(ok('Notes'));
    expect([reading.listings, listing.listings]).toStrictEqual([[], []]);
  });

  it.each([
    { name: 'a hidden path', port: aliases, purpose: 'write', path: '.obsidian/x.md', rule: 'hidden' },
    { name: 'a path that leads outside the vault', port: fs, purpose: 'write', path: 'Linked/c.md', rule: 'outsideChange' },
    { name: 'a path that is not a note', port: fs, purpose: 'write', path: 'Notes/data.txt', rule: 'notWritable' },
    { name: 'a link to a protected name', port: fs, purpose: 'write', path: 'Notes/alias.md', rule: 'protected' },
    { name: 'a link to a file that is not a note', port: fs, purpose: 'write', path: 'Notes/note.md', rule: 'notWritable' },
    { name: 'a folder that cannot be made', port: fs, purpose: 'create', path: 'Notes/a:b/new.md', rule: 'newFolderCharacter' },
  ] as const)('does not list the vault to $purpose $name', ({ port, purpose, path, rule }) => {
    const recording = recordingPort(port);
    expect(checkPath(path, purpose, DEFAULTS, recording.port)).toStrictEqual(err(RULES[rule]));
    expect(recording.listings).toStrictEqual([]);
  });

  it('lists the vault once and asks about no listed path when nothing is protected', () => {
    const recording = recordingPort(aliases);
    const config = { ...DEFAULTS, protectedNames: [] };
    expect(checkPath('Notes/plain.md', 'write', config, recording.port)).toStrictEqual(ok('Notes/plain.md'));
    expect(recording.listings).toHaveLength(1);
    expect(recording.asked).toStrictEqual(['/vault/Notes/plain.md']);
  });

  it('asks about every listed path that ends with a protected name', () => {
    const recording = recordingPort(aliases);
    expect(checkPath('Notes/plain.md', 'write', DEFAULTS, recording.port)).toStrictEqual(ok('Notes/plain.md'));
    expect(recording.listings).toHaveLength(1);
    expect(recording.asked[0]).toBe('/vault/Notes/plain.md');
    expect(recording.asked.slice(1).sort()).toStrictEqual(['/vault/AGENTS.md', '/vault/GEMINI.md', '/vault/Old/CLAUDE.md', '/vault/Team/CLAUDE.md']);
  });

  it('asks about a listed path in the spelling the list gave', () => {
    const recording = recordingPort({ ...fs, listedPaths: () => ['Cafe\u0301.md'] });
    const config = { ...DEFAULTS, protectedNames: ['Caf\u00e9.md'] };
    expect(checkPath('Notes/a.md', 'write', config, recording.port)).toStrictEqual(ok('Notes/a.md'));
    expect(recording.asked).toStrictEqual(['/vault/Notes/a.md', '/vault/Cafe\u0301.md']);
  });

  const answeringFrom =
    (answers: ReadonlyMap<string, RealLocation>) =>
    (absolutePath: string): RealLocation =>
      answers.get(absolutePath) ?? { kind: 'absent' };

  const protectedRootPort: RealPathPort = {
    vaultRoot: '/vault',
    locate: answeringFrom(
      new Map<string, RealLocation>([
        ['/vault/R', { kind: 'real', path: '/' }],
        ['/vault/Notes', { kind: 'real', path: '/vault/Notes' }],
        ['/vault/Notes/a.md', { kind: 'real', path: '/vault/Notes/a.md' }],
      ]),
    ),
    listedPaths: () => ['R', 'Notes', 'Notes/a.md'],
  };

  it('protects everything when a protected path leads to the root of the file system', () => {
    const config = { ...DEFAULTS, protectedPaths: ['R'] };
    expect(checkPath('Notes/a.md', 'write', config, protectedRootPort)).toStrictEqual(err(RULES.protected));
    expect(checkPath('Notes/a.md', 'read', config, protectedRootPort)).toStrictEqual(ok('Notes/a.md'));
  });

  it('protects only the root of the file system when a protected name leads to it', () => {
    const config = { ...DEFAULTS, protectedNames: ['R'], protectedPaths: [] };
    expect(checkPath('Notes/a.md', 'write', config, protectedRootPort)).toStrictEqual(ok('Notes/a.md'));
  });

  const linkedRootPort: RealPathPort = {
    vaultRoot: '/vault',
    locate: answeringFrom(
      new Map<string, RealLocation>([
        ['/vault/L', { kind: 'real', path: '/' }],
        ['/vault/L/etc', { kind: 'real', path: '/etc' }],
        ['/vault/L/etc/hosts.md', { kind: 'real', path: '/etc/hosts.md' }],
      ]),
    ),
    listedPaths: () => [],
  };

  it.each([
    { purpose: 'read', path: 'L/etc/hosts.md' },
    { purpose: 'read', path: 'L/none.md' },
    { purpose: 'folder', path: 'L' },
    { purpose: 'folder', path: 'L/etc' },
  ] as const)('refuses to $purpose $path through a linked folder that is the root of the file system', ({ purpose, path }) => {
    const config = { ...DEFAULTS, readableLinkedFolders: ['L'] };
    expect(checkPath(path, purpose, config, linkedRootPort)).toStrictEqual(err(RULES.notUnderLinkedFolder));
  });

  it.each([
    { purpose: 'read', path: 'L/etc/hosts.md', folders: ['L', 'L/etc'], expected: ok('L/etc/hosts.md') },
    { purpose: 'read', path: 'L/etc/hosts.md', folders: ['L/etc', 'L'], expected: ok('L/etc/hosts.md') },
    { purpose: 'folder', path: 'L/etc', folders: ['L', 'L/etc'], expected: ok('L/etc') },
    { purpose: 'read', path: 'L/none.md', folders: ['L', 'L/etc'], expected: err(RULES.notUnderLinkedFolder) },
    { purpose: 'folder', path: 'L', folders: ['L', 'L/etc'], expected: err(RULES.notUnderLinkedFolder) },
    { purpose: 'write', path: 'L/etc/hosts.md', folders: ['L', 'L/etc'], expected: err(RULES.outsideChange) },
  ] as const)('judges each linked folder on its own when one leads to the root: $purpose $path with $folders', ({ purpose, path, folders, expected }) => {
    const config = { ...DEFAULTS, readableLinkedFolders: folders };
    expect(checkPath(path, purpose, config, linkedRootPort)).toStrictEqual(expected);
  });

  it('drops the empty segments of a listed path', () => {
    const recording = recordingPort({ ...aliases, listedPaths: () => ['', '/', 'Team//CLAUDE.md'] });
    expect(checkPath('Notes/plain.md', 'write', DEFAULTS, recording.port)).toStrictEqual(ok('Notes/plain.md'));
    expect(recording.asked).toStrictEqual(['/vault/Notes/plain.md', '/vault/Team/CLAUDE.md']);
  });

  it('does not match a listed path with no segments to an entry with none', () => {
    const recording = recordingPort({ ...aliases, listedPaths: () => ['', '/'] });
    const config = { ...DEFAULTS, protectedNames: ['', '/'], protectedPaths: ['', '/'] };
    expect(checkPath('Notes/plain.md', 'write', config, recording.port)).toStrictEqual(ok('Notes/plain.md'));
    expect(recording.asked).toStrictEqual(['/vault/Notes/plain.md']);
  });

  const real = (path: string): RealLocation => ({ kind: 'real', path });
  const NOT_REAL: readonly RealLocation[] = [{ kind: 'absent' }, { kind: 'unresolved' }];

  const oneAnswerPort = (answer: RealLocation): RealPathPort => ({
    vaultRoot: '/vault',
    locate: answeringFrom(
      new Map<string, RealLocation>([
        ['/vault/P', answer],
        ['/vault/N.md', answer],
        ['/vault/Notes', real('/vault/Notes')],
        ['/vault/Notes/a.md', real('/vault/Notes/a.md')],
      ]),
    ),
    listedPaths: () => ['P', 'N.md', 'Notes', 'Notes/a.md'],
  });

  type AnswerCase = { readonly answer: string; readonly port: RealPathPort; readonly expected: Result<string, BridgeError> };

  const showAnswer = (answer: RealLocation): string => (answer.kind === 'real' ? `the real path ${show(answer.path)}` : answer.kind);

  const answerCases = (answers: readonly RealLocation[], expected: Result<string, BridgeError>): readonly AnswerCase[] =>
    answers.map((answer) => ({ answer: showAnswer(answer), port: oneAnswerPort(answer), expected }));

  const BY_PATH: PathPolicyConfig = { ...DEFAULTS, protectedNames: [], protectedPaths: ['P'] };
  const BY_NAME: PathPolicyConfig = { ...DEFAULTS, protectedNames: ['N.md'], protectedPaths: [] };

  it.each([
    ...answerCases(
      ['/', '/vault', '/vault/Notes', '/vault/Notes/a.md', '/vault/notes', '/VAULT/NOTES/A.MD', '/vault/Notes/', '/vault/', '//', '/vault//Notes', 'vault/Notes'].map(real),
      err(RULES.protected),
    ),
    ...answerCases([...['/vault/Note', '/vault/Notes/a', '/vault/Notes/a.md/x', '/other/Notes', ''].map(real), ...NOT_REAL], ok('Notes/a.md')),
  ])('protects what equals or lies under the real path of a protected path, judged segment by segment: $answer', ({ port, expected }) => {
    expect(checkPath('Notes/a.md', 'write', BY_PATH, port)).toStrictEqual(expected);
  });

  it('does not protect a read under the real path of a protected path', () => {
    expect(checkPath('Notes/a.md', 'read', BY_PATH, oneAnswerPort(real('/')))).toStrictEqual(ok('Notes/a.md'));
  });

  it.each([
    ...answerCases(['/vault/Notes/a.md', '/vault/Notes/A.md', '/vault/Notes/a.md/', '/VAULT/notes/A.MD', 'vault/Notes/a.md'].map(real), err(RULES.protected)),
    ...answerCases([...['/vault/Notes', '/vault', '/', ''].map(real), ...NOT_REAL], ok('Notes/a.md')),
  ])('protects only what equals the real path of a protected name, judged segment by segment: $answer', ({ port, expected }) => {
    expect(checkPath('Notes/a.md', 'write', BY_NAME, port)).toStrictEqual(expected);
  });

  type Spelling = 'stored' | 'asked';

  const volumeKey = (path: string): string => path.normalize('NFC').toLowerCase();

  const VOLUME_PATHS: readonly string[] = ['/vault', '/vault/Notes', '/vault/Notes/guide.md', '/vault/Notes/plain.md', '/vault/Notes/Cafe\u0301.md'];

  const VOLUME_LINKS: ReadonlyMap<string, string> = new Map([
    ['/vault/agents.md', '/vault/Notes/guide.md'],
    ['/vault/priv', '/vault/Notes'],
    ['/vault/claude.md', '/vault/Notes/Cafe\u0301.md'],
  ]);

  const volumePort = (spelling: Spelling, links: ReadonlyMap<string, string>): RealPathPort => {
    const storedByKey = new Map(VOLUME_PATHS.map((path): readonly [string, string] => [volumeKey(path), path]));
    const inSpelling = (asked: string): RealLocation => {
      const storedPath = storedByKey.get(volumeKey(asked));
      if (storedPath === undefined) return { kind: 'absent' };
      return real(spelling === 'stored' ? storedPath : asked);
    };
    return {
      vaultRoot: '/vault',
      locate: (absolutePath) => inSpelling(links.get(volumeKey(absolutePath)) ?? absolutePath),
      listedPaths: () => ['AGENTS.md', 'CLAUDE.md', 'Priv', 'Notes', 'Notes/guide.md', 'Notes/plain.md', 'Notes/Cafe\u0301.md'],
    };
  };

  const storedVolume = volumePort('stored', VOLUME_LINKS);
  const askedVolume = volumePort('asked', VOLUME_LINKS);
  const otherTextVolume = volumePort('asked', new Map([...VOLUME_LINKS, ['/vault/agents.md', '/vault/notes/GUIDE.md']]));

  const AGENTS_NAME: PathPolicyConfig = { ...DEFAULTS, protectedNames: ['AGENTS.md'] };
  const PRIV_PATH: PathPolicyConfig = { ...DEFAULTS, protectedNames: [], protectedPaths: ['Priv'] };
  const CLAUDE_NAME: PathPolicyConfig = { ...DEFAULTS, protectedNames: ['CLAUDE.md'] };

  const volumeCase = (volume: string, port: RealPathPort, config: PathPolicyConfig, purpose: PathPurpose, path: string) => ({
    title: `${volume}, ${purpose} ${show(path)}`,
    port,
    config,
    purpose,
    path,
  });

  it.each([
    volumeCase('stored spelling', storedVolume, AGENTS_NAME, 'write', 'Notes/guide.md'),
    volumeCase('stored spelling', storedVolume, AGENTS_NAME, 'write', 'notes/GUIDE.md'),
    volumeCase('stored spelling', storedVolume, PRIV_PATH, 'write', 'notes/plain.md'),
    volumeCase('stored spelling', storedVolume, CLAUDE_NAME, 'write', 'Notes/Caf\u00e9.md'),
    volumeCase('asked spelling', askedVolume, AGENTS_NAME, 'write', 'Notes/guide.md'),
    volumeCase('asked spelling', askedVolume, AGENTS_NAME, 'write', 'notes/guide.md'),
    volumeCase('asked spelling', askedVolume, AGENTS_NAME, 'write', 'Notes/GUIDE.md'),
    volumeCase('asked spelling', askedVolume, AGENTS_NAME, 'create', 'NOTES/Guide.md'),
    volumeCase('asked spelling', askedVolume, PRIV_PATH, 'write', 'notes/plain.md'),
    volumeCase('asked spelling', askedVolume, PRIV_PATH, 'write', 'Notes/plain.md'),
    volumeCase('asked spelling', askedVolume, CLAUDE_NAME, 'write', 'Notes/Caf\u00e9.md'),
    volumeCase('asked spelling with another link text', otherTextVolume, AGENTS_NAME, 'write', 'Notes/guide.md'),
  ])('protects another name of a protected file whatever its letter case and form: $title', ({ port, config, purpose, path }) => {
    expect(checkPath(path, purpose, config, port)).toStrictEqual(err(RULES.protected));
  });

  it.each([
    { purpose: 'write', path: 'Notes/plain.md' },
    { purpose: 'read', path: 'notes/guide.md' },
  ] as const)('accepts what is not another name of a protected file whatever its letter case and form: $purpose $path', ({ purpose, path }) => {
    expect(checkPath(path, purpose, AGENTS_NAME, askedVolume)).toStrictEqual(ok(path));
  });

  const upperCaseRootPort: RealPathPort = {
    vaultRoot: '/vault',
    locate: answeringFrom(new Map<string, RealLocation>([['/vault/Up.md', real('/VAULT/Notes/a.md')]])),
    listedPaths: () => ['Up.md'],
  };

  it.each([
    { purpose: 'read', expected: err(RULES.outside) },
    { purpose: 'write', expected: err(RULES.outsideChange) },
    { purpose: 'create', expected: err(RULES.outsideChange) },
  ] as const)('does not count a real path that differs from the root in letter case as in the vault: $purpose', ({ purpose, expected }) => {
    expect(checkPath('Up.md', purpose, DEFAULTS, upperCaseRootPort)).toStrictEqual(expected);
  });

  it('reads the list of the vault anew for every change', () => {
    const listings: (readonly string[])[] = [];
    const port: RealPathPort = {
      vaultRoot: '/vault',
      locate: answeringFrom(
        new Map<string, RealLocation>([
          ['/vault/AGENTS.md', real('/vault/Notes/guide.md')],
          ['/vault/Notes/guide.md', real('/vault/Notes/guide.md')],
          ['/vault/Notes', real('/vault/Notes')],
        ]),
      ),
      listedPaths: () => {
        const listed = listings.length === 0 ? [] : ['AGENTS.md'];
        listings.push(listed);
        return listed;
      },
    };
    const config = { ...DEFAULTS, protectedNames: ['AGENTS.md'] };
    expect(checkPath('Notes/guide.md', 'write', config, port)).toStrictEqual(ok('Notes/guide.md'));
    expect(checkPath('Notes/guide.md', 'write', config, port)).toStrictEqual(err(RULES.protected));
    expect(listings).toHaveLength(2);
  });
});

describe('normalizeVaultPath', () => {
  it('returns the NFC form', () => {
    expect(normalizeVaultPath('Notes/e\u0301.md')).toStrictEqual(ok('Notes/\u00e9.md'));
  });

  it('accepts a path that breaks only the rules of the policy', () => {
    expect(normalizeVaultPath('.obsidian/app.json')).toStrictEqual(ok('.obsidian/app.json'));
  });

  it.each([
    { name: 'the number 42', input: 42, rule: 'shape' },
    { name: 'a path starting with /', input: '/Notes/a.md', rule: 'relative' },
    { name: 'a path with a .. segment', input: 'Notes/../a.md', rule: 'segment' },
    { name: 'a path holding a backslash', input: 'Notes\\a.md', rule: 'character' },
    { name: 'a path holding a no-break space', input: 'Notes/a\u00a0b.md', rule: 'noBreak' },
    { name: 'a path whose first segment begins with file:', input: 'file:a.md', rule: 'relative' },
    { name: 'a segment past 255 bytes after NFC', input: '\u0958'.repeat(84) + '.md', rule: 'segmentBytes' },
  ] as const)('refuses $name', ({ input, rule }) => {
    expect(normalizeVaultPath(input)).toStrictEqual(err(RULES[rule]));
  });
});

const asTheAppKeepsIt = (path: string): string =>
  path
    .replace(/[/\\]+/gu, '/')
    .replace(/^\/|\/$/gu, '')
    .replace(/[\u00a0\u202f]/gu, ' ')
    .normalize('NFC');

const SAMPLE_SEGMENTS: readonly string[] = [
  'Notes',
  'a.md',
  'b.md',
  'Sub',
  'x y.md',
  'x\u00a0y.md',
  'x\u202fy.md',
  'x\u2009y.md',
  '\u00a0a.md',
  'a.md\u00a0',
  ' a.md',
  'a.md ',
  'Cafe\u0301.md',
  'file:',
  'FILE:',
  'file:a.md',
  'fi\u200cle:',
  'a\\b.md',
  '',
  '.',
  '..',
  '~',
  '.hidden.md',
  'AGENTS.md',
  'a\u200cb.md',
  '\u10d0.md',
  'a.md.',
  'board.canvas',
];

const samplePaths = (segmentCount: number): readonly string[] =>
  segmentCount === 1 ? SAMPLE_SEGMENTS : samplePaths(segmentCount - 1).flatMap((path) => SAMPLE_SEGMENTS.map((segment) => `${path}/${segment}`));

describe('accepted paths', () => {
  it('have one / between segments and none at either end, no no-break space, the NFC form and no leading file:', () => {
    const results = [1, 2, 3]
      .flatMap(samplePaths)
      .flatMap((path) => [normalizeVaultPath(path), ...EVERY_PURPOSE.map((purpose) => checkPath(path, purpose, DEFAULTS, fs))]);
    const acceptedPaths = results.flatMap((result) => (result.ok ? [result.value] : []));
    const offending = acceptedPaths.filter(
      (path) => path !== asTheAppKeepsIt(path) || path.startsWith('file:') || path.includes('\u00a0') || path.includes('\u202f'),
    );
    expect(offending).toStrictEqual([]);
    expect(acceptedPaths.length).toBeGreaterThan(100);
    expect(results.length - acceptedPaths.length).toBeGreaterThan(100);
  });
});
