import type { BridgeError, PropertyValue } from '../shared/protocol';
import type { Result } from '../shared/result';

export type RealLocation =
  | { readonly kind: 'real'; readonly path: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unresolved' };
export type RealPathPort = {
  readonly vaultRoot: string;
  readonly locate: (absolutePath: string) => RealLocation;
  readonly listedPaths: () => readonly string[];
};
export type Clock = { readonly now: () => number };
export type NoteStat = { readonly path: string; readonly size: number; readonly mtime: number };
export type ModifyOutcome = { readonly before: string; readonly after: string };
export type VaultPort = {
  readonly name: string;
  readonly listNotes: () => readonly NoteStat[];
  readonly stat: (path: string) => NoteStat | null;
  readonly exists: (path: string) => boolean;
  readonly read: (path: string) => Promise<string>;
  readonly create: (path: string, content: string) => Promise<void>;
  readonly modify: (path: string, change: (current: string) => Result<string, BridgeError>) => Promise<Result<ModifyOutcome, BridgeError>>;
  readonly setProperty: (path: string, key: string, value: PropertyValue) => Promise<ModifyOutcome>;
  readonly trash: (path: string) => Promise<void>;
  readonly open: (path: string, heading: string | null) => Promise<void>;
  readonly show: (path: string) => Promise<void>;
};
