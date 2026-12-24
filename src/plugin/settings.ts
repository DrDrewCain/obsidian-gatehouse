import { DEFAULT_PROTECTED_NAMES, checkPath, isSamePath } from '../core/pathPolicy';
import type { PathPolicyConfig, PathPurpose } from '../core/pathPolicy';
import type { RealPathPort } from '../core/ports';
import { isRecord } from '../core/validate';
import { LEVELS, LIMITS } from '../shared/protocol';
import type { Level } from '../shared/protocol';

export type GatehouseSettings = {
  readonly level: Level;
  readonly protectedNames: readonly string[];
  readonly protectedPaths: readonly string[];
  readonly readableLinkedFolders: readonly string[];
  readonly lessonsFolder: string;
};
export type SettingsList = 'protectedNames' | 'protectedPaths' | 'readableLinkedFolders';

export const DEFAULT_SETTINGS: GatehouseSettings = {
  level: 'off',
  protectedNames: DEFAULT_PROTECTED_NAMES,
  protectedPaths: [],
  readableLinkedFolders: [],
  lessonsFolder: 'Lessons',
};

const NO_BREAK_SPACES = /[\u00a0\u202f]/gu;
const SPACES_AND_SLASHES_AT_ENDS = /^[\s/]+|[\s/]+$/gu;
const PROBE_ROOT = '/vault';
const PROBE_FILE_NAME = 'x.md';
const PROBE_FOLDER = 'x';

const isLevel = (value: unknown): value is Level => LEVELS.some((level) => level === value);

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isPresent = (text: string): boolean => text !== '';

const trimmedEntries = (entries: readonly string[]): readonly string[] => entries.map((entry) => entry.trim()).filter(isPresent);

const listOr = (value: unknown, fallback: readonly string[]): readonly string[] => (isStringList(value) ? trimmedEntries(value) : fallback);

export const parseFolder = (text: string): string => text.replace(SPACES_AND_SLASHES_AT_ENDS, '');

export const parseSettings = (stored: unknown): GatehouseSettings => {
  if (!isRecord(stored)) return DEFAULT_SETTINGS;
  return {
    level: isLevel(stored['level']) ? stored['level'] : DEFAULT_SETTINGS.level,
    protectedNames: listOr(stored['protectedNames'], DEFAULT_SETTINGS.protectedNames),
    protectedPaths: listOr(stored['protectedPaths'], DEFAULT_SETTINGS.protectedPaths),
    readableLinkedFolders: listOr(stored['readableLinkedFolders'], DEFAULT_SETTINGS.readableLinkedFolders),
    lessonsFolder: typeof stored['lessonsFolder'] === 'string' ? parseFolder(stored['lessonsFolder']) : DEFAULT_SETTINGS.lessonsFolder,
  };
};

export const parseAdopted = (stored: unknown): readonly string[] => {
  const paths = isRecord(stored) ? stored['adoptedLessons'] : null;
  return Array.isArray(paths) ? paths.filter((path) => typeof path === 'string').slice(0, LIMITS.adoptedLessons) : [];
};

export const parseList = (text: string): readonly string[] => trimmedEntries(text.split('\n'));

export const acceptedLessonsFolder = (folder: string, policy: PathPolicyConfig, fs: RealPathPort): string | null => {
  const checked = checkPath(folder, 'folder', policy, fs);
  return checked.ok ? checked.value : null;
};

const segmentsOf = (entry: string): readonly string[] => entry.normalize('NFC').split('/').filter(isPresent);

const nothingThere: RealPathPort = {
  vaultRoot: PROBE_ROOT,
  locate: () => ({ kind: 'absent' }),
  listedPaths: () => [],
};

const isRefused = (path: string, purpose: PathPurpose, configDir: string): boolean => {
  const config: PathPolicyConfig = { configDir, protectedNames: [], protectedPaths: [], readableLinkedFolders: [] };
  return !checkPath(path, purpose, config, nothingThere).ok;
};

const probedForm = (entry: string, list: SettingsList): string => {
  const joined = segmentsOf(entry).join('/');
  return list === 'readableLinkedFolders' ? joined : joined.replace(NO_BREAK_SPACES, ' ');
};

const PROBES: Readonly<Record<SettingsList, (probed: string, configDir: string) => boolean>> = {
  protectedNames: (probed, configDir) => isRefused(`${PROBE_FOLDER}/${probed}`, 'write', configDir),
  protectedPaths: (probed, configDir) => isRefused(probed, 'write', configDir) && isRefused(`${probed}/${PROBE_FILE_NAME}`, 'write', configDir),
  readableLinkedFolders: (probed, configDir) => isRefused(probed, 'folder', configDir),
};

const cannotMatch = (entry: string, list: SettingsList, configDir: string): boolean =>
  segmentsOf(entry).length === 0 || PROBES[list](probedForm(entry, list), configDir);

export const entriesThatCannotMatch = (entries: readonly string[], list: SettingsList, configDir: string): readonly string[] =>
  entries.filter((entry) => cannotMatch(entry, list, configDir));

const sameSegments = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((segment, index) => segment === right[index]);

export const unmatchedFolders = (entries: readonly string[], folderPaths: readonly string[]): readonly string[] => {
  const folders = folderPaths.map(segmentsOf);
  return entries.filter((entry) => !folders.some((folder) => sameSegments(segmentsOf(entry), folder)));
};

export const nearTwinOf = (folder: string, folderPaths: readonly string[]): string | null =>
  unmatchedFolders([folder], folderPaths).length === 0 ? null : (folderPaths.find((path) => isSamePath(path, folder)) ?? null);
