import type { Level, Method } from '../shared/protocol';

const REQUIRED_LEVELS: Readonly<Record<Exclude<Method, 'hello'>, 'read' | 'edit'>> = {
  'vault.info': 'read',
  'notes.list': 'read',
  'notes.search': 'read',
  'notes.read': 'read',
  'notes.open': 'read',
  'changes.list': 'read',
  'notes.create': 'edit',
  'notes.append': 'edit',
  'notes.insertAfterHeading': 'edit',
  'notes.replace': 'edit',
  'notes.setProperty': 'edit',
  'changes.undo': 'edit',
  'lessons.recall': 'read',
  'lessons.review': 'read',
  'lessons.remember': 'edit',
  'lessons.mark': 'edit',
};

const RANKS: Readonly<Record<Level, number>> = { off: 0, read: 1, edit: 2 };

export const requiredLevel = (method: Exclude<Method, 'hello'>): 'read' | 'edit' => REQUIRED_LEVELS[method];

export const allows = (current: Level, required: 'read' | 'edit'): boolean => RANKS[current] >= RANKS[required];
