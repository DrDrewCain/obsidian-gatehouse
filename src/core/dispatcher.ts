import { INTERNAL_MESSAGE, LIMITS, PROTOCOL_VERSION } from '../shared/protocol';
import type {
  BridgeError,
  ChangeSummary,
  ChangesListResult,
  InsertParams,
  Level,
  ListParams,
  ListResult,
  MarkParams,
  MarkResult,
  Method,
  NoteEntry,
  OpenResult,
  ReadParams,
  ReadResult,
  RecallParams,
  RecallResult,
  RememberParams,
  RememberResult,
  ReplaceParams,
  ReviewParams,
  ReviewResult,
  SearchMatch,
  SearchParams,
  SearchResult,
  SetPropertyParams,
  UndoResult,
  VaultInfoResult,
  WriteResult,
} from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { adoptedAt, lessonAt } from './adoption';
import type { AdoptedLessons, Belief } from './adoption';
import { PERSON } from './events';
import type { LiveEvent, Origin } from './events';
import { sha256Hex } from './hash';
import { createJournal } from './journal';
import type { Journal, JournalEntry, NewJournalEntry } from './journal';
import {
  bestLessons,
  draftRefusal,
  lessonText,
  linksBack,
  markLesson,
  matchLesson,
  nextLevelOf,
  noteRefusal,
  readTally,
  reviewEntry,
  reviewGroups,
  tidyText,
} from './lessons';
import type { Lesson, LessonDraft, LessonNote, ReviewEntry, ScoredLesson } from './lessons';
import { allows, requiredLevel } from './levels';
import { checkPath } from './pathPolicy';
import type { PathPolicyConfig } from './pathPolicy';
import type { Clock, NoteStat, RealPathPort, VaultPort } from './ports';
import { isMethod, parseParams } from './schemas';
import type { ParsedRequest } from './schemas';
import { matchNote, splitQuery } from './search';
import { appendText, insertAfterHeading, readSection, replaceOnce, truncateUtf8 } from './textOps';
import { utf8Length } from './utf8';
import { isRecord } from './validate';

export type DispatcherDeps = {
  readonly vault: VaultPort;
  readonly fs: RealPathPort;
  readonly clock: Clock;
  readonly policy: () => PathPolicyConfig;
  readonly lessonsFolder: () => string | null;
  readonly adopted: AdoptedLessons;
  readonly level: () => Level;
  readonly pluginVersion: string;
  readonly newId: () => string;
  readonly onEvent: (event: LiveEvent) => void;
};
export type Handled = { readonly outcome: Result<unknown, BridgeError>; readonly path: string | null; readonly changeId: string | null };
export type Asker = { readonly name: string; readonly session: string };
export type Unadopted = { readonly count: number; readonly isWhole: boolean };
export type Dispatcher = {
  readonly handle: (asker: Asker, method: string, params: unknown) => Promise<Handled>;
  readonly changes: (limit: number) => readonly ChangeSummary[];
  readonly undo: (id: string) => Promise<Result<UndoResult, BridgeError>>;
  readonly undoLatest: () => Promise<Result<UndoResult, BridgeError>>;
  readonly unadopted: () => Promise<Unadopted>;
  readonly clear: () => void;
};

type DispatchMethod = Exclude<Method, 'hello'>;
type Done<T> = { readonly outcome: Result<T, BridgeError>; readonly changeId: string | null };
type Work<T> = { readonly path: string | null; readonly heading: string | null; readonly run: () => Promise<Done<T>> };
type Settled<T> = { readonly outcome: Result<T, BridgeError>; readonly path: string | null; readonly changeId: string | null };
type Actor = { readonly origin: Origin; readonly client: string };
type Context = { readonly deps: DispatcherDeps; readonly journal: Journal; readonly asker: Asker; readonly level: Level };
type Candidate = { readonly note: NoteStat; readonly path: string };
type Draft = Pick<NewJournalEntry, 'id' | 'time' | 'client' | 'session' | 'method' | 'path'>;
type Landed = { readonly before: string | null; readonly after: string };
type Landing<T> = {
  readonly path: string;
  readonly isKept: boolean;
  readonly check: () => Promise<Result<unknown, BridgeError>>;
  readonly write: () => Promise<Result<T, BridgeError>>;
};
type Change = (current: string) => Result<string, BridgeError>;
type LessonParts = Pick<LessonDraft, 'title' | 'statement' | 'evidence'>;
type UndoPlan = { readonly kind: 'trash' } | { readonly kind: 'restore'; readonly before: string };
type Queue = <T>(task: () => Promise<T>) => Promise<T>;

const INTERNAL: BridgeError = { code: 'INTERNAL', message: INTERNAL_MESSAGE };
const UNKNOWN_METHOD: BridgeError = { code: 'BAD_REQUEST', message: 'The method is not known.' };
const HELLO_AGAIN: BridgeError = { code: 'BAD_REQUEST', message: 'hello is sent only once, when the connection opens.' };
const LEVEL_TOO_LOW: BridgeError = { code: 'LEVEL_TOO_LOW', message: 'The current level does not allow this method.' };
const NOTE_NOT_FOUND: BridgeError = { code: 'NOT_FOUND', message: 'No note is at the path.' };
const ALREADY_EXISTS: BridgeError = { code: 'ALREADY_EXISTS', message: 'Something is already at the path.' };
const TOO_LARGE: BridgeError = { code: 'TOO_LARGE', message: `A note may be at most ${LIMITS.maxNoteBytes} bytes after a change.` };
const PROPERTY_TOO_LARGE: BridgeError = {
  code: 'TOO_LARGE',
  message: `Properties can be set only on a note of at most ${LIMITS.maxNoteBytes - LIMITS.maxAdditionBytes} bytes.`,
};
const HASH_CONFLICT: BridgeError = { code: 'CONFLICT', message: 'The note does not have the expected sha256.' };
const CHANGE_NOT_FOUND: BridgeError = { code: 'NOT_FOUND', message: 'No change has that id.' };
const NOTHING_TO_UNDO: BridgeError = { code: 'NOT_FOUND', message: 'There is no change to undo.' };
const ALREADY_UNDONE: BridgeError = { code: 'CONFLICT', message: 'The change has already been undone.' };
const BEFORE_DROPPED: BridgeError = { code: 'CONFLICT', message: 'The earlier content of the change is no longer kept.' };
const CHANGED_SINCE: BridgeError = { code: 'CONFLICT', message: 'The note has changed since the change was made.' };

const LESSONS_OFF: BridgeError = { code: 'NOT_FOUND', message: 'Lessons are switched off.' };
const NOT_IN_LESSONS: BridgeError = { code: 'FORBIDDEN_PATH', message: 'The path is not in the lessons folder.' };
const SAME_SOURCE: BridgeError = { code: 'BAD_REQUEST', message: 'The same source is named twice.' };
const SOURCE_NOT_FOUND: BridgeError = { code: 'NOT_FOUND', message: 'No note is at the path of a source.' };
const TOO_MANY_LESSONS: BridgeError = { code: 'CONFLICT', message: 'Too many lessons are adopted.' };
const SOURCE_NOT_LINKABLE: BridgeError = { code: 'CONFLICT', message: 'A source has a name that a link cannot lead back to.' };

const ignore = (): void => undefined;

const createQueue = (): Queue => {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.then(ignore, ignore);
    return result;
  };
};

const answer = <T>(outcome: Result<T, BridgeError>): Done<T> => ({ outcome, changeId: null });

const refusal = <T>(error: BridgeError): Done<T> => ({ outcome: err(error), changeId: null });

const timeOf = (clock: Clock): string => new Date(clock.now()).toISOString();

const raise = (deps: DispatcherDeps, event: (time: string) => LiveEvent): boolean => {
  try {
    deps.onEvent(event(timeOf(deps.clock)));
    return true;
  } catch {
    return false;
  }
};

const announce = <T>(deps: DispatcherDeps, actor: Actor, method: DispatchMethod, work: Work<T>): boolean =>
  raise(deps, (time) => ({ kind: 'request', time, ...actor, method, path: work.path, heading: work.heading }));

const conclude = <T>(deps: DispatcherDeps, actor: Actor, method: DispatchMethod | 'unknown', settled: Settled<T>): Settled<T> => {
  const { outcome, path, changeId } = settled;
  raise(deps, (time) => ({ kind: 'result', time, ...actor, method, path, ok: outcome.ok, code: outcome.ok ? null : outcome.error.code, changeId }));
  return settled;
};

const admitSafely = <T>(admit: () => Result<Work<T>, BridgeError>): Result<Work<T>, BridgeError> => {
  try {
    return admit();
  } catch {
    return err(INTERNAL);
  }
};

const runSafely = async <T>(work: Work<T>): Promise<Done<T>> => {
  try {
    return await work.run();
  } catch {
    return refusal(INTERNAL);
  }
};

const METHODS_WITH_PATH: readonly string[] = ['notes.read', 'notes.open', 'notes.create', 'notes.append', 'notes.insertAfterHeading', 'notes.replace', 'notes.setProperty', 'lessons.mark'] satisfies readonly DispatchMethod[];

const pathGivenIn = (method: string, params: unknown): string | null => {
  const path = METHODS_WITH_PATH.includes(method) && isRecord(params) ? params['path'] : null;
  return typeof path === 'string' && path !== '' && path.length <= LIMITS.maxPathLength ? path : null;
};

const settle = async <T>(
  deps: DispatcherDeps,
  actor: Actor,
  method: DispatchMethod,
  givenPath: string | null,
  admit: () => Result<Work<T>, BridgeError>,
): Promise<Settled<T>> => {
  const admitted = admitSafely(admit);
  if (!admitted.ok) return conclude(deps, actor, method, { outcome: admitted, path: givenPath, changeId: null });
  const work = admitted.value;
  if (actor.origin === 'agent') announce(deps, actor, method, work);
  const done = await runSafely(work);
  return conclude(deps, actor, method, { outcome: done.outcome, path: work.path, changeId: done.changeId });
};

const unaddressed = <T>(run: () => Promise<Done<T>>): Work<T> => ({ path: null, heading: null, run });

const guardedPolicy = (deps: DispatcherDeps): PathPolicyConfig => {
  const policy = deps.policy();
  const lessonsFolder = deps.lessonsFolder();
  return lessonsFolder === null ? policy : { ...policy, protectedPaths: [...policy.protectedPaths, lessonsFolder] };
};

const admitPath = <T>(
  context: Context,
  input: string,
  purpose: 'read' | 'write' | 'create',
  heading: string | undefined,
  work: (path: string) => Promise<Done<T>>,
): Result<Work<T>, BridgeError> => {
  const { deps } = context;
  const path = checkPath(input, purpose, purpose === 'read' ? deps.policy() : guardedPolicy(deps), deps.fs);
  if (!path.ok) return path;
  return ok({ path: path.value, heading: heading ?? null, run: () => work(path.value) });
};

const admitFolder = <T>(
  context: Context,
  input: string | undefined,
  work: (folder: string | null, policy: PathPolicyConfig) => Promise<Done<T>>,
): Result<Work<T>, BridgeError> => {
  const policy = context.deps.policy();
  if (input === undefined) return ok(unaddressed(() => work(null, policy)));
  const folder = checkPath(input, 'folder', policy, context.deps.fs);
  if (!folder.ok) return folder;
  return ok({ path: folder.value, heading: null, run: () => work(folder.value, policy) });
};

const vaultInfo = async ({ deps, level }: Context): Promise<Done<VaultInfoResult>> =>
  answer(
    ok({
      vaultName: deps.vault.name,
      level,
      pluginVersion: deps.pluginVersion,
      protocol: PROTOCOL_VERSION,
      noteCount: deps.vault.listNotes().length,
      limits: { maxNoteBytes: LIMITS.maxNoteBytes, listMax: LIMITS.listMax, searchMax: LIMITS.searchMax },
    }),
  );

const byPath = (left: Candidate, right: Candidate): number => {
  if (left.path < right.path) return -1;
  return left.path > right.path ? 1 : 0;
};

const isInScope = (path: string, folder: string | null, recursive: boolean): boolean => {
  const prefix = folder === null ? '' : `${folder}/`;
  return path.startsWith(prefix) && (recursive || !path.slice(prefix.length).includes('/'));
};

const candidatesIn = (vault: VaultPort, folder: string | null, recursive: boolean): readonly Candidate[] =>
  vault
    .listNotes()
    .map((note) => ({ note, path: note.path.normalize('NFC') }))
    .filter((candidate) => isInScope(candidate.path, folder, recursive))
    .sort(byPath);

const readablePath = (candidate: Candidate, policy: PathPolicyConfig, fs: RealPathPort): string | null => {
  const path = checkPath(candidate.path, 'read', policy, fs);
  return path.ok ? path.value : null;
};

const listNotes = async (context: Context, params: ListParams, folder: string | null, policy: PathPolicyConfig): Promise<Done<ListResult>> => {
  const { cursor } = params;
  const limit = params.limit ?? LIMITS.listDefault;
  const remaining = candidatesIn(context.deps.vault, folder, params.recursive ?? true).filter(
    (candidate) => cursor === undefined || candidate.path > cursor,
  );
  const notes: NoteEntry[] = [];
  let looked = 0;
  for (const candidate of remaining) {
    if (notes.length === limit) break;
    looked += 1;
    const path = readablePath(candidate, policy, context.deps.fs);
    if (path !== null) notes.push({ path, size: candidate.note.size, mtime: candidate.note.mtime });
  }
  const last = notes.at(-1);
  const more = notes.length === limit && looked < remaining.length;
  return answer(ok(more && last !== undefined ? { notes, nextCursor: last.path } : { notes }));
};

const matchCandidate = async (
  context: Context,
  candidate: Candidate,
  terms: readonly string[],
  policy: PathPolicyConfig,
): Promise<SearchMatch | null> => {
  if (candidate.note.size > LIMITS.maxNoteBytes) return null;
  const path = readablePath(candidate, policy, context.deps.fs);
  if (path === null) return null;
  const lines = matchNote(path, await context.deps.vault.read(path), terms);
  return lines === null ? null : { path, lines };
};

const searchNotes = async (
  context: Context,
  params: SearchParams,
  folder: string | null,
  policy: PathPolicyConfig,
): Promise<Done<SearchResult>> => {
  const { clock, vault } = context.deps;
  const started = clock.now();
  const terms = splitQuery(params.query);
  const limit = params.limit ?? LIMITS.searchDefault;
  const matches: SearchMatch[] = [];
  for (const [index, candidate] of candidatesIn(vault, folder, true).entries()) {
    const stops = matches.length === limit || index === LIMITS.searchMaxNotes || clock.now() - started >= LIMITS.searchBudgetMs;
    if (stops) return answer(ok({ matches, truncated: true }));
    const match = await matchCandidate(context, candidate, terms, policy);
    if (match !== null) matches.push(match);
  }
  return answer(ok({ matches, truncated: false }));
};

const readNote = async ({ deps }: Context, path: string, params: ReadParams): Promise<Done<ReadResult>> => {
  const stat = deps.vault.stat(path);
  if (stat === null) return refusal(NOTE_NOT_FOUND);
  const content = await deps.vault.read(path);
  const part = params.heading === undefined ? ok(content) : readSection(content, params.heading);
  if (!part.ok) return refusal(part.error);
  const cut = truncateUtf8(part.value, params.maxBytes ?? LIMITS.maxNoteBytes);
  return answer(
    ok({ path, content: cut.text, truncated: cut.truncated, size: utf8Length(content), mtime: stat.mtime, sha256: sha256Hex(content) }),
  );
};

const openNote = async ({ deps }: Context, path: string, heading: string | undefined): Promise<Done<OpenResult>> => {
  if (deps.vault.stat(path) === null) return refusal(NOTE_NOT_FOUND);
  await deps.vault.open(path, heading ?? null);
  return answer(ok({ path, opened: true }));
};

const draftOf = ({ deps, asker }: Context, method: DispatchMethod, path: string): Draft => ({
  id: deps.newId(),
  time: timeOf(deps.clock),
  client: asker.name,
  session: asker.session,
  method,
  path,
});

const land = async <T>(deps: DispatcherDeps, { path, isKept, check, write }: Landing<T>): Promise<Result<T, BridgeError>> => {
  const left = isKept ? [] : adoptedAt(deps.adopted, path, deps.fs);
  if (left.length > 0) {
    const checked = await check();
    if (!checked.ok) return checked;
    await deps.adopted.drop(left);
  }
  return write();
};

const isLessonsOwn = (method: Method): boolean => method === 'lessons.remember' || method === 'lessons.mark';

const carryOut = async <T>(
  context: Context,
  method: DispatchMethod,
  path: string,
  landing: Pick<Landing<Landed>, 'check' | 'write'>,
  resultOf: (written: WriteResult, after: string) => T,
): Promise<Done<T>> => {
  const { deps, journal } = context;
  const draft = draftOf(context, method, path);
  const landed = await land(deps, { ...landing, path, isKept: isLessonsOwn(method) });
  if (!landed.ok) return refusal(landed.error);
  const { before, after } = landed.value;
  const entry: NewJournalEntry = { ...draft, created: before === null, before, afterSha256: sha256Hex(after) };
  journal.add(entry);
  return { outcome: ok(resultOf({ path, changeId: entry.id, sha256: entry.afterSha256 }, after)), changeId: entry.id };
};

const accept = (): Promise<Result<unknown, BridgeError>> => Promise.resolve(ok(null));

const createNote = async <T>(
  context: Context,
  method: DispatchMethod,
  path: string,
  content: string,
  resultOf: (written: WriteResult) => T,
): Promise<Done<T>> => {
  const { vault, fs } = context.deps;
  if (vault.exists(path) || fs.locate(`${fs.vaultRoot}/${path}`).kind !== 'absent') return refusal(ALREADY_EXISTS);
  const write = async (): Promise<Result<Landed, BridgeError>> => {
    await vault.create(path, content);
    return ok({ before: null, after: content });
  };
  return carryOut(context, method, path, { check: accept, write }, resultOf);
};

const withinNoteSize = (changed: Result<string, BridgeError>): Result<string, BridgeError> =>
  changed.ok && utf8Length(changed.value) > LIMITS.maxNoteBytes ? err(TOO_LARGE) : changed;

const appending =
  (content: string): Change =>
  (current) =>
    ok(appendText(current, content));

const inserting =
  ({ heading, content, position }: InsertParams): Change =>
  (current) =>
    insertAfterHeading(current, heading, content, position ?? 'end');

const replacing =
  ({ oldText, newText, expectedSha256 }: ReplaceParams): Change =>
  (current) =>
    expectedSha256 !== undefined && sha256Hex(current) !== expectedSha256 ? err(HASH_CONFLICT) : replaceOnce(current, oldText, newText);

const asWritten = (written: WriteResult): WriteResult => written;

const asMarked = (written: WriteResult, after: string): MarkResult => ({ ...written, ...readTally(after) });

const changeNote = async <T>(
  context: Context,
  method: DispatchMethod,
  path: string,
  change: Change,
  resultOf: (written: WriteResult, after: string) => T,
): Promise<Done<T>> => {
  const { vault } = context.deps;
  if (vault.stat(path) === null) return refusal(NOTE_NOT_FOUND);
  const bounded: Change = (current) => withinNoteSize(change(current));
  const check = async (): Promise<Result<string, BridgeError>> => bounded(await vault.read(path));
  return carryOut(context, method, path, { check, write: () => vault.modify(path, bounded) }, resultOf);
};

const setProperty = async (context: Context, path: string, { key, value }: SetPropertyParams): Promise<Done<WriteResult>> => {
  const { vault } = context.deps;
  const stat = vault.stat(path);
  if (stat === null) return refusal(NOTE_NOT_FOUND);
  if (stat.size + LIMITS.maxAdditionBytes > LIMITS.maxNoteBytes) return refusal(PROPERTY_TOO_LARGE);
  const write = async (): Promise<Result<Landed, BridgeError>> => ok(await vault.setProperty(path, key, value));
  return carryOut(context, 'notes.setProperty', path, { check: accept, write }, asWritten);
};

const beliefIn = (deps: DispatcherDeps, folder: string): Belief => ({ folder, isAdopted: deps.adopted.has });

const visitLessons = async (
  deps: DispatcherDeps,
  belief: Belief,
  policy: PathPolicyConfig,
  started: number,
  visit: (note: LessonNote) => void,
): Promise<boolean> => {
  for (const [index, { note, path }] of candidatesIn(deps.vault, belief.folder, true).entries()) {
    if (index === LIMITS.lessonMaxNotes || deps.clock.now() - started >= LIMITS.lessonBudgetMs) return true;
    if (note.size > LIMITS.maxNoteBytes || readablePath({ note, path }, policy, deps.fs) === null) continue;
    const lesson = lessonAt(belief, path, await deps.vault.read(path));
    if (lesson !== null) visit({ path, mtime: note.mtime, lesson });
  }
  return false;
};

const recallLessons = async (context: Context, folder: string, policy: PathPolicyConfig, params: RecallParams): Promise<Done<RecallResult>> => {
  const now = context.deps.clock.now();
  const terms = splitQuery(params.query);
  const found: ScoredLesson[] = [];
  const truncated = await visitLessons(context.deps, beliefIn(context.deps, folder), policy, now, (note) => {
    const scored = matchLesson(note, terms, now);
    if (scored !== null) found.push(scored);
  });
  return answer(ok({ lessons: bestLessons(found, params.limit ?? LIMITS.lessonRecallDefault), truncated }));
};

const reviewLessons = async (context: Context, folder: string, policy: PathPolicyConfig, params: ReviewParams): Promise<Done<ReviewResult>> => {
  const { clock } = context.deps;
  const started = clock.now();
  const level = params.level ?? LIMITS.lessonReviewLevelDefault;
  const entries: ReviewEntry[] = [];
  const stopped = await visitLessons(context.deps, beliefIn(context.deps, folder), policy, started, (note) => entries.push(reviewEntry(note, level)));
  const { groups, truncated } = reviewGroups(entries, () => clock.now() - started < LIMITS.lessonBudgetMs);
  return answer(ok({ groups: groups.slice(0, params.limit ?? LIMITS.lessonReviewDefault), nextLevel: level + 1, truncated: stopped || truncated }));
};

const countUnadopted = async (deps: DispatcherDeps): Promise<Unadopted> => {
  const folder = deps.lessonsFolder();
  if (folder === null) return { count: 0, isWhole: true };
  let count = 0;
  const stopped = await visitLessons(deps, { folder, isAdopted: (path) => !deps.adopted.has(path) }, deps.policy(), deps.clock.now(), () => {
    count += 1;
  });
  return { count, isWhole: !stopped };
};

const checkSources = ({ deps }: Context, sources: readonly string[]): Result<readonly string[], BridgeError> => {
  const { fs } = deps;
  const policy = deps.policy();
  const paths: string[] = [];
  const places = new Set<string>();
  for (const source of sources) {
    const path = checkPath(source, 'read', policy, fs);
    if (!path.ok) return path;
    const location = fs.locate(`${fs.vaultRoot}/${path.value}`);
    paths.push(path.value);
    places.add(location.kind === 'real' ? location.path : `${fs.vaultRoot}/${path.value}`);
  }
  return places.size < paths.length ? err(SAME_SOURCE) : ok(paths);
};

const readSource = async ({ deps }: Context, folder: string, path: string): Promise<Result<Lesson | null, BridgeError>> => {
  const stat = deps.vault.stat(path);
  if (stat === null) return err(SOURCE_NOT_FOUND);
  if (!isInScope(path, folder, true) || stat.size > LIMITS.maxNoteBytes) return ok(null);
  return ok(lessonAt(beliefIn(deps, folder), path, await deps.vault.read(path)));
};

const levelAbove = async (context: Context, folder: string, sources: readonly string[]): Promise<Result<number, BridgeError>> => {
  if (sources.length === 0) return ok(0);
  const lessons: (Lesson | null)[] = [];
  for (const source of sources) {
    const lesson = await readSource(context, folder, source);
    if (!lesson.ok) return lesson;
    lessons.push(lesson.value);
  }
  const level = nextLevelOf(lessons);
  return level.ok && !sources.every(linksBack) ? err(SOURCE_NOT_LINKABLE) : level;
};

const rememberLesson = async (context: Context, folder: string, path: string, parts: LessonParts, sources: readonly string[]): Promise<Done<RememberResult>> => {
  const { adopted, clock } = context.deps;
  if (adopted.isFull() && !adopted.has(path)) return refusal(TOO_MANY_LESSONS);
  const level = await levelAbove(context, folder, sources);
  if (!level.ok) return refusal(level.error);
  const text = lessonText({ ...parts, sources, level: level.value, by: context.asker.name, session: context.asker.session, created: timeOf(clock) });
  const done = await createNote(context, 'lessons.remember', path, text, (written) => ({ ...written, level: level.value }));
  if (done.outcome.ok) await adopted.adopt(path);
  return done;
};

const admitRemember = (context: Context, folder: string, params: RememberParams): Result<Work<RememberResult>, BridgeError> => {
  const { title, statement, evidence } = params;
  const parts: LessonParts = { title, statement: tidyText(statement), evidence: evidence === undefined ? null : tidyText(evidence) };
  const refused = draftRefusal(parts);
  if (refused !== null) return err(refused);
  const path = checkPath(`${folder}/${title}.md`, 'create', context.deps.policy(), context.deps.fs);
  if (!path.ok) return path;
  const sources = checkSources(context, params.sources ?? []);
  if (!sources.ok) return sources;
  return ok({ path: path.value, heading: null, run: () => rememberLesson(context, folder, path.value, parts, sources.value) });
};

const admitMark = (context: Context, folder: string, params: MarkParams): Result<Work<MarkResult>, BridgeError> => {
  const { deps, asker } = context;
  const { verdict } = params;
  const note = params.note ?? null;
  const refused = note === null ? null : noteRefusal(note);
  if (refused !== null) return err(refused);
  const path = checkPath(params.path, 'write', deps.policy(), deps.fs);
  if (!path.ok) return path;
  if (!isInScope(path.value, folder, true)) return err(NOT_IN_LESSONS);
  const marking: Change = (current) =>
    markLesson(current, lessonAt(beliefIn(deps, folder), path.value, current), { client: asker.name, session: asker.session, verdict, note, time: timeOf(deps.clock) });
  return ok({ path: path.value, heading: null, run: () => changeNote(context, 'lessons.mark', path.value, marking, asMarked) });
};

const admitLessons = <T>(
  { deps }: Context,
  admit: (folder: string, policy: PathPolicyConfig) => Result<Work<T>, BridgeError>,
): Result<Work<T>, BridgeError> => {
  const folder = deps.lessonsFolder();
  return folder === null ? err(LESSONS_OFF) : admit(folder, deps.policy());
};

const listChanges = async ({ journal }: Context, limit: number | undefined): Promise<Done<ChangesListResult>> =>
  answer(ok({ changes: journal.list(limit ?? LIMITS.changesDefault) }));

const findEntry = (journal: Journal, id: string): Result<JournalEntry, BridgeError> => {
  const entry = journal.get(id);
  return entry === null ? err(CHANGE_NOT_FOUND) : ok(entry);
};

const latestEntry = (journal: Journal): Result<JournalEntry, BridgeError> => {
  const entry = journal.latestUndoable();
  return entry === null ? err(NOTHING_TO_UNDO) : ok(entry);
};

const planOf = (entry: JournalEntry): Result<UndoPlan, BridgeError> => {
  if (entry.undone) return err(ALREADY_UNDONE);
  if (entry.created) return ok({ kind: 'trash' });
  if (entry.before === null) return err(BEFORE_DROPPED);
  return ok({ kind: 'restore', before: entry.before });
};

const undoing = (vault: VaultPort, path: string, plan: UndoPlan, afterSha256: string): Pick<Landing<UndoResult['restored']>, 'check' | 'write'> => {
  const unchanged = (current: string): Result<string, BridgeError> => (sha256Hex(current) === afterSha256 ? ok(current) : err(CHANGED_SINCE));
  const check = async (): Promise<Result<string, BridgeError>> => unchanged(await vault.read(path));
  const trash = async (): Promise<Result<'trashed', BridgeError>> => {
    const checked = await check();
    if (!checked.ok) return checked;
    await vault.trash(path);
    return ok('trashed');
  };
  const restore = async (before: string): Promise<Result<'content', BridgeError>> => {
    const outcome = await vault.modify(path, (current) => {
      const checked = unchanged(current);
      return checked.ok ? ok(before) : checked;
    });
    return outcome.ok ? ok('content') : outcome;
  };
  return { check, write: () => (plan.kind === 'trash' ? trash() : restore(plan.before)) };
};

const undoEntry = async (deps: DispatcherDeps, journal: Journal, entry: JournalEntry, path: string): Promise<Done<UndoResult>> => {
  const plan = planOf(entry);
  if (!plan.ok) return refusal(plan.error);
  if (deps.vault.stat(path) === null) return refusal(NOTE_NOT_FOUND);
  const restored = await land(deps, { ...undoing(deps.vault, path, plan.value, entry.afterSha256), path, isKept: entry.method === 'lessons.mark' });
  if (!restored.ok) return refusal(restored.error);
  journal.markUndone(entry.id);
  return answer(ok({ id: entry.id, path, restored: restored.value }));
};

const isLessonChangeOf = ({ method, session }: JournalEntry, asker: Asker): boolean =>
  isLessonsOwn(method) && session === asker.session;

const admitUndo = (
  deps: DispatcherDeps,
  journal: Journal,
  found: Result<JournalEntry, BridgeError>,
  policyFor: (entry: JournalEntry) => PathPolicyConfig,
): Result<Work<UndoResult>, BridgeError> => {
  if (!found.ok) return found;
  const entry = found.value;
  const path = checkPath(entry.path, 'write', policyFor(entry), deps.fs);
  if (!path.ok) return path;
  return ok({ path: path.value, heading: null, run: () => undoEntry(deps, journal, entry, path.value) });
};

const admitRequest = (context: Context, request: ParsedRequest): Result<Work<unknown>, BridgeError> => {
  switch (request.method) {
    case 'vault.info':
      return ok(unaddressed(() => vaultInfo(context)));
    case 'notes.list': {
      const { params } = request;
      return admitFolder(context, params.folder, (folder, policy) => listNotes(context, params, folder, policy));
    }
    case 'notes.search': {
      const { params } = request;
      return admitFolder(context, params.folder, (folder, policy) => searchNotes(context, params, folder, policy));
    }
    case 'notes.read': {
      const { params } = request;
      return admitPath(context, params.path, 'read', params.heading, (path) => readNote(context, path, params));
    }
    case 'notes.open': {
      const { params } = request;
      return admitPath(context, params.path, 'read', params.heading, (path) => openNote(context, path, params.heading));
    }
    case 'notes.create': {
      const { params } = request;
      return admitPath(context, params.path, 'create', undefined, (path) => createNote(context, 'notes.create', path, params.content, asWritten));
    }
    case 'notes.append': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => changeNote(context, 'notes.append', path, appending(params.content), asWritten));
    }
    case 'notes.insertAfterHeading': {
      const { params } = request;
      return admitPath(context, params.path, 'write', params.heading, (path) =>
        changeNote(context, 'notes.insertAfterHeading', path, inserting(params), asWritten),
      );
    }
    case 'notes.replace': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => changeNote(context, 'notes.replace', path, replacing(params), asWritten));
    }
    case 'notes.setProperty': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => setProperty(context, path, params));
    }
    case 'changes.list': {
      const { params } = request;
      return ok(unaddressed(() => listChanges(context, params.limit)));
    }
    case 'changes.undo': {
      const { deps, journal, asker } = context;
      return admitUndo(deps, journal, findEntry(journal, request.params.id), (entry) => (isLessonChangeOf(entry, asker) ? deps.policy() : guardedPolicy(deps)));
    }
    case 'lessons.recall': {
      const { params } = request;
      return admitLessons(context, (folder, policy) => ok(unaddressed(() => recallLessons(context, folder, policy, params))));
    }
    case 'lessons.remember': {
      const { params } = request;
      return admitLessons(context, (folder) => admitRemember(context, folder, params));
    }
    case 'lessons.mark': {
      const { params } = request;
      return admitLessons(context, (folder) => admitMark(context, folder, params));
    }
    case 'lessons.review': {
      const { params } = request;
      return admitLessons(context, (folder, policy) => ok(unaddressed(() => reviewLessons(context, folder, policy, params))));
    }
    default:
      return err(UNKNOWN_METHOD);
  }
};

const admitAgent = (
  deps: DispatcherDeps,
  journal: Journal,
  asker: Asker,
  method: DispatchMethod,
  params: unknown,
): Result<Work<unknown>, BridgeError> => {
  const level = deps.level();
  if (!allows(level, requiredLevel(method))) return err(LEVEL_TOO_LOW);
  const parsed = parseParams(method, params);
  if (!parsed.ok) return parsed;
  return admitRequest({ deps, journal, asker, level }, parsed.value);
};

export const createDispatcher = (deps: DispatcherDeps): Dispatcher => {
  const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
  const inTurn = createQueue();
  const person: Actor = { origin: 'person', client: PERSON };

  const undoAsPerson = (pick: () => Result<JournalEntry, BridgeError>): Promise<Result<UndoResult, BridgeError>> =>
    inTurn(async () => (await settle(deps, person, 'changes.undo', null, () => admitUndo(deps, journal, pick(), deps.policy))).outcome);

  const handle = (asker: Asker, method: string, params: unknown): Promise<Handled> => {
    const agent: Actor = { origin: 'agent', client: asker.name };
    if (!isMethod(method) || method === 'hello') {
      const refused: Settled<unknown> = { outcome: err(method === 'hello' ? HELLO_AGAIN : UNKNOWN_METHOD), path: null, changeId: null };
      return Promise.resolve(conclude(deps, agent, 'unknown', refused));
    }
    const task = (): Promise<Handled> => settle(deps, agent, method, pathGivenIn(method, params), () => admitAgent(deps, journal, asker, method, params));
    return requiredLevel(method) === 'edit' ? inTurn(task) : task();
  };

  return {
    handle,
    changes: (limit) => journal.list(limit),
    undo: (id) => undoAsPerson(() => findEntry(journal, id)),
    undoLatest: () => undoAsPerson(() => latestEntry(journal)),
    unadopted: () => countUnadopted(deps),
    clear: () => journal.clear(),
  };
};
