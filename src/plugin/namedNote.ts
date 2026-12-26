import type { Method } from '../shared/protocol';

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

export const noteNamedBy = ({ method, path }: { readonly method: Method; readonly path: string | null }): string | null =>
  NAMES_A_NOTE[method] ? path : null;
