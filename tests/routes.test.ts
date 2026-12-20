import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HandlerResult } from '../server/handlers/types.js';
import { matchRoute, route, routes } from '../server/routes.js';

const ok = async (): Promise<HandlerResult> => ({ status: 200, body: {} });

const table = [
  route('GET', '/api/health', [], ok),
  route('GET', '/api/admin/games/:id', [], ok),
  route('PUT', '/api/admin/games/:id', [], ok),
  route('POST', '/api/admin/games/:id/approve', [], ok),
  route('POST', '/api/participant/join', [], ok),
];

describe('matchRoute', () => {
  it('finds a route and decodes its parameters', () => {
    const match = matchRoute(table, 'GET', '/api/admin/games/a%20b');
    expect(match.kind).toBe('found');
    if (match.kind === 'found') {
      expect(match.route.path).toBe('/api/admin/games/:id');
      expect(match.params).toEqual({ id: 'a b' });
    }
  });

  it('accepts one trailing slash', () => {
    expect(matchRoute(table, 'GET', '/api/health/').kind).toBe('found');
  });

  it('answers method_not_allowed with the allowed methods', () => {
    expect(matchRoute(table, 'DELETE', '/api/admin/games/1')).toEqual({
      kind: 'method_not_allowed',
      allow: ['GET', 'PUT'],
    });
  });

  it.each(['/api/nothing', '/api/admin/games', '/api/admin/games/1/2', '/api//health', '/api/admin/games/%E0%A4%A', 'api/health', '/'])(
    'answers not_found for %s',
    (path) => {
      expect(matchRoute(table, 'GET', path)).toEqual({ kind: 'not_found' });
    },
  );

  it("serves only the given group's routes", () => {
    expect(matchRoute(table, 'GET', '/api/health', 'admin')).toEqual({ kind: 'not_found' });
    expect(matchRoute(table, 'POST', '/api/participant/join', 'participant').kind).toBe('found');
    expect(matchRoute(table, 'POST', '/api/participant/join').kind).toBe('found');
  });
});

describe('route', () => {
  it('takes the group from the path', () => {
    expect(route('GET', '/api/sweep', [], ok).group).toBe('sweep');
  });

  it.each(['/health', '/api/other/x', '/api', 'api/health'])('refuses a path outside /api/<group>/: %s', (path) => {
    expect(() => route('GET', path, [], ok)).toThrow(/must start with \/api\/<group>\//);
  });
});

describe('the route table', () => {
  it('has one handler per method and path', () => {
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('has an api/ file for every group it uses', () => {
    const files = new Set(readdirSync(new URL('../api/', import.meta.url)));
    for (const r of routes) expect(files.has(`${r.group}.ts`)).toBe(true);
  });

  it('keeps api/ to the four planned function files (Vercel Hobby allows 12 per deployment)', () => {
    const files = readdirSync(new URL('../api/', import.meta.url));
    for (const file of files) expect(['health.ts', 'sweep.ts', 'admin.ts', 'participant.ts']).toContain(file);
  });
});
