/**
 * Maps method and path to a handler (CLAUDE.md). The four files in api/ (health, sweep, admin,
 * participant) each serve their own group of routes through this table; the local dev server
 * (scripts/dev-api.ts) serves all of them. The full route table planned for stages 2 to 5 is in
 * docs/port-map.md, "Route table".
 */
import type { Rng } from '../src/engine/index.js';
import { ADMIN_ENV, type AdminSession } from './auth.js';
import type { Db } from './db/index.js';
import type { EnvName } from './env.js';
import { adminLogin, adminLogout, adminSession } from './handlers/admin-auth.js';
import {
  createExperiment,
  getExperiment,
  listExperiments,
  setExperimentStatus,
  updateExperiment,
} from './handlers/admin-experiments.js';
import {
  approveGame,
  createGame,
  deleteGame,
  duplicateGame,
  getGame,
  listGames,
  returnGame,
  submitGame,
  updateGame,
} from './handlers/admin-games.js';
import { exportCsv } from './handlers/admin-export.js';
import { experimentMonitor } from './handlers/admin-monitor.js';
import { releaseParticipant } from './handlers/admin-participants.js';
import { health } from './handlers/health.js';
import { join, participantSession, publicExperiment, submitQuiz } from './handlers/participant-entry.js';
import { lobby } from './handlers/participant-lobby.js';
import { gameAction, gameState } from './handlers/participant-play.js';
import { CRON_ENV, cronSweep } from './handlers/sweep.js';
import type { AdminHandler, Handler, HandlerResult, ParticipantHandler, RequestInput } from './handlers/types.js';
import { PARTICIPANT_ENV, type ParticipantAuth } from './participant-auth.js';

export const ROUTE_GROUPS = ['health', 'sweep', 'admin', 'participant'] as const;
export type RouteGroup = (typeof ROUTE_GROUPS)[number];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** What the pipeline found before the handler runs. */
export interface RouteContext {
  /** An admin route's session (rule 15). */
  readonly session: AdminSession | null;
  /** A participant route's caller, from the token. */
  readonly participant: ParticipantAuth | null;
  /** The random source for draws; tests inject a seeded one. */
  readonly rng: Rng;
}

export interface Route {
  readonly method: HttpMethod;
  /** Like /api/admin/games/:id. */
  readonly path: string;
  readonly group: RouteGroup;
  /** Variables checked before the handler runs (they fail closed). */
  readonly env: readonly EnvName[];
  /**
   * admin: the pipeline checks the session cookie and its row after the variables and before the
   * body, and answers 401 without a valid session (rule 15). participant: it checks the bearer
   * token the same way, and answers 401 token_invalid or token_expired (Q7).
   */
  readonly auth: 'none' | 'admin' | 'participant';
  readonly segments: readonly string[];
  readonly run: (
    input: RequestInput,
    db: Db,
    env: Readonly<Record<string, string>>,
    context: RouteContext,
  ) => Promise<HandlerResult>;
}

/** Splits a path into decoded segments; null if it is not a clean absolute path. */
function splitPath(pathname: string): string[] | null {
  if (!pathname.startsWith('/')) return null;
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const segments = trimmed.slice(1).split('/');
  if (segments.some((segment) => segment === '')) return null;
  try {
    return segments.map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

function place(method: HttpMethod, path: string): { group: RouteGroup; segments: string[] } {
  const segments = splitPath(path);
  const group = ROUTE_GROUPS.find((name) => segments?.[0] === 'api' && segments[1] === name);
  if (!segments || !group) throw new Error(`Route ${method} ${path} must start with /api/<group>/.`);
  return { group, segments };
}

/** Defines a route. Its group is the path's second segment: /api/<group>/... */
export function route<const N extends EnvName = never>(
  method: HttpMethod,
  path: string,
  env: readonly N[],
  handler: Handler<N>,
): Route {
  return {
    method,
    path,
    ...place(method, path),
    env,
    auth: 'none',
    run: (input, db, values, { rng }) => handler(input, { db, env: values, rng }),
  };
}

/** Defines an admin route: it needs ADMIN_PASSWORD and ADMIN_SESSION_SECRET, and a valid session. */
export function adminRoute(method: HttpMethod, path: string, handler: AdminHandler): Route {
  return {
    method,
    path,
    ...place(method, path),
    env: ADMIN_ENV,
    auth: 'admin',
    run: (input, db, values, { session, rng }) => {
      if (!session) throw new Error(`${method} ${path} ran without an admin session`);
      return handler(input, { db, env: values, session, rng });
    },
  };
}

/** Defines a participant route: it needs PARTICIPANT_TOKEN_SECRET, and a valid token (Q7). */
export function participantRoute(method: HttpMethod, path: string, handler: ParticipantHandler): Route {
  return {
    method,
    path,
    ...place(method, path),
    env: PARTICIPANT_ENV,
    auth: 'participant',
    run: (input, db, values, { participant, rng }) => {
      if (!participant) throw new Error(`${method} ${path} ran without a participant token`);
      return handler(input, { db, env: values, participant, rng });
    },
  };
}

export const routes: readonly Route[] = [
  route('GET', '/api/health', [], health),
  // Admin area (stage 2). Only the login runs without a session.
  route('POST', '/api/admin/login', ADMIN_ENV, adminLogin),
  adminRoute('POST', '/api/admin/logout', adminLogout),
  adminRoute('GET', '/api/admin/session', adminSession),
  adminRoute('GET', '/api/admin/games', listGames),
  adminRoute('POST', '/api/admin/games', createGame),
  adminRoute('GET', '/api/admin/games/:id', getGame),
  adminRoute('PUT', '/api/admin/games/:id', updateGame),
  adminRoute('DELETE', '/api/admin/games/:id', deleteGame),
  adminRoute('POST', '/api/admin/games/:id/submit', submitGame),
  adminRoute('POST', '/api/admin/games/:id/approve', approveGame),
  adminRoute('POST', '/api/admin/games/:id/return', returnGame),
  adminRoute('POST', '/api/admin/games/:id/duplicate', duplicateGame),
  adminRoute('GET', '/api/admin/experiments', listExperiments),
  adminRoute('POST', '/api/admin/experiments', createExperiment),
  adminRoute('GET', '/api/admin/experiments/:id', getExperiment),
  adminRoute('PUT', '/api/admin/experiments/:id', updateExperiment),
  adminRoute('PATCH', '/api/admin/experiments/:id/status', setExperimentStatus),
  // Q23: frees the identifier of a participant who has not answered the quiz (stage 3).
  adminRoute('POST', '/api/admin/experiments/:id/participants/release', releaseParticipant),
  // The monitor and the CSV exports (stage 5); both run the lazy sweep first.
  adminRoute('GET', '/api/admin/experiments/:id/status', experimentMonitor),
  adminRoute('GET', '/api/admin/experiments/:id/export/:file', exportCsv),
  // Participant entry and matching (stage 3). Every participant route needs
  // PARTICIPANT_TOKEN_SECRET, and fails closed without it, even those that run before a token exists.
  route('GET', '/api/participant/experiments/:id', PARTICIPANT_ENV, publicExperiment),
  route('POST', '/api/participant/join', PARTICIPANT_ENV, join),
  participantRoute('GET', '/api/participant/session', participantSession),
  participantRoute('POST', '/api/participant/quiz', submitQuiz),
  participantRoute('POST', '/api/participant/lobby', lobby),
  // Live play (stage 4), in the same function as the rest of the participant traffic.
  participantRoute('POST', '/api/participant/state', gameState),
  participantRoute('POST', '/api/participant/action', gameAction),
  // The scheduled sweep (stage 4): CRON_SECRET as a bearer token, failing closed without it.
  route('GET', '/api/sweep', CRON_ENV, cronSweep),
];

export type RouteMatch =
  | { readonly kind: 'found'; readonly route: Route; readonly params: Record<string, string> }
  | { readonly kind: 'method_not_allowed'; readonly allow: readonly HttpMethod[] }
  | { readonly kind: 'not_found' };

function matchSegments(pattern: readonly string[], actual: readonly string[]): Record<string, string> | null {
  if (pattern.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const value = actual[index] as string;
    if (part.startsWith(':')) params[part.slice(1)] = value;
    else if (part !== value) return null;
  }
  return params;
}

/**
 * Finds the route for a request. With a group, only that group's routes count, as in the api/
 * file that serves the group; without one, every route counts (the local dev server).
 */
export function matchRoute(
  table: readonly Route[],
  method: string,
  pathname: string,
  group?: RouteGroup,
): RouteMatch {
  const actual = splitPath(pathname);
  if (!actual) return { kind: 'not_found' };
  const allow: HttpMethod[] = [];
  for (const candidate of table) {
    if (group !== undefined && candidate.group !== group) continue;
    const params = matchSegments(candidate.segments, actual);
    if (!params) continue;
    if (candidate.method === method) return { kind: 'found', route: candidate, params };
    if (!allow.includes(candidate.method)) allow.push(candidate.method);
  }
  return allow.length > 0 ? { kind: 'method_not_allowed', allow } : { kind: 'not_found' };
}
