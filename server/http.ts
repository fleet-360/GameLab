/**
 * The request pipeline behind every api/ file (and the local dev server): match the route, check
 * the variables it needs, check the session of an admin route or the token of a participant
 * route, parse the body, open the Db (a checked route opened it already), run the handler, write
 * JSON, and end the Db before returning (CLAUDE.md). A streamed body (the CSV exports) keeps the
 * Db until its last chunk instead. Uses only Web-standard Request and Response.
 */
import type { Rng } from '../src/engine/index.js';
import { readAdminSession, type AdminSession } from './auth.js';
import type { ClosableDb } from './db/index.js';
import { MisconfiguredError, readEnv, type EnvSource } from './env.js';
import { errorBody, errorForLog, type ErrorCode } from './errors.js';
import { readParticipantAuth, type ParticipantAuth } from './participant-auth.js';
import { cryptoRng } from './random.js';
import { matchRoute, routes as defaultRoutes, type Route, type RouteGroup } from './routes.js';

export interface ApiOptions {
  /** Serve only this group's routes, as its api/ file does. Omit to serve every route. */
  readonly group?: RouteGroup;
  /** Usually process.env. */
  readonly env: EnvSource;
  /** Opens the Db for one request; throws MisconfiguredError when it cannot (no DATABASE_URL). */
  readonly openDb: (env: EnvSource) => ClosableDb;
  /** The route table; tests pass their own. */
  readonly routes?: readonly Route[];
  /** The random source handlers draw from; tests pass a seeded one. Defaults to the system's. */
  readonly rng?: Rng;
}

/** Larger JSON bodies are refused; game definitions are the largest and stay far below it. */
export const MAX_BODY_BYTES = 256 * 1024;

const BASE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['content-type', 'application/json; charset=utf-8'],
  ['cache-control', 'no-store'],
  ['x-content-type-options', 'nosniff'],
];

class RequestError extends Error {
  constructor(
    readonly status: 400 | 413,
    readonly code: ErrorCode,
  ) {
    super(code);
  }
}

export function jsonResponse(
  status: number,
  body: unknown,
  extra: ReadonlyArray<readonly [string, string]> = [],
): Response {
  const headers = new Headers();
  for (const [name, value] of BASE_HEADERS) headers.set(name, value);
  for (const [name, value] of extra) {
    if (name.toLowerCase() === 'cache-control' || name.toLowerCase() === 'content-type') headers.set(name, value);
    else headers.append(name, value);
  }
  // 204 and 304 responses cannot carry a body.
  const payload = status === 204 || status === 304 ? null : JSON.stringify(body);
  return new Response(payload, { status, headers });
}

/**
 * A streamed response: chunks are read from the handler's stream as the client takes them, and the
 * Db is ended once, when the stream ends, fails or is cancelled. A failure after the status was sent
 * cannot become an error response, so it errors the body: the client sees a broken transfer rather
 * than a file that looks complete.
 */
function streamResponse(
  status: number,
  stream: AsyncIterable<string>,
  extra: ReadonlyArray<readonly [string, string]>,
  db: ClosableDb,
  label: string,
): Response {
  const iterator = stream[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  let ended = false;
  const endDb = async () => {
    if (ended) return;
    ended = true;
    await db.end().catch((error: unknown) => {
      console.error('Closing the database connection failed:', errorForLog(error));
    });
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          await endDb();
          controller.close();
        } else {
          controller.enqueue(encoder.encode(next.value));
        }
      } catch (error) {
        console.error(`${label} failed while streaming:`, errorForLog(error));
        await endDb();
        controller.error(error);
      }
    },
    async cancel() {
      try {
        await iterator.return?.();
      } finally {
        await endDb();
      }
    },
  });
  const headers = new Headers();
  for (const [name, value] of BASE_HEADERS) headers.set(name, value);
  for (const [name, value] of extra) headers.set(name, value);
  return new Response(body, { status, headers });
}

function errorResponse(status: number, code: ErrorCode, extra?: ReadonlyArray<readonly [string, string]>): Response {
  return jsonResponse(status, errorBody(code), extra);
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'DELETE') return undefined;
  // Every write declares JSON, even with no body. A cross-site page cannot send this content type
  // without a CORS preflight, which no route grants, so a forged form post stops here.
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) throw new RequestError(400, 'bad_request');
  if (!request.body) return undefined;
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new RequestError(413, 'body_too_large');

  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError(413, 'body_too_large');
    }
    chunks.push(value);
  }
  if (size === 0) return undefined;

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new RequestError(400, 'bad_request');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RequestError(400, 'bad_request');
  }
}

export async function handleApiRequest(request: Request, options: ApiOptions): Promise<Response> {
  const url = new URL(request.url);
  const match = matchRoute(options.routes ?? defaultRoutes, request.method, url.pathname, options.group);
  if (match.kind === 'not_found') return errorResponse(404, 'not_found');
  if (match.kind === 'method_not_allowed') {
    return errorResponse(405, 'method_not_allowed', [['allow', match.allow.join(', ')]]);
  }

  const { route, params } = match;
  let db: ClosableDb | undefined;
  try {
    const env = readEnv(options.env, route.env);
    // The session or token comes before the body: without a valid one, the route answers 401
    // whatever it sent.
    let session: AdminSession | null = null;
    let participant: ParticipantAuth | null = null;
    if (route.auth === 'admin') {
      db = options.openDb(options.env);
      session = await readAdminSession(request.headers, db, env);
      if (!session) return errorResponse(401, 'unauthorized');
    } else if (route.auth === 'participant') {
      db = options.openDb(options.env);
      // participantRoute declares PARTICIPANT_TOKEN_SECRET, so readEnv has checked it.
      const found = await readParticipantAuth(request.headers, db, env);
      if (found === 'expired') return errorResponse(401, 'token_expired');
      if (!found) return errorResponse(401, 'token_invalid');
      participant = found;
    }
    const body = await readBody(request);
    db ??= options.openDb(options.env);
    const input = { params, query: url.searchParams, body, headers: request.headers };
    const result = await route.run(input, db, env, { session, participant, rng: options.rng ?? cryptoRng });
    if (result.stream) {
      const response = streamResponse(result.status, result.stream, result.headers ?? [], db, `${route.method} ${route.path}`);
      // The stream owns the Db from here on and ends it.
      db = undefined;
      return response;
    }
    return jsonResponse(result.status, result.body, result.headers);
  } catch (error) {
    if (error instanceof RequestError) return errorResponse(error.status, error.code);
    if (error instanceof MisconfiguredError) {
      // The variable's name only, never its value.
      console.error(`${route.method} ${route.path}: ${error.variable} is ${error.problem.replace('_', ' ')}`);
      return errorResponse(500, 'misconfigured');
    }
    console.error(`${route.method} ${route.path} failed:`, errorForLog(error));
    return errorResponse(500, 'internal');
  } finally {
    if (db) {
      await db.end().catch((error: unknown) => {
        console.error('Closing the database connection failed:', errorForLog(error));
      });
    }
  }
}
