export const PROTOCOL_VERSION = 1;
export const INTERNAL_MESSAGE = 'Gatehouse could not complete the request.';

export const SESSION_ID_LENGTH = 12;
export const CHANGE_ID_LENGTH = 12;

const LESSON_MAX_NOTES = 2000;

export const LIMITS = {
  maxFrameBytes: 4194304,
  maxNoteBytes: 1048576,
  maxAdditionBytes: 262144,
  maxPathLength: 1024,
  maxSegmentBytes: 255,
  maxQueryLength: 200,
  maxHeadingLength: 200,
  listDefault: 200,
  listMax: 1000,
  searchDefault: 20,
  searchMax: 50,
  searchLinesPerNote: 5,
  searchLineLength: 240,
  searchMaxNotes: 5000,
  searchBudgetMs: 2000,
  changesDefault: 20,
  changesMax: 50,
  journalMaxEntries: 100,
  journalMaxBytes: 8388608,
  maxConnections: 4,
  helloTimeoutMs: 3000,
  acceptedHellosPerWindow: 10,
  helloWindowMs: 10000,
  clientHelloTimeoutMs: 10000,
  clientReplyTimeoutMs: 60000,
  maxQueuedRequests: 16,
  rateCapacity: 30,
  rateRefillPerSecond: 10,
  logMaxBytes: 1048576,
  logMemoryEntries: 200,
  liveFeedEntries: 200,
  liveActiveMs: 5000,
  socketPathMaxBytes: 100,
  staleSocketProbeMs: 300,
  clientNameMax: 64,
  clientVersionMax: 32,
  propertyKeyMax: 64,
  propertyTextMax: 1024,
  propertyListMax: 64,
  propertyListItemMax: 256,
  lessonRecallDefault: 5,
  lessonRecallMax: 20,
  lessonStatementShown: 600,
  lessonTitleMax: 120,
  lessonStatementMax: 2000,
  lessonEvidenceMax: 8000,
  lessonSourcesMin: 2,
  lessonSourcesMax: 12,
  lessonNoteMax: 500,
  lessonLevelMax: 9,
  lessonReviewLevelDefault: 0,
  lessonReviewLevelMax: 8,
  lessonReviewDefault: 3,
  lessonReviewMax: 10,
  lessonHalfLifeDays: 90,
  lessonRetiringMarks: 3,
  adoptedLessons: LESSON_MAX_NOTES,
  lessonMaxNotes: LESSON_MAX_NOTES,
  lessonBudgetMs: 2000,
  lessonGroupMin: 2,
  lessonGroupMax: 8,
  lessonGroupLikeness: 0.2,
  lessonWordMin: 4,
} as const;

export const LEVELS = ['off', 'read', 'edit'] as const;
export type Level = (typeof LEVELS)[number];

export const ERROR_CODES = ['BAD_REQUEST', 'UNAUTHORIZED', 'LEVEL_TOO_LOW', 'FORBIDDEN_PATH', 'NOT_FOUND', 'ALREADY_EXISTS', 'CONFLICT', 'TOO_LARGE', 'RATE_LIMITED', 'INTERNAL'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type BridgeError = { readonly code: ErrorCode; readonly message: string };

export const METHODS = ['hello', 'vault.info', 'notes.list', 'notes.search', 'notes.read', 'notes.open', 'notes.create', 'notes.append', 'notes.insertAfterHeading', 'notes.replace', 'notes.setProperty', 'changes.list', 'changes.undo', 'lessons.recall', 'lessons.remember', 'lessons.mark', 'lessons.review'] as const;
export type Method = (typeof METHODS)[number];

export type RequestFrame = { readonly id: number; readonly method: string; readonly params: unknown };
export type ResponseFrame =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number | null; readonly ok: false; readonly error: BridgeError };

export type ClientInfo = { readonly name: string; readonly version: string };
export type HelloParams = { readonly protocol: number; readonly token: string; readonly client: ClientInfo };
export type HelloResult = { readonly protocol: number; readonly pluginVersion: string; readonly vaultName: string; readonly level: Level };

export type PropertyValue = string | number | boolean | null | readonly string[];

export type VaultInfoParams = Record<string, never>;
export type VaultInfoResult = { readonly vaultName: string; readonly level: Level; readonly pluginVersion: string; readonly protocol: number; readonly noteCount: number; readonly limits: { readonly maxNoteBytes: number; readonly listMax: number; readonly searchMax: number } };

export type ListParams = { readonly folder?: string; readonly recursive?: boolean; readonly limit?: number; readonly cursor?: string };
export type NoteEntry = { readonly path: string; readonly size: number; readonly mtime: number };
export type ListResult = { readonly notes: readonly NoteEntry[]; readonly nextCursor?: string };

export type SearchParams = { readonly query: string; readonly folder?: string; readonly limit?: number };
export type SearchLine = { readonly line: number; readonly text: string };
export type SearchMatch = { readonly path: string; readonly lines: readonly SearchLine[] };
export type SearchResult = { readonly matches: readonly SearchMatch[]; readonly truncated: boolean };

export type ReadParams = { readonly path: string; readonly heading?: string; readonly maxBytes?: number };
export type ReadResult = { readonly path: string; readonly content: string; readonly truncated: boolean; readonly size: number; readonly mtime: number; readonly sha256: string };

export type OpenParams = { readonly path: string; readonly heading?: string };
export type OpenResult = { readonly path: string; readonly opened: true };

export type CreateParams = { readonly path: string; readonly content: string };
export type AppendParams = { readonly path: string; readonly content: string };
export type InsertParams = { readonly path: string; readonly heading: string; readonly content: string; readonly position?: 'start' | 'end' };
export type ReplaceParams = { readonly path: string; readonly oldText: string; readonly newText: string; readonly expectedSha256?: string };
export type SetPropertyParams = { readonly path: string; readonly key: string; readonly value: PropertyValue };
export type WriteResult = { readonly path: string; readonly changeId: string; readonly sha256: string };

export type ChangesListParams = { readonly limit?: number };
export type ChangeSummary = { readonly id: string; readonly time: string; readonly client: string; readonly method: Method; readonly path: string; readonly undoable: boolean; readonly undone: boolean };
export type ChangesListResult = { readonly changes: readonly ChangeSummary[] };
export type UndoParams = { readonly id: string };
export type UndoResult = { readonly id: string; readonly path: string; readonly restored: 'content' | 'trashed' };

export const VERDICTS = ['helped', 'wrong'] as const;
export type Verdict = (typeof VERDICTS)[number];

export type RecallParams = { readonly query: string; readonly limit?: number };
export type RecalledLesson = {
  readonly path: string;
  readonly title: string;
  readonly statement: string;
  readonly level: number;
  readonly helped: number;
  readonly wrong: number;
  readonly confirmed: boolean;
  readonly by: string;
  readonly score: number;
  readonly sources?: readonly string[];
};
export type RecallResult = { readonly lessons: readonly RecalledLesson[]; readonly truncated: boolean };

export type RememberParams = { readonly title: string; readonly statement: string; readonly evidence?: string; readonly sources?: readonly string[] };
export type RememberResult = WriteResult & { readonly level: number };

export type MarkParams = { readonly path: string; readonly verdict: Verdict; readonly note?: string };
export type MarkResult = WriteResult & { readonly helped: number; readonly wrong: number; readonly retired: boolean };

export type ReviewParams = { readonly level?: number; readonly limit?: number };
export type ReviewedLesson = { readonly path: string; readonly title: string; readonly statement: string };
export type LessonGroup = { readonly lessons: readonly ReviewedLesson[] };
export type ReviewResult = { readonly groups: readonly LessonGroup[]; readonly nextLevel: number; readonly truncated: boolean };
