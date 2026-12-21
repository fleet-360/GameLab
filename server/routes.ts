/**
 * Maps method and path to a handler (CLAUDE.md). The four files in api/ (health, sweep, admin,
 * participant) each serve their own group of routes through this table; the local dev server
 * (scripts/dev-api.ts) serves all of them. The full route table planned for stages 2 to 5 is in
 * docs/port-map.md, "Route table".
 */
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
import { health } from './handlers/health.js';
import type { AdminHandler, Handler, HandlerResult, RequestInput } from './handlers/types.js';

export const ROUTE_GROUPS = ['health', 'sweep', 'admin', 'participant'] as const;
export type RouteGroup = (typeof ROUTE_GROUPS)[number];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface Route {
  readonly method: HttpMethod;
  /** Like /api/admin/games/:id. */
  readonly path: string;
  readonly group: RouteGroup;
  /** Variables checked before the handler runs (they fail closed). */
  readonly env: readonly EnvName[];
  /**
   * admin: the pipeline checks the session cookie and its row after the variables and before the
   * body, and answers 401 without a valid session (rule 15).
   */
  readonly auth: 'none' | 'admin';
  readonly segments: readonly string[];
  readonly run: (
    input: RequestInput,
    db: Db,
    env: Readonly<Record<string, string>>,
    session: AdminSession | null,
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
    run: (input, db, values) => handler(input, { db, env: values }),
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
    run: (input, db, values, session) => {
      if (!session) throw new Error(`${method} ${path} ran without an admin session`);
      return handler(input, { db, env: values, session });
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
