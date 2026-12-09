import { describe, expect, it } from 'vitest';
import { parseParams } from '../../src/core/schemas';
import type { ToolAnnotations, ToolDefinition } from '../../src/launcher/mcpServer';
import { BRIDGE_DROPPED_CHANGE_TEXT, BRIDGE_DROPPED_TEXT, TOOLS } from '../../src/launcher/tools';
import { LIMITS, METHODS } from '../../src/shared/protocol';
import type { Method } from '../../src/shared/protocol';

type Shape = { readonly method: Exclude<Method, 'hello'>; readonly properties: readonly string[]; readonly required: readonly string[]; readonly annotations: ToolAnnotations; readonly ranges: Readonly<Record<string, readonly string[]>>; readonly sample: Readonly<Record<string, unknown>> };

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADD: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const CHANGE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const SHA = 'ab'.repeat(32);

const EXPECTED: Readonly<Record<string, Shape>> = {
  vault_info: { method: 'vault.info', properties: [], required: [], annotations: READ, ranges: {}, sample: {} },
  list_notes: {
    method: 'notes.list',
    properties: ['folder', 'recursive', 'limit', 'cursor'],
    required: [],
    annotations: READ,
    ranges: {
      folder: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      recursive: [],
      limit: ['minimum=1', `maximum=${LIMITS.listMax}`],
      cursor: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
    },
    sample: { folder: 'Projects', recursive: false, limit: 10, cursor: 'Projects/a.md' },
  },
  search_notes: {
    method: 'notes.search',
    properties: ['query', 'folder', 'limit'],
    required: ['query'],
    annotations: READ,
    ranges: {
      query: ['minLength=1', `maxLength=${LIMITS.maxQueryLength}`],
      folder: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      limit: ['minimum=1', `maximum=${LIMITS.searchMax}`],
    },
    sample: { query: 'alpha', folder: 'Projects', limit: 5 },
  },
  read_note: {
    method: 'notes.read',
    properties: ['path', 'heading', 'maxBytes'],
    required: ['path'],
    annotations: READ,
    ranges: {
      path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      heading: ['minLength=1', `maxLength=${LIMITS.maxHeadingLength}`],
      maxBytes: ['minimum=1', `maximum=${LIMITS.maxNoteBytes}`],
    },
    sample: { path: 'a.md', heading: '## State', maxBytes: 100 },
  },
  open_note: {
    method: 'notes.open',
    properties: ['path', 'heading'],
    required: ['path'],
    annotations: READ,
    ranges: {
      path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      heading: ['minLength=1', `maxLength=${LIMITS.maxHeadingLength}`],
    },
    sample: { path: 'a.md', heading: 'State' },
  },
  create_note: {
    method: 'notes.create',
    properties: ['path', 'content'],
    required: ['path', 'content'],
    annotations: ADD,
    ranges: { path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`], content: [] },
    sample: { path: 'new.md', content: 'text' },
  },
  append_to_note: {
    method: 'notes.append',
    properties: ['path', 'content'],
    required: ['path', 'content'],
    annotations: ADD,
    ranges: { path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`], content: ['minLength=1'] },
    sample: { path: 'a.md', content: 'text' },
  },
  insert_after_heading: {
    method: 'notes.insertAfterHeading',
    properties: ['path', 'heading', 'content', 'position'],
    required: ['path', 'heading', 'content'],
    annotations: ADD,
    ranges: {
      path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      heading: ['minLength=1', `maxLength=${LIMITS.maxHeadingLength}`],
      content: ['minLength=1'],
      position: [],
    },
    sample: { path: 'a.md', heading: 'State', content: 'text', position: 'start' },
  },
  replace_in_note: {
    method: 'notes.replace',
    properties: ['path', 'oldText', 'newText', 'expectedSha256'],
    required: ['path', 'oldText', 'newText'],
    annotations: CHANGE,
    ranges: {
      path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      oldText: ['minLength=1'],
      newText: [],
      expectedSha256: ['minLength=64', 'maxLength=64'],
    },
    sample: { path: 'a.md', oldText: 'alpha', newText: 'gamma', expectedSha256: SHA },
  },
  set_property: {
    method: 'notes.setProperty',
    properties: ['path', 'key', 'value'],
    required: ['path', 'key', 'value'],
    annotations: CHANGE,
    ranges: {
      path: ['minLength=1', `maxLength=${LIMITS.maxPathLength}`],
      key: ['minLength=1', `maxLength=${LIMITS.propertyKeyMax}`],
      value: [`maxLength=${LIMITS.propertyTextMax}`, `maxLength=${LIMITS.propertyListItemMax}`],
    },
    sample: { path: 'a.md', key: 'status', value: ['one', 'two'] },
  },
  list_changes: {
    method: 'changes.list',
    properties: ['limit'],
    required: [],
    annotations: READ,
    ranges: { limit: ['minimum=1', `maximum=${LIMITS.changesMax}`] },
    sample: { limit: 5 },
  },
  undo_change: {
    method: 'changes.undo',
    properties: ['id'],
    required: ['id'],
    annotations: CHANGE,
    ranges: { id: ['minLength=12', 'maxLength=12'] },
    sample: { id: '0123456789ab' },
  },
};

const NAMES = ['vault_info', 'list_notes', 'search_notes', 'read_note', 'open_note', 'create_note', 'append_to_note', 'insert_after_heading', 'replace_in_note', 'set_property', 'list_changes', 'undo_change'];
const RANGE_KEYWORDS = ['minimum', 'maximum', 'minLength', 'maxLength'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const propertiesOf = (tool: ToolDefinition): Record<string, unknown> => {
  const properties = tool.inputSchema['properties'];
  if (!isRecord(properties)) throw new Error(`${tool.name} has no properties`);
  return properties;
};

const rangesIn = (schema: unknown): string[] => {
  if (Array.isArray(schema)) return schema.flatMap(rangesIn);
  if (!isRecord(schema)) return [];
  return Object.entries(schema).flatMap(([key, value]) => (RANGE_KEYWORDS.includes(key) ? [`${key}=${String(value)}`] : rangesIn(value)));
};

const toolNamed = (name: string): ToolDefinition => {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool named ${name}`);
  return tool;
};

const shapeOf = (name: string): Shape => {
  const shape = EXPECTED[name];
  if (shape === undefined) throw new Error(`no expected shape for ${name}`);
  return shape;
};

const requiredOf = (tool: ToolDefinition): readonly string[] => {
  const required = tool.inputSchema['required'] ?? [];
  if (!Array.isArray(required)) throw new Error(`${tool.name} has a required that is not a list`);
  return required.filter((entry): entry is string => typeof entry === 'string');
};

describe('TOOLS', () => {
  it('holds exactly the twelve tools, in order', () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(NAMES);
  });

  it('maps each tool to a method of METHODS, and no two tools share one', () => {
    const methods = TOOLS.map((tool) => tool.method);
    for (const method of methods) expect(METHODS).toContain(method);
    expect(new Set(methods).size).toBe(methods.length);
    expect(methods).not.toContain('hello');
    expect(TOOLS.map((tool) => tool.method)).toEqual(NAMES.map((name) => shapeOf(name).method));
  });

  it('gives every tool an object schema that refuses unknown keys', () => {
    for (const tool of NAMES.map(toolNamed)) {
      expect(tool.inputSchema['type'], tool.name).toBe('object');
      expect(tool.inputSchema['additionalProperties'], tool.name).toBe(false);
    }
  });

  it('names the same fields and required fields as the params of section 8', () => {
    for (const tool of NAMES.map(toolNamed)) {
      const shape = shapeOf(tool.name);
      expect(Object.keys(propertiesOf(tool)).sort(), tool.name).toEqual([...shape.properties].sort());
      expect([...requiredOf(tool)].sort(), tool.name).toEqual([...shape.required].sort());
    }
  });

  it('gives each tool the annotations of the table', () => {
    for (const tool of NAMES.map(toolNamed)) expect(tool.annotations, tool.name).toEqual(shapeOf(tool.name).annotations);
  });

  it('gives each field the ranges of section 8, read from LIMITS where there is one', () => {
    for (const tool of NAMES.map(toolNamed)) {
      const shape = shapeOf(tool.name);
      const properties = propertiesOf(tool);
      for (const [field, expected] of Object.entries(shape.ranges)) {
        expect(rangesIn(properties[field]).sort(), `${tool.name}.${field}`).toEqual([...expected].sort());
      }
    }
  });

  it('gives each tool a one or two sentence description that names its level', () => {
    for (const tool of NAMES.map(toolNamed)) {
      const sentences = tool.description.split(/(?<=\.)\s+/u).filter((sentence) => sentence.length > 0);
      expect(sentences.length, tool.name).toBeGreaterThanOrEqual(1);
      expect(sentences.length, tool.name).toBeLessThanOrEqual(2);
      const level = tool.annotations.readOnlyHint ? 'read' : 'edit';
      expect(tool.description, tool.name).toContain(`level ${level}`);
    }
  });

  it('accepts an object holding every property of the schema, and refuses one more key', () => {
    for (const tool of NAMES.map(toolNamed)) {
      const shape = shapeOf(tool.name);
      expect(Object.keys(shape.sample).sort(), tool.name).toEqual(Object.keys(propertiesOf(tool)).sort());
      const accepted = parseParams(shape.method, shape.sample);
      expect(accepted.ok, tool.name).toBe(true);
      const refused = parseParams(shape.method, { ...shape.sample, extra: 1 });
      expect(refused.ok, tool.name).toBe(false);
      if (!refused.ok) expect(refused.error.code, tool.name).toBe('BAD_REQUEST');
    }
  });

  it('exports the two texts for a lost connection', () => {
    expect(BRIDGE_DROPPED_TEXT).toBe('The connection to Gatehouse was lost before it answered. Try again.');
    expect(BRIDGE_DROPPED_CHANGE_TEXT).toBe(
      'The connection to Gatehouse was lost before it answered. The change may have been made: look at list_changes before you try again.',
    );
  });
});
