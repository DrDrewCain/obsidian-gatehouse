import { describe, expect, it } from 'vitest';
import { noteNamedBy } from '../../src/plugin/namedNote';
import { METHODS } from '../../src/shared/protocol';
import type { Method } from '../../src/shared/protocol';

const NAMES_A_NOTE: Readonly<Record<Method, boolean>> = {
  hello: false,
  'vault.info': false,
  'notes.list': false,
  'notes.search': false,
  'notes.read': true,
  'notes.open': true,
  'notes.create': true,
  'notes.append': true,
  'notes.insertAfterHeading': true,
  'notes.replace': true,
  'notes.setProperty': true,
  'changes.list': false,
  'changes.undo': true,
  'lessons.recall': false,
  'lessons.remember': true,
  'lessons.mark': true,
  'lessons.review': false,
};

describe('the note a request names', () => {
  it.each(METHODS)('%s is classified', (method) => {
    expect(noteNamedBy({ method, path: 'Notes/a.md' })).toBe(NAMES_A_NOTE[method] ? 'Notes/a.md' : null);
  });

  it('is none without a path', () => {
    expect(noteNamedBy({ method: 'notes.read', path: null })).toBeNull();
  });
});
