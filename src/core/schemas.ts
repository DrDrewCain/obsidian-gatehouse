import { LIMITS, METHODS, PROTOCOL_VERSION, VERDICTS } from '../shared/protocol';
import type {
  AppendParams,
  BridgeError,
  ChangesListParams,
  CreateParams,
  HelloParams,
  InsertParams,
  ListParams,
  MarkParams,
  Method,
  OpenParams,
  PropertyValue,
  ReadParams,
  RecallParams,
  RememberParams,
  ReplaceParams,
  RequestFrame,
  ReviewParams,
  SearchParams,
  SetPropertyParams,
  UndoParams,
  VaultInfoParams,
} from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Err, Result } from '../shared/result';
import { isWellFormed, utf8Length } from './utf8';
import { exactKeys, finiteNumber, flag, hex, integer, isRecord, listOf, oneOf, text } from './validate';
import type { Issue, Validator } from './validate';

export type ParsedRequest =
  | { readonly method: 'vault.info'; readonly params: VaultInfoParams }
  | { readonly method: 'notes.list'; readonly params: ListParams }
  | { readonly method: 'notes.search'; readonly params: SearchParams }
  | { readonly method: 'notes.read'; readonly params: ReadParams }
  | { readonly method: 'notes.open'; readonly params: OpenParams }
  | { readonly method: 'notes.create'; readonly params: CreateParams }
  | { readonly method: 'notes.append'; readonly params: AppendParams }
  | { readonly method: 'notes.insertAfterHeading'; readonly params: InsertParams }
  | { readonly method: 'notes.replace'; readonly params: ReplaceParams }
  | { readonly method: 'notes.setProperty'; readonly params: SetPropertyParams }
  | { readonly method: 'changes.list'; readonly params: ChangesListParams }
  | { readonly method: 'changes.undo'; readonly params: UndoParams }
  | { readonly method: 'lessons.recall'; readonly params: RecallParams }
  | { readonly method: 'lessons.remember'; readonly params: RememberParams }
  | { readonly method: 'lessons.mark'; readonly params: MarkParams }
  | { readonly method: 'lessons.review'; readonly params: ReviewParams };

type Fields = Record<string, unknown>;

const MAX_REQUEST_ID = 2147483647;
const MAX_METHOD_LENGTH = 64;
const TOKEN_HEX_LENGTH = 64;
const SHA256_HEX_LENGTH = 64;
const CHANGE_ID_HEX_LENGTH = 12;
const FRAME_AT = 'request';
const PARAMS_AT = 'params';
const NOT_WHITESPACE = /\S/u;
const PROPERTY_KEY = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_\- ]*$/u;
const FORBIDDEN_PROPERTY_KEY = '__proto__';
const INVALID_JSON: BridgeError = { code: 'BAD_REQUEST', message: 'The request is not valid JSON.' };
const UNKNOWN_METHOD: BridgeError = { code: 'BAD_REQUEST', message: 'request.method: is not a method that takes these params' };

const methodNames: readonly string[] = METHODS;

export const isMethod = (value: string): value is Method => methodNames.includes(value);

const badRequest = (issue: Issue): Err<BridgeError> => err({ code: 'BAD_REQUEST', message: `${issue.at}: ${issue.problem}` });

const checked = <T>(result: Result<T, Issue>): Result<T, BridgeError> => (result.ok ? result : badRequest(result.error));

const fieldsOf = (value: unknown, at: string, required: readonly string[], optional: readonly string[]): Result<Fields, BridgeError> =>
  checked(exactKeys(value, at, required, optional));

const requiredField = <T>(fields: Fields, at: string, key: string, validator: Validator<T>): Result<T, BridgeError> =>
  checked(validator(fields[key], `${at}.${key}`));

const optionalField = <T>(fields: Fields, key: string, validator: Validator<T>): Result<T | undefined, BridgeError> =>
  Object.hasOwn(fields, key) ? requiredField(fields, PARAMS_AT, key, validator) : ok(undefined);

const pathText = text(1, LIMITS.maxPathLength);
const headingText = text(1, LIMITS.maxHeadingLength);
const sha256 = hex(SHA256_HEX_LENGTH);
const changeId = hex(CHANGE_ID_HEX_LENGTH);
const position = oneOf(['start', 'end']);
const verdict = oneOf(VERDICTS);
const sourcePaths = listOf(pathText, LIMITS.lessonSourcesMax, LIMITS.lessonSourcesMin);
const protocolVersion: Validator<number> = (value, at) =>
  value === PROTOCOL_VERSION ? ok(PROTOCOL_VERSION) : err({ at, problem: `must be ${PROTOCOL_VERSION}` });

const query: Validator<string> = (value, at) => {
  const result = text(1, LIMITS.maxQueryLength)(value, at);
  if (!result.ok) return result;
  return NOT_WHITESPACE.test(result.value) ? result : err({ at, problem: 'must hold a character that is not whitespace' });
};

const propertyKey: Validator<string> = (value, at) => {
  const result = text(1, LIMITS.propertyKeyMax)(value, at);
  if (!result.ok) return result;
  if (result.value === FORBIDDEN_PROPERTY_KEY) return err({ at, problem: `must not be ${FORBIDDEN_PROPERTY_KEY}` });
  if (!PROPERTY_KEY.test(result.value) || result.value.endsWith(' ')) {
    return err({ at, problem: 'must start with a letter, a digit or _, hold only letters, digits, marks, _, - or spaces, and not end with a space' });
  }
  return result;
};

const propertyText = text(0, LIMITS.propertyTextMax);
const propertyList = listOf(text(0, LIMITS.propertyListItemMax), LIMITS.propertyListMax);

const propertyValue: Validator<PropertyValue> = (value, at) => {
  if (value === null || typeof value === 'boolean') return ok(value);
  if (typeof value === 'number') return finiteNumber(value, at);
  if (typeof value === 'string') return propertyText(value, at);
  if (!Array.isArray(value)) return err({ at, problem: 'must be a string, a finite number, true, false, null or a list of strings' });
  return propertyList(value, at);
};

const sizedText = (fields: Fields, key: string, minLength: number, maxBytes: number): Result<string, BridgeError> => {
  const at = `${PARAMS_AT}.${key}`;
  const value = fields[key];
  if (typeof value !== 'string') return badRequest({ at, problem: 'must be a string' });
  if (!isWellFormed(value)) return badRequest({ at, problem: 'must be well-formed Unicode' });
  if (value.length < minLength) return badRequest({ at, problem: `must be at least ${minLength} characters long` });
  if (utf8Length(value) > maxBytes) return err({ code: 'TOO_LARGE', message: `${at}: must be at most ${maxBytes} bytes in UTF-8` });
  return ok(value);
};

const parseJson = (line: string): Result<unknown, BridgeError> => {
  try {
    const value: unknown = JSON.parse(line);
    return ok(value);
  } catch {
    return err(INVALID_JSON);
  }
};

export const parseRequestFrame = (line: string): Result<RequestFrame, BridgeError> => {
  const json = parseJson(line);
  if (!json.ok) return json;
  const fields = fieldsOf(json.value, FRAME_AT, ['id', 'method', 'params'], []);
  if (!fields.ok) return fields;
  const id = requiredField(fields.value, FRAME_AT, 'id', integer(0, MAX_REQUEST_ID));
  if (!id.ok) return id;
  const method = requiredField(fields.value, FRAME_AT, 'method', text(1, MAX_METHOD_LENGTH));
  if (!method.ok) return method;
  const params = fields.value['params'];
  if (!isRecord(params)) return badRequest({ at: `${FRAME_AT}.params`, problem: 'must be an object' });
  return ok({ id: id.value, method: method.value, params });
};

export const parseHello = (params: unknown): Result<HelloParams, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['protocol', 'token', 'client'], []);
  if (!fields.ok) return fields;
  const protocol = requiredField(fields.value, PARAMS_AT, 'protocol', protocolVersion);
  if (!protocol.ok) return protocol;
  const token = requiredField(fields.value, PARAMS_AT, 'token', hex(TOKEN_HEX_LENGTH));
  if (!token.ok) return token;
  const clientAt = `${PARAMS_AT}.client`;
  const client = fieldsOf(fields.value['client'], clientAt, ['name', 'version'], []);
  if (!client.ok) return client;
  const name = requiredField(client.value, clientAt, 'name', text(1, LIMITS.clientNameMax));
  if (!name.ok) return name;
  const version = requiredField(client.value, clientAt, 'version', text(1, LIMITS.clientVersionMax));
  if (!version.ok) return version;
  return ok({ protocol: protocol.value, token: token.value, client: { name: name.value, version: version.value } });
};

const parseVaultInfo = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, [], []);
  if (!fields.ok) return fields;
  return ok({ method: 'vault.info', params: {} });
};

const parseList = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, [], ['folder', 'recursive', 'limit', 'cursor']);
  if (!fields.ok) return fields;
  const folder = optionalField(fields.value, 'folder', pathText);
  if (!folder.ok) return folder;
  const recursive = optionalField(fields.value, 'recursive', flag);
  if (!recursive.ok) return recursive;
  const limit = optionalField(fields.value, 'limit', integer(1, LIMITS.listMax));
  if (!limit.ok) return limit;
  const cursor = optionalField(fields.value, 'cursor', pathText);
  if (!cursor.ok) return cursor;
  return ok({
    method: 'notes.list',
    params: {
      ...(folder.value === undefined ? {} : { folder: folder.value }),
      ...(recursive.value === undefined ? {} : { recursive: recursive.value }),
      ...(limit.value === undefined ? {} : { limit: limit.value }),
      ...(cursor.value === undefined ? {} : { cursor: cursor.value }),
    },
  });
};

const parseSearch = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['query'], ['folder', 'limit']);
  if (!fields.ok) return fields;
  const searched = requiredField(fields.value, PARAMS_AT, 'query', query);
  if (!searched.ok) return searched;
  const folder = optionalField(fields.value, 'folder', pathText);
  if (!folder.ok) return folder;
  const limit = optionalField(fields.value, 'limit', integer(1, LIMITS.searchMax));
  if (!limit.ok) return limit;
  return ok({
    method: 'notes.search',
    params: {
      query: searched.value,
      ...(folder.value === undefined ? {} : { folder: folder.value }),
      ...(limit.value === undefined ? {} : { limit: limit.value }),
    },
  });
};

const parseRead = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path'], ['heading', 'maxBytes']);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const heading = optionalField(fields.value, 'heading', headingText);
  if (!heading.ok) return heading;
  const maxBytes = optionalField(fields.value, 'maxBytes', integer(1, LIMITS.maxNoteBytes));
  if (!maxBytes.ok) return maxBytes;
  return ok({
    method: 'notes.read',
    params: {
      path: path.value,
      ...(heading.value === undefined ? {} : { heading: heading.value }),
      ...(maxBytes.value === undefined ? {} : { maxBytes: maxBytes.value }),
    },
  });
};

const parseOpen = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path'], ['heading']);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const heading = optionalField(fields.value, 'heading', headingText);
  if (!heading.ok) return heading;
  return ok({
    method: 'notes.open',
    params: { path: path.value, ...(heading.value === undefined ? {} : { heading: heading.value }) },
  });
};

const parseCreate = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'content'], []);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const content = sizedText(fields.value, 'content', 0, LIMITS.maxNoteBytes);
  if (!content.ok) return content;
  return ok({ method: 'notes.create', params: { path: path.value, content: content.value } });
};

const parseAppend = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'content'], []);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const content = sizedText(fields.value, 'content', 1, LIMITS.maxAdditionBytes);
  if (!content.ok) return content;
  return ok({ method: 'notes.append', params: { path: path.value, content: content.value } });
};

const parseInsert = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'heading', 'content'], ['position']);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const heading = requiredField(fields.value, PARAMS_AT, 'heading', headingText);
  if (!heading.ok) return heading;
  const content = sizedText(fields.value, 'content', 1, LIMITS.maxAdditionBytes);
  if (!content.ok) return content;
  const placed = optionalField(fields.value, 'position', position);
  if (!placed.ok) return placed;
  return ok({
    method: 'notes.insertAfterHeading',
    params: {
      path: path.value,
      heading: heading.value,
      content: content.value,
      ...(placed.value === undefined ? {} : { position: placed.value }),
    },
  });
};

const parseReplace = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'oldText', 'newText'], ['expectedSha256']);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const oldText = sizedText(fields.value, 'oldText', 1, LIMITS.maxNoteBytes);
  if (!oldText.ok) return oldText;
  const newText = sizedText(fields.value, 'newText', 0, LIMITS.maxNoteBytes);
  if (!newText.ok) return newText;
  const expectedSha256 = optionalField(fields.value, 'expectedSha256', sha256);
  if (!expectedSha256.ok) return expectedSha256;
  return ok({
    method: 'notes.replace',
    params: {
      path: path.value,
      oldText: oldText.value,
      newText: newText.value,
      ...(expectedSha256.value === undefined ? {} : { expectedSha256: expectedSha256.value }),
    },
  });
};

const parseSetProperty = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'key', 'value'], []);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const key = requiredField(fields.value, PARAMS_AT, 'key', propertyKey);
  if (!key.ok) return key;
  const value = requiredField(fields.value, PARAMS_AT, 'value', propertyValue);
  if (!value.ok) return value;
  return ok({ method: 'notes.setProperty', params: { path: path.value, key: key.value, value: value.value } });
};

const parseChangesList = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, [], ['limit']);
  if (!fields.ok) return fields;
  const limit = optionalField(fields.value, 'limit', integer(1, LIMITS.changesMax));
  if (!limit.ok) return limit;
  return ok({ method: 'changes.list', params: limit.value === undefined ? {} : { limit: limit.value } });
};

const parseUndo = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['id'], []);
  if (!fields.ok) return fields;
  const id = requiredField(fields.value, PARAMS_AT, 'id', changeId);
  if (!id.ok) return id;
  return ok({ method: 'changes.undo', params: { id: id.value } });
};

const parseRecall = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['query'], ['limit']);
  if (!fields.ok) return fields;
  const searched = requiredField(fields.value, PARAMS_AT, 'query', query);
  if (!searched.ok) return searched;
  const limit = optionalField(fields.value, 'limit', integer(1, LIMITS.lessonRecallMax));
  if (!limit.ok) return limit;
  return ok({ method: 'lessons.recall', params: { query: searched.value, ...(limit.value === undefined ? {} : { limit: limit.value }) } });
};

const parseRemember = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['title', 'statement'], ['evidence', 'sources']);
  if (!fields.ok) return fields;
  const title = requiredField(fields.value, PARAMS_AT, 'title', text(1, LIMITS.lessonTitleMax));
  if (!title.ok) return title;
  const statement = requiredField(fields.value, PARAMS_AT, 'statement', text(1, LIMITS.lessonStatementMax));
  if (!statement.ok) return statement;
  const evidence = optionalField(fields.value, 'evidence', text(1, LIMITS.lessonEvidenceMax));
  if (!evidence.ok) return evidence;
  const sources = optionalField(fields.value, 'sources', sourcePaths);
  if (!sources.ok) return sources;
  return ok({
    method: 'lessons.remember',
    params: {
      title: title.value,
      statement: statement.value,
      ...(evidence.value === undefined ? {} : { evidence: evidence.value }),
      ...(sources.value === undefined ? {} : { sources: sources.value }),
    },
  });
};

const parseMark = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, ['path', 'verdict'], ['note']);
  if (!fields.ok) return fields;
  const path = requiredField(fields.value, PARAMS_AT, 'path', pathText);
  if (!path.ok) return path;
  const judged = requiredField(fields.value, PARAMS_AT, 'verdict', verdict);
  if (!judged.ok) return judged;
  const note = optionalField(fields.value, 'note', text(1, LIMITS.lessonNoteMax));
  if (!note.ok) return note;
  return ok({ method: 'lessons.mark', params: { path: path.value, verdict: judged.value, ...(note.value === undefined ? {} : { note: note.value }) } });
};

const parseReview = (params: unknown): Result<ParsedRequest, BridgeError> => {
  const fields = fieldsOf(params, PARAMS_AT, [], ['level', 'limit']);
  if (!fields.ok) return fields;
  const level = optionalField(fields.value, 'level', integer(0, LIMITS.lessonReviewLevelMax));
  if (!level.ok) return level;
  const limit = optionalField(fields.value, 'limit', integer(1, LIMITS.lessonReviewMax));
  if (!limit.ok) return limit;
  return ok({
    method: 'lessons.review',
    params: { ...(level.value === undefined ? {} : { level: level.value }), ...(limit.value === undefined ? {} : { limit: limit.value }) },
  });
};

export const parseParams = (method: Exclude<Method, 'hello'>, params: unknown): Result<ParsedRequest, BridgeError> => {
  switch (method) {
    case 'vault.info':
      return parseVaultInfo(params);
    case 'notes.list':
      return parseList(params);
    case 'notes.search':
      return parseSearch(params);
    case 'notes.read':
      return parseRead(params);
    case 'notes.open':
      return parseOpen(params);
    case 'notes.create':
      return parseCreate(params);
    case 'notes.append':
      return parseAppend(params);
    case 'notes.insertAfterHeading':
      return parseInsert(params);
    case 'notes.replace':
      return parseReplace(params);
    case 'notes.setProperty':
      return parseSetProperty(params);
    case 'changes.list':
      return parseChangesList(params);
    case 'changes.undo':
      return parseUndo(params);
    case 'lessons.recall':
      return parseRecall(params);
    case 'lessons.remember':
      return parseRemember(params);
    case 'lessons.mark':
      return parseMark(params);
    case 'lessons.review':
      return parseReview(params);
    default:
      return err(UNKNOWN_METHOD);
  }
};
