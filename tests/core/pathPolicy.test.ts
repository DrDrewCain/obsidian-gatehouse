import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTECTED_NAMES, READ_EXTENSIONS, WRITE_EXTENSIONS, checkPath, normalizeVaultPath } from '../../src/core/pathPolicy';
import type { PathPolicyConfig, PathPurpose } from '../../src/core/pathPolicy';
import type { RealLocation, RealPathPort } from '../../src/core/ports';
import { LIMITS } from '../../src/shared/protocol';
import type { BridgeError } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { createFakeRealPath } from './fakeRealPath';

const fs = createFakeRealPath({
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
});

const aliases = createFakeRealPath({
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
});

const stored = createFakeRealPath({
  root: '/vault',
  files: ['/vault/Private\u00a0Stuff/keep.md', '/vault/Tail\u00a0/x.md', '/vault/Notes/a.md', '/vault/Notes/b.md'],
  links: {
    '/vault/Shortcut': '/vault/Private\u00a0Stuff',
    '/vault/T': '/vault/Tail\u00a0',
    '/vault/Agent\u202fRules.md': '/vault/Notes/a.md',
  },
});

type Setup = 'fixture' | 'aliases' | 'stored';
const SETUPS: Readonly<Record<Setup, RealPathPort>> = { fixture: fs, aliases, stored };

const DEFAULTS: PathPolicyConfig = {
  configDir: '.obsidian',
  protectedNames: DEFAULT_PROTECTED_NAMES,
  protectedPaths: [],
  readableLinkedFolders: [],
};

const RULES = {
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

type Rule = keyof typeof RULES;
type Labelled = { readonly label: string; readonly value: unknown };
type Input = string | Labelled;
type Expected = { readonly kind: 'accepted'; readonly as?: string } | { readonly kind: 'refused'; readonly rule: Rule };
type Row = {
  readonly inputs: readonly Input[];
  readonly purposes: readonly PathPurpose[];
  readonly config?: Partial<PathPolicyConfig>;
  readonly setup?: Setup;
  readonly expected: Expected;
};
type Case = {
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

const show = (value: unknown): string =>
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

const expand = (row: Row): readonly Case[] =>
  row.inputs.flatMap((input) =>
    row.purposes.map((purpose) => ({
      title: `${purpose} ${labelOf(input)}${row.setup === undefined ? '' : ` on ${row.setup}`}${row.config === undefined ? '' : ` with ${show(row.config)}`} is ${expectedLabel(input, row.expected)}`,
      input: valueOf(input),
      purpose,
      config: { ...DEFAULTS, ...row.config },
      port: SETUPS[row.setup ?? 'fixture'],
      expected: expectedResult(input, row.expected),
    })),
  );

const EVERY_PURPOSE: readonly PathPurpose[] = ['read', 'write', 'create', 'folder'];
const NEW_NAME_CHARACTERS: readonly string[] = ['*', '"', '<', '>', ':', '|', '?', '#', '^', '[', ']'];
const DIRECTION_AND_SEPARATORS: readonly string[] = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x2028, 0x2029,
].map((codePoint) => String.fromCodePoint(codePoint));

const ROWS: readonly Row[] = [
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

const CASES = ROWS.flatMap(expand);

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
