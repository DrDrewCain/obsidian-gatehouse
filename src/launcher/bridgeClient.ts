import type { BridgeError, ClientInfo, Method } from '../shared/protocol';
import type { Result } from '../shared/result';

export type BridgeFailure = { readonly kind: 'unavailable'; readonly message: string } | { readonly kind: 'refused'; readonly error: BridgeError };
export type BridgeClientOptions = { readonly runtimeDir: string; readonly uid: number; readonly vaultPath: string | null; readonly client: () => ClientInfo };
export type BridgeClient = { readonly call: (method: Exclude<Method, 'hello'>, params: unknown) => Promise<Result<unknown, BridgeFailure>>; readonly close: () => void };
