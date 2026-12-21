import type { AdminEnvName, AdminSession } from '../auth.js';
import type { Db } from '../db/index.js';
import type { EnvName } from '../env.js';

/** What a handler gets from the request; it validates the parts it uses. */
export interface RequestInput {
  /** Path parameters, decoded: { id } for /api/admin/games/:id. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  /** The parsed JSON body, or undefined when there is none. */
  readonly body: unknown;
  readonly headers: Headers;
}

/** What a handler gets from the server: the Db for this request and the variables it declared. */
export interface HandlerDeps<N extends EnvName = never> {
  readonly db: Db;
  readonly env: Readonly<Record<N, string>>;
}

export interface HandlerResult {
  readonly status: number;
  /** Sent as JSON. */
  readonly body: unknown;
  /** Extra headers; a name may repeat (set-cookie). */
  readonly headers?: ReadonlyArray<readonly [string, string]>;
}

/** One function per route (CLAUDE.md): tests call it directly with a PGlite Db. */
export type Handler<N extends EnvName = never> = (
  input: RequestInput,
  deps: HandlerDeps<N>,
) => Promise<HandlerResult>;

/**
 * An admin route's handler. The pipeline has already checked the session cookie and its row
 * (server/auth.ts) before reading the body, and passes the session on.
 */
export interface AdminDeps extends HandlerDeps<AdminEnvName> {
  readonly session: AdminSession;
}

export type AdminHandler = (input: RequestInput, deps: AdminDeps) => Promise<HandlerResult>;
