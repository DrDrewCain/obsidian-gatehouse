const SURROGATE = /\p{Surrogate}/u;

export const utf8Length = (text: string): number => Buffer.byteLength(text, 'utf8');

export const isWellFormed = (text: string): boolean => !SURROGATE.test(text);
