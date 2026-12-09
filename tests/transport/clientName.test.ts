import { describe, expect, it } from 'vitest';
import { cleanClientName } from '../../src/transport/clientName';

describe('cleanClientName', () => {
  it('leaves Claude Code unchanged', () => {
    expect(cleanClientName('Claude Code')).toBe('Claude Code');
  });

  it('turns a<b>&"c into abc', () => {
    expect(cleanClientName('a<b>&"c')).toBe('abc');
  });

  it('drops a line break and an escape character', () => {
    expect(cleanClientName('Claude\nCode\u001b[31m')).toBe('ClaudeCode31m');
  });

  it('keeps letters, digits, space, dot, underscore and hyphen', () => {
    expect(cleanClientName('Agent_1.2-beta x')).toBe('Agent_1.2-beta x');
  });

  it('cuts 80 characters to 64', () => {
    expect(cleanClientName('a'.repeat(80))).toBe('a'.repeat(64));
  });

  it('turns <<>> into agent', () => {
    expect(cleanClientName('<<>>')).toBe('agent');
  });

  it('turns runs of spaces into one and drops spaces at the ends', () => {
    expect(cleanClientName('  Claude   Code  ')).toBe('Claude Code');
  });

  it('cuts 63 letters, a space and more letters to the 63 letters', () => {
    expect(cleanClientName(`${'a'.repeat(63)} bbbb`)).toBe('a'.repeat(63));
  });

  it.each(['you', 'YOU', ' You ', 'y<o>u', 'unknown', 'Unknown'])('turns %j into agent', (name) => {
    expect(cleanClientName(name)).toBe('agent');
  });

  it.each(['you2', 'your agent'])('leaves %j unchanged', (name) => {
    expect(cleanClientName(name)).toBe(name);
  });

  it('turns a name of Cyrillic letters only into agent', () => {
    expect(cleanClientName('\u041a\u043b\u043e\u0434')).toBe('agent');
  });

  it('turns Cla, a Cyrillic u, de into Clade', () => {
    expect(cleanClientName('Cla\u0443de')).toBe('Clade');
  });
});
