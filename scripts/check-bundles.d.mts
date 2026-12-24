type Imports = { readonly imports: readonly { readonly path: string; readonly external?: boolean }[] };

export type BundleRecord = { readonly inputs: Readonly<Record<string, Imports>>; readonly outputs: Readonly<Record<string, Imports>> };

export declare const bundleProblems: (metaPath: string, meta: BundleRecord, pinnedThree: string | undefined) => readonly string[];
