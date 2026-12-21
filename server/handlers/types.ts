import type { Rng } from '../../src/engine/index.js';
import type { AdminEnvName, AdminSession } from '../auth.js';
import type { Db } from '../db/index.js';
import type { EnvName } from '../env.js';
import type { ParticipantAuth, ParticipantEnvName } from '../participant-auth.js';

/** What a handler gets from the request; it validates the parts it uses. */
export interface RequestInput {
  /** Path parameters, decoded: { id } for /api/admin/games/:id. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  /** The parsed JSON body, or undefined when there is none. */
  readonly body: unknown;
  readonly headers: Headers;
}

/**
 * What a handler gets from the server: the Db for this request, the variables it declared, and
 * the random source for draws (matching, the first mover, the payment); tests inject a seeded one.
 */
export interface HandlerDeps<N extends EnvName = never> {
  readonly db: Db;
  readonly env: Readonly<Record<N, string>>;
  readonly rng: Rng;
}

export interface HandlerResult {
  readonly status: number;
  /** Sent as JSON, unless `stream` is set. */
  readonly body: unknown;
  /** Extra headers; a name may repeat (set-cookie). A stream sets its own content-type here. */
  readonly headers?: ReadonlyArray<readonly [string, string]>;
  /**
   * The response body as text chunks, read only as the client takes them (the CSV exports). The
   * pipeline then keeps the Db open until the stream ends, fails or is cancelled, and ends it there.
   */
  readonly stream?: AsyncIterable<string>;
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

/**
 * A participant route's handler. The pipeline has already checked the token's signature, that its
 * participant still exists in its experiment and that it has not expired (server/participant-auth.ts),
 * before reading the body.
 */
export interface ParticipantDeps extends HandlerDeps<ParticipantEnvName> {
  readonly participant: ParticipantAuth;
}

export type ParticipantHandler = (input: RequestInput, deps: ParticipantDeps) => Promise<HandlerResult>;
