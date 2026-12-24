import { INTERNAL_MESSAGE, LIMITS, PROTOCOL_VERSION } from '../shared/protocol';
import type {
  BridgeError,
  ChangeSummary,
  ChangesListResult,
  InsertParams,
  Level,
  ListParams,
  ListResult,
  Method,
  NoteEntry,
  OpenResult,
  ReadParams,
  ReadResult,
  ReplaceParams,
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
import { PERSON } from './events';
import type { LiveEvent, Origin } from './events';
import { sha256Hex } from './hash';
import { createJournal } from './journal';
import type { Journal, JournalEntry, NewJournalEntry } from './journal';
import { allows, requiredLevel } from './levels';
import { checkPath } from './pathPolicy';
import type { PathPolicyConfig } from './pathPolicy';
import type { Clock, NoteStat, RealPathPort, VaultPort } from './ports';
import { isMethod, parseParams } from './schemas';
import type { ParsedRequest } from './schemas';
import { matchNote, splitQuery } from './search';
import { appendText, insertAfterHeading, readSection, replaceOnce, truncateUtf8 } from './textOps';
import { utf8Length } from './utf8';

export type DispatcherDeps = {
  readonly vault: VaultPort;
  readonly fs: RealPathPort;
  readonly clock: Clock;
  readonly policy: () => PathPolicyConfig;
  readonly lessonsFolder: () => string | null;
  readonly level: () => Level;
  readonly pluginVersion: string;
  readonly newId: () => string;
  readonly onEvent: (event: LiveEvent) => void;
};
export type Handled = { readonly outcome: Result<unknown, BridgeError>; readonly path: string | null; readonly changeId: string | null };
export type Dispatcher = {
  readonly handle: (client: string, method: string, params: unknown) => Promise<Handled>;
  readonly changes: (limit: number) => readonly ChangeSummary[];
  readonly undo: (id: string) => Promise<Result<UndoResult, BridgeError>>;
  readonly undoLatest: () => Promise<Result<UndoResult, BridgeError>>;
  readonly clear: () => void;
};

type DispatchMethod = Exclude<Method, 'hello'>;
type Done<T> = { readonly outcome: Result<T, BridgeError>; readonly changeId: string | null };
type Work<T> = { readonly path: string | null; readonly heading: string | null; readonly run: () => Promise<Done<T>> };
type Settled<T> = { readonly outcome: Result<T, BridgeError>; readonly path: string | null; readonly changeId: string | null };
type Actor = { readonly origin: Origin; readonly client: string };
type Context = { readonly deps: DispatcherDeps; readonly journal: Journal; readonly client: string; readonly level: Level };
type Candidate = { readonly note: NoteStat; readonly path: string };
type Draft = Pick<NewJournalEntry, 'id' | 'time' | 'client' | 'method' | 'path'>;
type Change = (current: string) => Result<string, BridgeError>;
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

const settle = async <T>(
  deps: DispatcherDeps,
  actor: Actor,
  method: DispatchMethod,
  admit: () => Result<Work<T>, BridgeError>,
): Promise<Settled<T>> => {
  const admitted = admitSafely(admit);
  if (!admitted.ok) return conclude(deps, actor, method, { outcome: admitted, path: null, changeId: null });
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

const draftOf = ({ deps, client }: Context, method: DispatchMethod, path: string): Draft => ({
  id: deps.newId(),
  time: timeOf(deps.clock),
  client,
  method,
  path,
});

const recorded = ({ journal }: Context, entry: NewJournalEntry): Done<WriteResult> => {
  journal.add(entry);
  return { outcome: ok({ path: entry.path, changeId: entry.id, sha256: entry.afterSha256 }), changeId: entry.id };
};

const createNote = async (context: Context, path: string, content: string): Promise<Done<WriteResult>> => {
  const { vault, fs } = context.deps;
  if (vault.exists(path) || fs.locate(`${fs.vaultRoot}/${path}`).kind !== 'absent') return refusal(ALREADY_EXISTS);
  const draft = draftOf(context, 'notes.create', path);
  await vault.create(path, content);
  return recorded(context, { ...draft, created: true, before: null, afterSha256: sha256Hex(content) });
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

const changeNote = async (context: Context, method: DispatchMethod, path: string, change: Change): Promise<Done<WriteResult>> => {
  const { vault } = context.deps;
  if (vault.stat(path) === null) return refusal(NOTE_NOT_FOUND);
  const draft = draftOf(context, method, path);
  const outcome = await vault.modify(path, (current) => withinNoteSize(change(current)));
  if (!outcome.ok) return refusal(outcome.error);
  return recorded(context, { ...draft, created: false, before: outcome.value.before, afterSha256: sha256Hex(outcome.value.after) });
};

const setProperty = async (context: Context, path: string, { key, value }: SetPropertyParams): Promise<Done<WriteResult>> => {
  const { vault } = context.deps;
  const stat = vault.stat(path);
  if (stat === null) return refusal(NOTE_NOT_FOUND);
  if (stat.size + LIMITS.maxAdditionBytes > LIMITS.maxNoteBytes) return refusal(PROPERTY_TOO_LARGE);
  const draft = draftOf(context, 'notes.setProperty', path);
  const outcome = await vault.setProperty(path, key, value);
  return recorded(context, { ...draft, created: false, before: outcome.before, afterSha256: sha256Hex(outcome.after) });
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

const trashCreated = async (vault: VaultPort, path: string, afterSha256: string): Promise<Result<'trashed', BridgeError>> => {
  if (sha256Hex(await vault.read(path)) !== afterSha256) return err(CHANGED_SINCE);
  await vault.trash(path);
  return ok('trashed');
};

const restoreBefore = async (vault: VaultPort, path: string, before: string, afterSha256: string): Promise<Result<'content', BridgeError>> => {
  const outcome = await vault.modify(path, (current) => (sha256Hex(current) === afterSha256 ? ok(before) : err(CHANGED_SINCE)));
  return outcome.ok ? ok('content') : outcome;
};

const undoEntry = async (deps: DispatcherDeps, journal: Journal, entry: JournalEntry, path: string): Promise<Done<UndoResult>> => {
  const plan = planOf(entry);
  if (!plan.ok) return refusal(plan.error);
  if (deps.vault.stat(path) === null) return refusal(NOTE_NOT_FOUND);
  const restored =
    plan.value.kind === 'trash'
      ? await trashCreated(deps.vault, path, entry.afterSha256)
      : await restoreBefore(deps.vault, path, plan.value.before, entry.afterSha256);
  if (!restored.ok) return refusal(restored.error);
  journal.markUndone(entry.id);
  return answer(ok({ id: entry.id, path, restored: restored.value }));
};

const admitUndo = (deps: DispatcherDeps, journal: Journal, found: Result<JournalEntry, BridgeError>): Result<Work<UndoResult>, BridgeError> => {
  if (!found.ok) return found;
  const entry = found.value;
  const path = checkPath(entry.path, 'write', deps.policy(), deps.fs);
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
      return admitPath(context, params.path, 'create', undefined, (path) => createNote(context, path, params.content));
    }
    case 'notes.append': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => changeNote(context, 'notes.append', path, appending(params.content)));
    }
    case 'notes.insertAfterHeading': {
      const { params } = request;
      return admitPath(context, params.path, 'write', params.heading, (path) =>
        changeNote(context, 'notes.insertAfterHeading', path, inserting(params)),
      );
    }
    case 'notes.replace': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => changeNote(context, 'notes.replace', path, replacing(params)));
    }
    case 'notes.setProperty': {
      const { params } = request;
      return admitPath(context, params.path, 'write', undefined, (path) => setProperty(context, path, params));
    }
    case 'changes.list': {
      const { params } = request;
      return ok(unaddressed(() => listChanges(context, params.limit)));
    }
    case 'changes.undo':
      return admitUndo(context.deps, context.journal, findEntry(context.journal, request.params.id));
    default:
      return err(UNKNOWN_METHOD);
  }
};

const admitAgent = (
  deps: DispatcherDeps,
  journal: Journal,
  client: string,
  method: DispatchMethod,
  params: unknown,
): Result<Work<unknown>, BridgeError> => {
  const level = deps.level();
  if (!allows(level, requiredLevel(method))) return err(LEVEL_TOO_LOW);
  const parsed = parseParams(method, params);
  if (!parsed.ok) return parsed;
  return admitRequest({ deps, journal, client, level }, parsed.value);
};

export const createDispatcher = (deps: DispatcherDeps): Dispatcher => {
  const journal = createJournal(LIMITS.journalMaxEntries, LIMITS.journalMaxBytes);
  const inTurn = createQueue();
  const person: Actor = { origin: 'person', client: PERSON };

  const undoAsPerson = (pick: () => Result<JournalEntry, BridgeError>): Promise<Result<UndoResult, BridgeError>> =>
    inTurn(async () => (await settle(deps, person, 'changes.undo', () => admitUndo(deps, journal, pick()))).outcome);

  const handle = (client: string, method: string, params: unknown): Promise<Handled> => {
    const agent: Actor = { origin: 'agent', client };
    if (!isMethod(method) || method === 'hello') {
      const refused: Settled<unknown> = { outcome: err(method === 'hello' ? HELLO_AGAIN : UNKNOWN_METHOD), path: null, changeId: null };
      return Promise.resolve(conclude(deps, agent, 'unknown', refused));
    }
    const task = (): Promise<Handled> => settle(deps, agent, method, () => admitAgent(deps, journal, client, method, params));
    return requiredLevel(method) === 'edit' ? inTurn(task) : task();
  };

  return {
    handle,
    changes: (limit) => journal.list(limit),
    undo: (id) => undoAsPerson(() => findEntry(journal, id)),
    undoLatest: () => undoAsPerson(() => latestEntry(journal)),
    clear: () => journal.clear(),
  };
};
