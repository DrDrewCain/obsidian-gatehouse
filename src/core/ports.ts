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
