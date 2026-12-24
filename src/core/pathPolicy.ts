import { LIMITS } from '../shared/protocol';
import type { BridgeError } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { RealPathPort } from './ports';
import { isWellFormed, utf8Length } from './utf8';

export type PathPurpose = 'read' | 'write' | 'create' | 'folder';
export type PathPolicyConfig = {
  readonly configDir: string;
  readonly protectedNames: readonly string[];
  readonly protectedPaths: readonly string[];
  readonly readableLinkedFolders: readonly string[];
};

type Segments = readonly string[];
type Rule = (segments: Segments, purpose: PathPurpose, config: PathPolicyConfig) => BridgeError | undefined;

export const READ_EXTENSIONS: readonly string[] = ['md', 'canvas', 'base'];
export const WRITE_EXTENSIONS: readonly string[] = ['md'];
export const DEFAULT_PROTECTED_NAMES: readonly string[] = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];

const CONTROL_CHARACTER = /\p{Cc}/u;
const NO_BREAK_SPACE = /[\u00a0\u202f]/u;
const NO_BREAK_SPACES = /[\u00a0\u202f]/gu;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const NUSKHURI = /[\u2d00-\u2d2d]/gu;
const NUSKHURI_TO_MKHEDRULI = 0x1c30;
const CREATE_FORBIDDEN_CHARACTERS: readonly string[] = ['*', '"', '<', '>', ':', '|', '?', '#', '^', '[', ']'];
const DIRECTION_OR_SEPARATOR = /[\p{Bidi_Control}\p{Zl}\p{Zp}]/u;
const FILE_SCHEME = 'file:';

const badRequest = (message: string): BridgeError => ({ code: 'BAD_REQUEST', message });
const forbidden = (message: string): BridgeError => ({ code: 'FORBIDDEN_PATH', message });

const SHAPE = badRequest(`The path must be a string of 1 to ${LIMITS.maxPathLength} characters.`);
const CHARACTER = badRequest('The path must not hold a lone surrogate, a control character or a backslash.');
const NO_BREAK = badRequest('The path must not hold a no-break space.');
const RELATIVE = badRequest('The path must be relative to the vault.');
const SEGMENT = badRequest('The path must not have an empty segment or a segment of . or ..');
const SEGMENT_BYTES = badRequest(`Every segment of the path must be at most ${LIMITS.maxSegmentBytes} bytes in UTF-8.`);
const HIDDEN = forbidden('The path goes through a hidden file or folder.');
const CONFIG_DIR = forbidden('The path is inside the configuration folder.');
const TRAILING = forbidden('A segment of the path ends with a space or a dot.');
const NO_FILE_NAME = forbidden('The path has no file name.');
const NOT_READABLE = forbidden('Only notes, canvases and bases can be read.');
const NOT_WRITABLE = forbidden('Only Markdown notes can be changed.');
const PROTECTED = forbidden('The path is protected from changes.');
const CREATE_CHARACTER = forbidden('The file name holds a character that a new note cannot have.');
const UNRESOLVED = forbidden('The path goes through a link whose target cannot be found.');
const OUTSIDE = forbidden('The path leads outside the vault.');
const OUTSIDE_CHANGE = forbidden('A path that leads outside the vault cannot be changed.');
const LINKED_FOLDER_MISSING = forbidden('The linked folder cannot be found.');
const NOT_UNDER_LINKED_FOLDER = forbidden('The path leads outside its linked folder.');
const INVISIBLE_ONLY = forbidden('A segment of the path holds only invisible characters.');
const NEW_FOLDER_CHARACTER = forbidden('A folder that would be made holds a character that a new folder cannot have.');

const toNfc = (text: string): string => text.normalize('NFC');

const withoutIgnorables = (text: string): string => text.replace(DEFAULT_IGNORABLE, '');

const withPlainSpaces = (text: string): string => text.replace(NO_BREAK_SPACES, ' ');

const foldCase = (text: string): string => toNfc(toNfc(text).toLowerCase().toUpperCase().toLowerCase());

const toMkhedruli = (letter: string): string => String.fromCharCode(letter.charCodeAt(0) - NUSKHURI_TO_MKHEDRULI);

const judged = (text: string): string => foldCase(withPlainSpaces(withoutIgnorables(text))).replace(NUSKHURI, toMkhedruli);

const isPresent = (segment: string): boolean => segment !== '';

const entrySegments = (entry: string): Segments => toNfc(entry).split('/').filter(isPresent);

const judgedEntrySegments = (entry: string): Segments => entrySegments(entry).map(judged).filter(isPresent);

const startsWithSegments = (path: Segments, entry: Segments): boolean =>
  entry.length > 0 && entry.length <= path.length && entry.every((segment, index) => segment === path[index]);

const endsWithSegments = (path: Segments, entry: Segments): boolean =>
  entry.length > 0 && entry.length <= path.length && entry.every((segment, index) => segment === path[path.length - entry.length + index]);

const equalsSegments = (path: Segments, entry: Segments): boolean => entry.length === path.length && startsWithSegments(path, entry);

export const isSamePath = (left: string, right: string): boolean => equalsSegments(judgedEntrySegments(left), judgedEntrySegments(right));

const beginsWithFileScheme = (segment: string | undefined): boolean => segment !== undefined && judged(segment).startsWith(FILE_SCHEME);

const formRefusal = (path: string): BridgeError | undefined => {
  if (path.length === 0 || path.length > LIMITS.maxPathLength) return SHAPE;
  if (!isWellFormed(path) || CONTROL_CHARACTER.test(path) || path.includes('\\')) return CHARACTER;
  if (NO_BREAK_SPACE.test(path)) return NO_BREAK;
  const segments = path.split('/');
  if (path.startsWith('/') || segments[0] === '~' || beginsWithFileScheme(segments[0])) return RELATIVE;
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return SEGMENT;
  if (segments.some((segment) => utf8Length(segment) > LIMITS.maxSegmentBytes)) return SEGMENT_BYTES;
  return undefined;
};

export const normalizeVaultPath = (input: unknown): Result<string, BridgeError> => {
  if (typeof input !== 'string') return err(SHAPE);
  const sentRefusal = formRefusal(input);
  if (sentRefusal !== undefined) return err(sentRefusal);
  const normalized = toNfc(input);
  const normalizedRefusal = formRefusal(normalized);
  return normalizedRefusal === undefined ? ok(normalized) : err(normalizedRefusal);
};

const extensionOf = (fileName: string): string | undefined => {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? undefined : fileName.slice(dot + 1);
};

export const hasExtension = (fileName: string | undefined, allowed: readonly string[]): boolean => {
  const extension = fileName === undefined ? undefined : extensionOf(fileName);
  return extension !== undefined && allowed.includes(extension.toLowerCase());
};

const isChange = (purpose: PathPurpose): boolean => purpose !== 'read' && purpose !== 'folder';

const invisibleOnlyRule: Rule = (segments) => (segments.some((segment) => withoutIgnorables(segment) === '') ? INVISIBLE_ONLY : undefined);

const hiddenRule: Rule = (segments) =>
  segments.some((segment) => withoutIgnorables(segment).startsWith('.')) ? HIDDEN : undefined;

const configDirRule: Rule = (segments, _purpose, config) => {
  const first = segments[0];
  return first !== undefined && judged(first) === judged(config.configDir) ? CONFIG_DIR : undefined;
};

const endsWithSpaceOrDot = (segment: string): boolean => {
  const visible = withPlainSpaces(withoutIgnorables(segment));
  return visible.endsWith(' ') || visible.endsWith('.');
};

const trailingRule: Rule = (segments) => (segments.some(endsWithSpaceOrDot) ? TRAILING : undefined);

const fileNameRule: Rule = (segments, purpose) => (purpose !== 'folder' && segments.length === 0 ? NO_FILE_NAME : undefined);

const extensionRule: Rule = (segments, purpose) => {
  if (purpose === 'folder') return undefined;
  if (purpose === 'read') return hasExtension(segments.at(-1), READ_EXTENSIONS) ? undefined : NOT_READABLE;
  return hasExtension(segments.at(-1), WRITE_EXTENSIONS) ? undefined : NOT_WRITABLE;
};

const protectedRule: Rule = (segments, purpose, config) => {
  if (!isChange(purpose)) return undefined;
  const judgedPath = segments.map(judged);
  const isProtectedName = config.protectedNames.some((entry) => endsWithSegments(judgedPath, judgedEntrySegments(entry)));
  const isProtectedPath = config.protectedPaths.some((entry) => startsWithSegments(judgedPath, judgedEntrySegments(entry)));
  return isProtectedName || isProtectedPath ? PROTECTED : undefined;
};

const cannotBeNewName = (name: string): boolean =>
  CREATE_FORBIDDEN_CHARACTERS.some((character) => name.includes(character)) || DIRECTION_OR_SEPARATOR.test(name);

const createCharacterRule: Rule = (segments, purpose) => {
  const fileName = segments.at(-1);
  if (purpose !== 'create' || fileName === undefined) return undefined;
  return cannotBeNewName(fileName) ? CREATE_CHARACTER : undefined;
};

const RULES: readonly Rule[] = [
  invisibleOnlyRule,
  hiddenRule,
  configDirRule,
  trailingRule,
  fileNameRule,
  extensionRule,
  protectedRule,
  createCharacterRule,
];

const ruleRefusal = (segments: Segments, purpose: PathPurpose, config: PathPolicyConfig): BridgeError | undefined =>
  RULES.reduce<BridgeError | undefined>((refusal, rule) => refusal ?? rule(segments, purpose, config), undefined);

const joinPath = (base: string, segments: Segments): string => [base, ...segments].join('/');

const segmentsUnder = (base: string, path: string): Segments | undefined => {
  if (base === '') return undefined;
  const baseParts = base.split('/');
  const pathParts = path.split('/');
  if (pathParts.length < baseParts.length) return undefined;
  if (!baseParts.every((part, index) => part === pathParts[index])) return undefined;
  return pathParts.slice(baseParts.length).map(toNfc);
};

const FILE_SYSTEM_ROOT = '/';

const isLeadingPart = (path: Segments, part: Segments): boolean =>
  part.length <= path.length && part.every((segment, index) => segment === path[index]);

const judgedRealSegments = (realPath: string): Segments => realPath.split('/').filter(isPresent).map((segment) => judged(toNfc(segment)));

const listedSegments = (listed: string): Segments => listed.split('/').filter(isPresent);

const protectsOtherName = (
  listed: string,
  judgedRealPath: Segments,
  judgedNames: readonly Segments[],
  judgedPaths: readonly Segments[],
  fs: RealPathPort,
): boolean => {
  const segments = listedSegments(listed);
  const judgedListed = segments.map((segment) => judged(toNfc(segment)));
  const byName = judgedNames.some((entry) => endsWithSegments(judgedListed, entry));
  const byPath = judgedPaths.some((entry) => equalsSegments(judgedListed, entry));
  if (!byName && !byPath) return false;
  const location = fs.locate(joinPath(fs.vaultRoot, segments));
  if (location.kind !== 'real' || location.path === '') return false;
  const answer = judgedRealSegments(location.path);
  const liesAtOrUnder = isLeadingPart(judgedRealPath, answer);
  return (byPath && liesAtOrUnder) || (byName && liesAtOrUnder && answer.length === judgedRealPath.length);
};

const otherNameRefusal = (realPath: string, purpose: PathPurpose, config: PathPolicyConfig, fs: RealPathPort): BridgeError | undefined => {
  if (!isChange(purpose)) return undefined;
  const judgedNames = config.protectedNames.map(judgedEntrySegments);
  const judgedPaths = config.protectedPaths.map(judgedEntrySegments);
  const judgedRealPath = judgedRealSegments(realPath);
  return fs.listedPaths().some((listed) => protectsOtherName(listed, judgedRealPath, judgedNames, judgedPaths, fs)) ? PROTECTED : undefined;
};

const newFolderRefusal = (segments: Segments, located: number, purpose: PathPurpose): BridgeError | undefined =>
  purpose === 'create' && segments.slice(located, -1).some(cannotBeNewName) ? NEW_FOLDER_CHARACTER : undefined;

type RealPath = { readonly path: string; readonly located: number };

const realPathOf = (segments: Segments, fs: RealPathPort): Result<RealPath, BridgeError> => {
  for (let located = segments.length; located > 0; located -= 1) {
    const location = fs.locate(joinPath(fs.vaultRoot, segments.slice(0, located)));
    if (location.kind === 'unresolved') return err(UNRESOLVED);
    if (location.kind === 'real') return ok({ path: joinPath(location.path, segments.slice(located)), located });
  }
  return ok({ path: joinPath(fs.vaultRoot, segments), located: 0 });
};

export const realPlace = (path: string, fs: RealPathPort): string | null => {
  const real = realPathOf(entrySegments(path), fs);
  return real.ok ? judgedEntrySegments(real.value.path).join('/') : null;
};

const linkedFolderRefusal = (
  entryLength: number,
  segments: Segments,
  realPath: string,
  purpose: PathPurpose,
  config: PathPolicyConfig,
  fs: RealPathPort,
): BridgeError | undefined => {
  const location = fs.locate(joinPath(fs.vaultRoot, segments.slice(0, entryLength)));
  if (location.kind !== 'real') return LINKED_FOLDER_MISSING;
  if (location.path === FILE_SYSTEM_ROOT) return NOT_UNDER_LINKED_FOLDER;
  const relative = segmentsUnder(location.path, realPath);
  if (relative === undefined) return NOT_UNDER_LINKED_FOLDER;
  return ruleRefusal(relative, purpose, config);
};

const outsideRefusal = (
  segments: Segments,
  realPath: string,
  purpose: PathPurpose,
  config: PathPolicyConfig,
  fs: RealPathPort,
): BridgeError | undefined => {
  if (isChange(purpose)) return OUTSIDE_CHANGE;
  const refusals = config.readableLinkedFolders
    .map(entrySegments)
    .filter((entry) => startsWithSegments(segments, entry))
    .map((entry) => linkedFolderRefusal(entry.length, segments, realPath, purpose, config, fs));
  if (refusals.some((refusal) => refusal === undefined)) return undefined;
  return refusals[0] ?? OUTSIDE;
};

const realLocationRefusal = (
  segments: Segments,
  purpose: PathPurpose,
  config: PathPolicyConfig,
  fs: RealPathPort,
): BridgeError | undefined => {
  const realPath = realPathOf(segments, fs);
  if (!realPath.ok) return realPath.error;
  const { path, located } = realPath.value;
  const insideRoot = segmentsUnder(fs.vaultRoot, path);
  if (insideRoot === undefined) return outsideRefusal(segments, path, purpose, config, fs);
  return ruleRefusal(insideRoot, purpose, config) ?? newFolderRefusal(segments, located, purpose) ?? otherNameRefusal(path, purpose, config, fs);
};

export const checkPath = (
  input: unknown,
  purpose: PathPurpose,
  config: PathPolicyConfig,
  fs: RealPathPort,
): Result<string, BridgeError> => {
  const form = normalizeVaultPath(input);
  if (!form.ok) return form;
  const segments = form.value.split('/');
  const refusal = ruleRefusal(segments, purpose, config) ?? realLocationRefusal(segments, purpose, config, fs);
  return refusal === undefined ? ok(form.value) : err(refusal);
};
