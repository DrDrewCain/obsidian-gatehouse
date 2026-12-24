import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import type { PathPolicyConfig, PathPurpose } from '../../src/core/pathPolicy';
import type { RealPathPort } from '../../src/core/ports';
import { LIMITS } from '../../src/shared/protocol';
import type { BridgeError } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

export type SetupData = { readonly root: string; readonly files: readonly string[]; readonly links: Readonly<Record<string, string>> };

const FIXTURE: SetupData = {
  root: '/vault',
  files: [
    '/vault/Notes/a.md',
    '/vault/Notes/Sub/b.md',
    '/vault/Notes/data.txt',
    '/vault/Notes/Prive\u0301.md',
    '/vault/AGENTS.md',
    '/vault/Notes/CLAUDE.md',
    '/vault/board.canvas',
    '/vault/.obsidian/app.json',
    '/vault/config/app.md',
    '/vault-old/x.md',
    '/outside/linked/c.md',
    '/outside/linked/inner/d.md',
    '/outside/linked/.hidden/k.md',
    '/outside/linked-other/f.md',
    '/outside/other/e.md',
  ],
  links: {
    '/vault/Linked': '/outside/linked',
    '/vault/Notes/cfg': '/vault/.obsidian',
    '/vault/Notes/c': '/vault/config',
    '/vault/Notes/alias.md': '/vault/AGENTS.md',
    '/vault/Notes/note.md': '/vault/Notes/data.txt',
    '/vault/Notes/p.md': '/vault/Notes/Prive\u0301.md',
    '/vault/Notes/root.md': '/vault',
    '/vault/Notes/old': '/vault-old',
    '/vault/Notes/gone.md': '/outside/missing.md',
    '/vault/Notes/gonedir': '/outside/nowhere',
    '/vault/Notes/loop': '/vault/Notes/loop2',
    '/vault/Notes/loop2': '/vault/Notes/loop',
    '/outside/linked/escape': '/outside/other',
    '/outside/linked/sneak': '/outside/linked-other',
    '/outside/linked/peek.md': '/outside/linked/.hidden/k.md',
    '/outside/linked/dead.md': '/outside/gone.md',
    '/vault/Linked\u200c': '/outside/linked',
    '/vault/LINKED': '/outside/other',
    '/vault/Caf\u00e9': '/outside/linked',
  },
};

const ALIASES: SetupData = {
  root: '/vault',
  files: [
    '/vault/Notes/guide.md',
    '/vault/Notes/guide2.md',
    '/vault/Notes/end.md',
    '/vault/Notes/plain.md',
    '/vault/Notes/plain2.md',
    '/vault/Notes/Real/a.md',
    '/vault/Notes/Real/sub/b.md',
    '/vault/Notes/Archive/a.md',
    '/vault/Notes/C#/x.md',
    '/vault/Daily/d1.md',
    '/vault/Daily/d2.md',
    '/vault/Locked/keep.md',
  ],
  links: {
    '/vault/AGENTS.md': '/vault/Notes/guide.md',
    '/vault/Team/CLAUDE.md': '/vault/Notes/guide2.md',
    '/vault/GEMINI.md': '/vault/Notes/hop.md',
    '/vault/Notes/hop.md': '/vault/Notes/end.md',
    '/vault/Old/CLAUDE.md': '/vault/Notes/missing.md',
    '/vault/Private': '/vault/Notes/Real',
    '/vault/Agents': '/vault/Notes/Real',
    '/vault/Shortcut': '/vault/Notes/Real',
    '/vault/Journal/today.md': '/vault/Daily/d1.md',
    '/vault/Locked/view.md': '/vault/Notes/plain2.md',
  },
};

const STORED: SetupData = {
  root: '/vault',
  files: ['/vault/Private\u00a0Stuff/keep.md', '/vault/Tail\u00a0/x.md', '/vault/Notes/a.md', '/vault/Notes/b.md'],
  links: {
    '/vault/Shortcut': '/vault/Private\u00a0Stuff',
    '/vault/T': '/vault/Tail\u00a0',
    '/vault/Agent\u202fRules.md': '/vault/Notes/a.md',
  },
};

export type Setup = 'fixture' | 'aliases' | 'stored';
export const SETUP_DATA: Readonly<Record<Setup, SetupData>> = { fixture: FIXTURE, aliases: ALIASES, stored: STORED };
export type SetupPorts = Readonly<Record<Setup, RealPathPort>>;

export const DEFAULTS: PathPolicyConfig = {
  configDir: '.obsidian',
  protectedNames: DEFAULT_PROTECTED_NAMES,
  protectedPaths: [],
  readableLinkedFolders: [],
};

export const RULES = {
  shape: { code: 'BAD_REQUEST', message: `The path must be a string of 1 to ${LIMITS.maxPathLength} characters.` },
  character: { code: 'BAD_REQUEST', message: 'The path must not hold a lone surrogate, a control character or a backslash.' },
  noBreak: { code: 'BAD_REQUEST', message: 'The path must not hold a no-break space.' },
  relative: { code: 'BAD_REQUEST', message: 'The path must be relative to the vault.' },
  segment: { code: 'BAD_REQUEST', message: 'The path must not have an empty segment or a segment of . or ..' },
  segmentBytes: { code: 'BAD_REQUEST', message: `Every segment of the path must be at most ${LIMITS.maxSegmentBytes} bytes in UTF-8.` },
  hidden: { code: 'FORBIDDEN_PATH', message: 'The path goes through a hidden file or folder.' },
  configDir: { code: 'FORBIDDEN_PATH', message: 'The path is inside the configuration folder.' },
  trailing: { code: 'FORBIDDEN_PATH', message: 'A segment of the path ends with a space or a dot.' },
  noFileName: { code: 'FORBIDDEN_PATH', message: 'The path has no file name.' },
  notReadable: { code: 'FORBIDDEN_PATH', message: 'Only notes, canvases and bases can be read.' },
  notWritable: { code: 'FORBIDDEN_PATH', message: 'Only Markdown notes can be changed.' },
  protected: { code: 'FORBIDDEN_PATH', message: 'The path is protected from changes.' },
  createCharacter: { code: 'FORBIDDEN_PATH', message: 'The file name holds a character that a new note cannot have.' },
  unresolved: { code: 'FORBIDDEN_PATH', message: 'The path goes through a link whose target cannot be found.' },
  outside: { code: 'FORBIDDEN_PATH', message: 'The path leads outside the vault.' },
  outsideChange: { code: 'FORBIDDEN_PATH', message: 'A path that leads outside the vault cannot be changed.' },
  linkedFolderMissing: { code: 'FORBIDDEN_PATH', message: 'The linked folder cannot be found.' },
  notUnderLinkedFolder: { code: 'FORBIDDEN_PATH', message: 'The path leads outside its linked folder.' },
  invisibleOnly: { code: 'FORBIDDEN_PATH', message: 'A segment of the path holds only invisible characters.' },
  newFolderCharacter: { code: 'FORBIDDEN_PATH', message: 'A folder that would be made holds a character that a new folder cannot have.' },
} as const satisfies Record<string, BridgeError>;

export type Rule = keyof typeof RULES;
type Labelled = { readonly label: string; readonly value: unknown };
type Input = string | Labelled;
export type Expected = { readonly kind: 'accepted'; readonly as?: string } | { readonly kind: 'refused'; readonly rule: Rule };
export type Row = {
  readonly inputs: readonly Input[];
  readonly purposes: readonly PathPurpose[];
  readonly config?: Partial<PathPolicyConfig>;
  readonly setup?: Setup;
  readonly expected: Expected;
};
export type Case = {
  readonly title: string;
  readonly input: unknown;
  readonly purpose: PathPurpose;
  readonly config: PathPolicyConfig;
  readonly port: RealPathPort;
  readonly expected: Result<string, BridgeError>;
};

const accepted = (as?: string): Expected => (as === undefined ? { kind: 'accepted' } : { kind: 'accepted', as });
const refused = (rule: Rule): Expected => ({ kind: 'refused', rule });
const labelled = (label: string, value: unknown): Labelled => ({ label, value });

export const show = (value: unknown): string =>
  (JSON.stringify(value) ?? String(value)).replace(/[^ -~]/gu, (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);

const valueOf = (input: Input): unknown => (typeof input === 'string' ? input : input.value);
const labelOf = (input: Input): string => (typeof input === 'string' ? show(input) : input.label);

const acceptedPath = (input: Input, as: string | undefined): string => {
  const value = valueOf(input);
  if (as !== undefined) return as;
  if (typeof value === 'string') return value;
  throw new Error('an accepted row needs a string input');
};

const expectedResult = (input: Input, expected: Expected): Result<string, BridgeError> =>
  expected.kind === 'accepted' ? ok(acceptedPath(input, expected.as)) : err(RULES[expected.rule]);

const expectedLabel = (input: Input, expected: Expected): string =>
  expected.kind === 'accepted' ? `accepted as ${show(acceptedPath(input, expected.as))}` : `${RULES[expected.rule].code} (${expected.rule})`;

export const expand =
  (ports: SetupPorts) =>
  (row: Row): readonly Case[] =>
  row.inputs.flatMap((input) =>
    row.purposes.map((purpose) => ({
      title: `${purpose} ${labelOf(input)}${row.setup === undefined ? '' : ` on ${row.setup}`}${row.config === undefined ? '' : ` with ${show(row.config)}`} is ${expectedLabel(input, row.expected)}`,
      input: valueOf(input),
      purpose,
      config: { ...DEFAULTS, ...row.config },
      port: ports[row.setup ?? 'fixture'],
      expected: expectedResult(input, row.expected),
    })),
  );

export const EVERY_PURPOSE: readonly PathPurpose[] = ['read', 'write', 'create', 'folder'];
const NEW_NAME_CHARACTERS: readonly string[] = ['*', '"', '<', '>', ':', '|', '?', '#', '^', '[', ']'];
const DIRECTION_AND_SEPARATORS: readonly string[] = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x2028, 0x2029,
].map((codePoint) => String.fromCodePoint(codePoint));

export const ROWS: readonly Row[] = [
  { inputs: ['Notes/a.md'], purposes: ['read', 'write'], expected: accepted('Notes/a.md') },
  { inputs: ['Notes/new.md', 'Notes/Deep/Er/new.md'], purposes: ['create'], expected: accepted() },
  { inputs: ['board.canvas'], purposes: ['read'], expected: accepted() },
  { inputs: ['board.canvas'], purposes: ['write'], expected: refused('notWritable') },
  { inputs: ['Notes/a.txt', 'Notes/a', 'Notes/md', 'md'], purposes: ['read'], expected: refused('notReadable') },
  { inputs: ['Notes/a.MD'], purposes: ['read'], expected: accepted() },
  { inputs: ['Notes'], purposes: ['folder'], expected: accepted() },
  {
    inputs: [labelled('the number 42', 42), '', labelled("a 1,025-character path 'a/'.repeat(512) + 'b'", 'a/'.repeat(512) + 'b')],
    purposes: ['read'],
    expected: refused('shape'),
  },
  { inputs: [labelled("a 1,024-character path 'a/'.repeat(510) + 'b.md'", 'a/'.repeat(510) + 'b.md')], purposes: ['read'], expected: accepted() },
  { inputs: ['/Notes/a.md', '~/a.md'], purposes: ['read'], expected: refused('relative') },
  { inputs: ['Notes//a.md', 'Notes/a.md/', 'Notes/./a.md', 'Notes/../a.md', '..'], purposes: ['read'], expected: refused('segment') },
  { inputs: ['Notes\\a.md'], purposes: ['read'], expected: refused('character') },
  {
    inputs: [
      labelled('a path containing U+0000', 'Notes/a\u0000.md'),
      labelled('a path containing U+001F', 'Notes/a\u001f.md'),
      labelled('a path containing U+007F', 'Notes/a\u007f.md'),
      labelled('a path containing U+0085', 'Notes/a\u0085.md'),
      labelled('a path containing U+009F', 'Notes/a\u009f.md'),
    ],
    purposes: ['read'],
    expected: refused('character'),
  },
  { inputs: [labelled("a path containing a lone surrogate 'Notes/a\\ud800.md'", 'Notes/a\ud800.md')], purposes: ['read'], expected: refused('character') },
  { inputs: [labelled("a 256-byte segment 'a'.repeat(253) + '.md'", 'a'.repeat(253) + '.md')], purposes: ['read'], expected: refused('segmentBytes') },
  { inputs: [labelled("a 255-byte segment 'a'.repeat(252) + '.md'", 'a'.repeat(252) + '.md')], purposes: ['read'], expected: accepted() },
  {
    inputs: [labelled('U+0958 84 times followed by .md (255 bytes as sent, 507 after normalising)', '\u0958'.repeat(84) + '.md')],
    purposes: ['read'],
    expected: refused('segmentBytes'),
  },
  { inputs: ['Notes/a\u00a0b.md', 'Notes\u202f/a.md', '\u00a0.md', 'Notes/a.md\u00a0', 'Notes/a\u00a0'], purposes: EVERY_PURPOSE, expected: refused('noBreak') },
  { inputs: ['Notes\\a\u00a0.md'], purposes: EVERY_PURPOSE, expected: refused('character') },
  { inputs: ['/Notes/a\u00a0.md', '~/a\u00a0.md', 'Notes//a\u00a0.md', 'Notes/../a\u00a0.md'], purposes: EVERY_PURPOSE, expected: refused('noBreak') },
  {
    inputs: ['Private\u00a0Stuff/new.md', 'Private\u202fStuff/new.md'],
    purposes: ['write', 'create'],
    config: { protectedPaths: ['Private Stuff'] },
    expected: refused('noBreak'),
  },
  { inputs: ['Agent\u00a0Rules.md'], purposes: ['create'], config: { protectedNames: ['Agent Rules.md'] }, expected: refused('noBreak') },
  { inputs: ['Notes/a\u2009b.md', 'Notes/a\u3000b.md', 'Notes/a\u2007b.md', 'Notes/a b.md'], purposes: ['read'], expected: accepted() },
  {
    inputs: [
      'file:/srv/x/a.md',
      'file:a.md',
      'file:Notes/a.md',
      'FILE:/x/a.md',
      'File:a.md',
      'fi\u200cle:/x/a.md',
      '\ufefffile:a.md',
      '\ufb01le:/x/a.md',
      'file\u200c:/x/a.md',
      'file:',
      'file:/a//b.md',
    ],
    purposes: EVERY_PURPOSE,
    expected: refused('relative'),
  },
  { inputs: ['file:\u00a0a.md'], purposes: EVERY_PURPOSE, expected: refused('noBreak') },
  { inputs: ['file:'], purposes: ['folder'], config: { readableLinkedFolders: ['file:'] }, expected: refused('relative') },
  { inputs: ['Notes/file:a.md', 'file/a.md', 'filed:a.md', 'my-file:a.md', 'file;a.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['file.md'], purposes: ['read', 'write', 'create'], expected: accepted() },
  { inputs: ['.obsidian/app.json', '.OBSIDIAN/app.json', '.git/config.md', 'Notes/.hidden.md', '.env.md'], purposes: ['read'], expected: refused('hidden') },
  { inputs: ['Config/app.md'], purposes: ['read'], config: { configDir: 'config' }, expected: refused('configDir') },
  { inputs: ['Notes/c/app.md'], purposes: ['read'], config: { configDir: 'config' }, expected: refused('configDir') },
  { inputs: ['Notes/c/app.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['Notes/a.md ', 'Notes./a.md', 'Notes /a.md'], purposes: ['read'], expected: refused('trailing') },
  {
    inputs: ['AGENTS.md', 'agents.md', 'Notes/CLAUDE.md', 'Notes/claude.MD', 'Deep/GEMINI.md'],
    purposes: ['write', 'create'],
    expected: refused('protected'),
  },
  { inputs: ['AGENTS.md', 'Notes/CLAUDE.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['Notes/Priv\u00e9.md'], purposes: ['write'], config: { protectedNames: ['Prive\u0301.md'] }, expected: refused('protected') },
  { inputs: ['Notes/p.md'], purposes: ['write'], config: { protectedNames: ['Priv\u00e9.md'] }, expected: refused('protected') },
  { inputs: ['Notes/p.md'], purposes: ['write'], expected: accepted() },
  { inputs: ['Notes/Sub/b.md'], purposes: ['write'], config: { protectedNames: ['Sub/b.md'] }, expected: refused('protected') },
  { inputs: ['Notes/Sub/b.md'], purposes: ['write'], config: { protectedNames: ['sub/B.MD/'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: ['Sub/a.md'] }, expected: accepted() },
  { inputs: ['Notes/XSub/b.md'], purposes: ['create'], config: { protectedNames: ['Sub/b.md'] }, expected: accepted() },
  { inputs: ['Notes/xAGENTS.md'], purposes: ['create'], expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: ['/a.md'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: ['A.MD/'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: ['Vault/Notes/a.md'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: [''] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedNames: ['/'] }, expected: accepted() },
  { inputs: ['Notes/c/app.md'], purposes: ['write'], config: { protectedNames: ['config/app.md'] }, expected: refused('protected') },
  { inputs: ['Notes/c/app.md'], purposes: ['write'], config: { protectedNames: ['Other/app.md'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['notes'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['Notes/'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['/Notes'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['NOTES//'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['Not'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: [''] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['/'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], config: { protectedPaths: ['Notes/a.md'] }, expected: refused('protected') },
  { inputs: ['Notes/a.md'], purposes: ['read'], config: { protectedPaths: ['Notes/a.md'] }, expected: accepted() },
  {
    inputs: ['Notes/a*.md', 'Notes/a?.md', 'Notes/a:b.md', 'Notes/a#b.md', 'Notes/a[b].md', 'Notes/a^b.md', 'Notes/a|b.md', 'Notes/a"b.md', 'Notes/a<b>.md'],
    purposes: ['create'],
    expected: refused('createCharacter'),
  },
  { inputs: ['Notes/a#b.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['Notes/cfg/x.md'], purposes: ['read'], expected: refused('hidden') },
  { inputs: ['Notes/cfg'], purposes: ['folder'], expected: refused('hidden') },
  { inputs: ['Notes/alias.md'], purposes: ['write'], expected: refused('protected') },
  { inputs: ['Notes/alias.md'], purposes: ['read'], expected: accepted('Notes/alias.md') },
  { inputs: ['Notes/note.md'], purposes: ['read'], expected: refused('notReadable') },
  { inputs: ['Notes/root.md'], purposes: ['read'], expected: refused('noFileName') },
  { inputs: ['Notes/old/x.md'], purposes: ['read'], expected: refused('outside') },
  { inputs: ['Notes/gone.md'], purposes: ['read', 'write', 'create'], expected: refused('unresolved') },
  { inputs: ['Notes/gonedir/new.md'], purposes: ['create'], expected: refused('unresolved') },
  { inputs: ['Notes/loop/x.md'], purposes: ['read'], expected: refused('unresolved') },
  { inputs: ['Linked/c.md'], purposes: ['read'], expected: refused('outside') },
  { inputs: ['Linked/c.md', 'Linked/inner/d.md'], purposes: ['read', 'folder'], config: { readableLinkedFolders: ['Linked'] }, expected: accepted() },
  { inputs: ['Linked'], purposes: ['folder'], config: { readableLinkedFolders: ['Linked'] }, expected: accepted() },
  { inputs: ['Linked/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked/'] }, expected: accepted() },
  { inputs: ['Linked/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['linked'] }, expected: refused('outside') },
  { inputs: ['Linked/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['LINKED'] }, expected: refused('outside') },
  { inputs: ['Linked/c.md'], purposes: ['read'], config: { readableLinkedFolders: [''] }, expected: refused('outside') },
  { inputs: ['Linked/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['/'] }, expected: refused('outside') },
  {
    inputs: ['Linked/c.md', 'Linked/new.md'],
    purposes: ['write', 'create'],
    config: { readableLinkedFolders: ['Linked'] },
    expected: refused('outsideChange'),
  },
  { inputs: ['Linked/escape/e.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('notUnderLinkedFolder') },
  { inputs: ['Linked/sneak/f.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('notUnderLinkedFolder') },
  { inputs: ['Linked/peek.md'], purposes: ['read', 'folder'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('hidden') },
  { inputs: ['Linked/dead.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('unresolved') },
  { inputs: ['Notes/e\u0301.md'], purposes: ['read'], expected: accepted('Notes/\u00e9.md') },
  { inputs: ['AGENT\u017f.md', 'Notes/agent\u017f.MD'], purposes: ['write', 'create'], expected: refused('protected') },
  { inputs: ['AGENT\u017f.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['STRASSE/a.md'], purposes: ['write'], config: { protectedPaths: ['Stra\u00dfe'] }, expected: refused('protected') },
  { inputs: ['\u1e9e/a.md'], purposes: ['write'], config: { protectedPaths: ['ss'] }, expected: refused('protected') },
  { inputs: ['AGE\u200cNTS.md', '\ufeffAGENTS.md', 'Notes/CLAU\u200cDE.md'], purposes: ['write', 'create'], expected: refused('protected') },
  { inputs: ['AGENTS\u00ad.md', 'AGE\ufe0fNTS.md'], purposes: ['create'], expected: refused('protected') },
  { inputs: ['Notes/\u200d.hidden.md'], purposes: ['read'], expected: refused('hidden') },
  { inputs: ['Notes/Sub.\u200c'], purposes: ['folder'], expected: refused('trailing') },
  { inputs: ['con\u200cfig/app.md'], purposes: ['read'], config: { configDir: 'config' }, expected: refused('configDir') },
  { inputs: ['Pri\u200cvate/a.md'], purposes: ['write'], config: { protectedPaths: ['Private'] }, expected: refused('protected') },
  { inputs: ['Private/a.md'], purposes: ['write'], config: { protectedPaths: ['Pri\u200cvate'] }, expected: refused('protected') },
  { inputs: ['Notes/\u200c/a.md', '\u3164/a.md'], purposes: ['read'], expected: refused('invisibleOnly') },
  { inputs: ['Notes/a\u200d.md'], purposes: ['read', 'write'], expected: accepted('Notes/a\u200d.md') },
  { inputs: ['Notes/a.m\u200cd', 'Notes/a.md\u200d'], purposes: ['read'], expected: refused('notReadable') },
  { inputs: ['Notes/a.m\u200cd', 'Notes/a.md\u200d'], purposes: ['create'], expected: refused('notWritable') },
  { inputs: ['\u10a0.md', '\u2d00.md', '\u1c90.md'], purposes: ['write'], config: { protectedNames: ['\u10d0.md'] }, expected: refused('protected') },
  { inputs: ['\u10d0.md'], purposes: ['write'], config: { protectedNames: ['\u10d1.md'] }, expected: accepted() },
  { inputs: ['Linked\u200c/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('outside') },
  { inputs: ['Linked\u200c/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked\u200c'] }, expected: accepted() },
  { inputs: ['LINKED/e.md'], purposes: ['read'], config: { readableLinkedFolders: ['Linked'] }, expected: refused('outside') },
  { inputs: ['LINKED/e.md'], purposes: ['read'], config: { readableLinkedFolders: ['LINKED'] }, expected: accepted() },
  { inputs: ['Caf\u00e9/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['Cafe\u0301'] }, expected: accepted() },
  { inputs: ['Cafe\u0301/c.md'], purposes: ['read'], config: { readableLinkedFolders: ['Caf\u00e9'] }, expected: accepted('Caf\u00e9/c.md') },
  { inputs: ['Notes/a.canva\u017f', 'Notes/a.ba\u017fe'], purposes: ['read'], expected: refused('notReadable') },
  { inputs: ['Private/a.md'], purposes: ['write'], config: { protectedPaths: ['Private/\u200b'] }, expected: refused('protected') },
  { inputs: ['Notes/guide.md'], purposes: ['write', 'create'], setup: 'aliases', expected: refused('protected') },
  { inputs: ['Notes/guide.md'], purposes: ['read'], setup: 'aliases', expected: accepted() },
  { inputs: ['Notes'], purposes: ['folder'], setup: 'aliases', expected: accepted() },
  { inputs: ['AGENTS.md'], purposes: ['write'], setup: 'aliases', expected: refused('protected') },
  { inputs: ['Notes/plain.md'], purposes: ['write'], setup: 'aliases', expected: accepted() },
  { inputs: ['Notes/guide.md'], purposes: ['write'], setup: 'aliases', config: { protectedNames: [] }, expected: accepted() },
  { inputs: ['Notes/guide2.md'], purposes: ['write'], setup: 'aliases', expected: refused('protected') },
  { inputs: ['Notes/end.md', 'Notes/hop.md'], purposes: ['write'], setup: 'aliases', expected: refused('protected') },
  { inputs: ['Notes/missing.md'], purposes: ['create'], setup: 'aliases', expected: accepted() },
  {
    inputs: ['Notes/Real/a.md', 'Notes/Real/sub/b.md'],
    purposes: ['write'],
    setup: 'aliases',
    config: { protectedPaths: ['Private'] },
    expected: refused('protected'),
  },
  {
    inputs: ['Notes/Real/new.md', 'Notes/Real/newdir/new.md'],
    purposes: ['create'],
    setup: 'aliases',
    config: { protectedPaths: ['Private'] },
    expected: refused('protected'),
  },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['private'] }, expected: refused('protected') },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['PRIVATE/'] }, expected: refused('protected') },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Pri\u200cvate'] }, expected: refused('protected') },
  { inputs: ['Notes/plain.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Private'] }, expected: accepted() },
  { inputs: ['Notes/Real/a.md'], purposes: ['read'], setup: 'aliases', config: { protectedPaths: ['Private'] }, expected: accepted() },
  { inputs: ['Notes/Real'], purposes: ['folder'], setup: 'aliases', config: { protectedPaths: ['Private'] }, expected: accepted() },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', expected: accepted() },
  { inputs: ['Daily/d1.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Journal/today.md'] }, expected: refused('protected') },
  { inputs: ['Daily/d2.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Journal/today.md'] }, expected: accepted() },
  { inputs: ['Daily/d1.md'], purposes: ['write'], setup: 'aliases', config: { protectedNames: ['today.md'] }, expected: refused('protected') },
  { inputs: ['Notes/Archive/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedNames: ['Archive'] }, expected: accepted() },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedNames: ['Agents'] }, expected: accepted() },
  { inputs: ['Notes/Real/a.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Agents'] }, expected: refused('protected') },
  {
    inputs: ['Locked/view.md', 'Locked/keep.md'],
    purposes: ['write'],
    setup: 'aliases',
    config: { protectedPaths: ['Locked'] },
    expected: refused('protected'),
  },
  { inputs: ['Notes/plain2.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Locked'] }, expected: accepted() },
  { inputs: ['Notes/Real/sub/b.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Shortcut/sub'] }, expected: accepted() },
  { inputs: ['Shortcut/sub/b.md'], purposes: ['write'], setup: 'aliases', config: { protectedPaths: ['Shortcut/sub'] }, expected: refused('protected') },
  { inputs: NEW_NAME_CHARACTERS.map((character) => `Notes/a${character}b/new.md`), purposes: ['create'], expected: refused('newFolderCharacter') },
  { inputs: ['New:Top/Sub/new.md', 'Notes/Sub/Fine/a*b/new.md'], purposes: ['create'], expected: refused('newFolderCharacter') },
  { inputs: ['Notes/New Folder/Deeper/new.md'], purposes: ['create'], expected: accepted() },
  { inputs: ['Notes/a:b/x.md'], purposes: ['write', 'read'], expected: accepted() },
  { inputs: ['Notes/a:b'], purposes: ['folder'], expected: accepted() },
  { inputs: ['Notes/a:b/c*.md'], purposes: ['create'], expected: refused('createCharacter') },
  { inputs: ['Notes/C#/new.md'], purposes: ['create'], setup: 'aliases', expected: accepted() },
  { inputs: ['Notes/C#/x#y/new.md'], purposes: ['create'], setup: 'aliases', expected: refused('newFolderCharacter') },
  {
    inputs: ['Notes/Real/x#y/new.md'],
    purposes: ['create'],
    setup: 'aliases',
    config: { protectedPaths: ['Private'] },
    expected: refused('newFolderCharacter'),
  },
  { inputs: ['Notes/a]b.md', 'Notes/a>b.md'], purposes: ['create'], expected: refused('createCharacter') },
  { inputs: DIRECTION_AND_SEPARATORS.map((character) => `Notes/a${character}b.md`), purposes: ['create'], expected: refused('createCharacter') },
  { inputs: DIRECTION_AND_SEPARATORS.map((character) => `Notes/a${character}b/new.md`), purposes: ['create'], expected: refused('newFolderCharacter') },
  { inputs: DIRECTION_AND_SEPARATORS.map((character) => `Notes/a${character}b.md`), purposes: ['write'], expected: accepted() },
  {
    inputs: ['Notes/a\u200db.md', 'Notes/\u2699\ufe0f.md', 'Notes/\u{1f468}\u200d\u{1f469}.md', 'Notes/a\u200bb/new.md'],
    purposes: ['create'],
    expected: accepted(),
  },
  { inputs: ['Notes/config/x.md'], purposes: ['read'], config: { configDir: 'config' }, expected: accepted() },
  { inputs: ['~x/a.md'], purposes: ['read'], expected: accepted() },
  { inputs: ['Notes', 'Notes/Sub'], purposes: ['folder'], config: { protectedPaths: ['Notes'] }, expected: accepted() },
  { inputs: ['Private Stuff/a.md'], purposes: ['write', 'create'], config: { protectedPaths: ['Private\u00a0Stuff'] }, expected: refused('protected') },
  { inputs: ['Notes/Agent Rules.md'], purposes: ['write', 'create'], config: { protectedNames: ['Agent\u202fRules.md'] }, expected: refused('protected') },
  { inputs: ['my config/app.md'], purposes: ['read'], config: { configDir: 'my\u00a0config' }, expected: refused('configDir') },
  { inputs: ['Shortcut/keep.md'], purposes: ['write', 'create'], setup: 'stored', config: { protectedPaths: ['Private Stuff'] }, expected: refused('protected') },
  { inputs: ['Shortcut/keep.md'], purposes: ['read'], setup: 'stored', config: { protectedPaths: ['Private Stuff'] }, expected: accepted() },
  { inputs: ['Shortcut/keep.md'], purposes: ['write'], setup: 'stored', expected: accepted() },
  { inputs: ['T/x.md'], purposes: ['read', 'write'], setup: 'stored', expected: refused('trailing') },
  { inputs: ['T'], purposes: ['folder'], setup: 'stored', expected: refused('trailing') },
  { inputs: ['Notes/a.md'], purposes: ['write', 'create'], setup: 'stored', config: { protectedNames: ['Agent Rules.md'] }, expected: refused('protected') },
  { inputs: ['Notes/b.md'], purposes: ['write'], setup: 'stored', config: { protectedNames: ['Agent Rules.md'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['read'], setup: 'stored', config: { protectedNames: ['Agent Rules.md'] }, expected: accepted() },
  { inputs: ['Notes/a.md'], purposes: ['write'], setup: 'stored', config: { protectedNames: [] }, expected: accepted() },
];
