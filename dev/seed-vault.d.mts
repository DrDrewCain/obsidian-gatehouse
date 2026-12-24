import type { GraphInput } from '../src/brain/graph';

export type Seeded = { readonly refusal: string } | { readonly refusal: null; readonly written: number; readonly kept: number };

export declare const seedVault: (folder: string, sample: GraphInput) => Promise<Seeded>;
