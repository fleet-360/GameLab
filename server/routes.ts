/**
 * Maps method and path to a handler (CLAUDE.md). The four files in api/ (health, sweep, admin,
 * participant) each serve their own group of routes through this table; the local dev server
 * (scripts/dev-api.ts) serves all of them. The full route table planned for stages 2 to 5 is in
 * docs/port-map.md, "Route table".
 */
import type { Db } from './db/index.js';
import type { EnvName } from './env.js';
import { health } from './handlers/health.js';
import type { Handler, HandlerResult, RequestInput } from './handlers/types.js';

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
  readonly segments: readonly string[];
  readonly run: (input: RequestInput, db: Db, env: Readonly<Record<string, string>>) => Promise<HandlerResult>;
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

/** Defines a route. Its group is the path's second segment: /api/<group>/... */
export function route<const N extends EnvName = never>(
  method: HttpMethod,
  path: string,
  env: readonly N[],
  handler: Handler<N>,
): Route {
  const segments = splitPath(path);
  const group = ROUTE_GROUPS.find((name) => segments?.[0] === 'api' && segments[1] === name);
  if (!segments || !group) throw new Error(`Route ${method} ${path} must start with /api/<group>/.`);
  return {
    method,
    path,
    group,
    env,
    segments,
    run: (input, db, values) => handler(input, { db, env: values }),
  };
}

export const routes: readonly Route[] = [route('GET', '/api/health', [], health)];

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
