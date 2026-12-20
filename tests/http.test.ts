import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ClosableDb } from '../server/db/index.js';
import { openNeonDb } from '../server/db/neon.js';
import { errorForLog } from '../server/errors.js';
import { pgliteDb } from '../server/db/pglite.js';
import type { HandlerResult } from '../server/handlers/types.js';
import { handleApiRequest, MAX_BODY_BYTES, type ApiOptions } from '../server/http.js';
import { route } from '../server/routes.js';
import { createTestDb, type TestDb } from './helpers/db.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb({ migrated: false });
});
afterAll(async () => {
  await t.close();
});

/** Opens a PGlite Db per request and records how often it was opened and ended. */
function tracked() {
  const stats = { opened: 0, ended: 0 };
  const openDb = (): ClosableDb => {
    stats.opened += 1;
    const db = pgliteDb(t.pg);
    return {
      ...db,
      end: async () => {
        stats.ended += 1;
        await db.end();
      },
    };
  };
  return { stats, openDb };
}

const call = (path: string, init: RequestInit, options: ApiOptions): Promise<Response> =>
  handleApiRequest(new Request(`http://localhost${path}`, init), options);

describe('GET /api/health through the pipeline', () => {
  it('answers 200 { ok: true } with no-store JSON headers, and ends the Db', async () => {
    const { stats, openDb } = tracked();
    const response = await call('/api/health', {}, { group: 'health', env: {}, openDb });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(stats).toEqual({ opened: 1, ended: 1 });
  });

  it('answers 500 misconfigured without DATABASE_URL, logging its name only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await call('/api/health', {}, { group: 'health', env: {}, openDb: openNeonDb });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: expect.any(String) as string, code: 'misconfigured' });
      expect(log).toHaveBeenCalledWith('GET /api/health: DATABASE_URL is missing');
    } finally {
      log.mockRestore();
    }
  });

  it('answers 404 for an unknown path and 405 for a wrong method, without opening the Db', async () => {
    const { stats, openDb } = tracked();
    const missing = await call('/api/nothing', {}, { env: {}, openDb });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: expect.any(String) as string, code: 'not_found' });
    const wrong = await call('/api/health', { method: 'POST' }, { env: {}, openDb });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('GET');
    expect(await call('/api/health', {}, { group: 'admin', env: {}, openDb }).then((r) => r.status)).toBe(404);
    expect(stats).toEqual({ opened: 0, ended: 0 });
  });
});

describe('the pipeline', () => {
  const seen: unknown[] = [];
  const echo = route('POST', '/api/participant/echo', [], async (input): Promise<HandlerResult> => {
    seen.push(input.body);
    return { status: 201, body: { body: input.body ?? null, params: input.params }, headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2']] };
  });
  const secret = route('GET', '/api/admin/secret', ['ADMIN_PASSWORD'], async (_input, { env }) => ({
    status: 200,
    body: { length: env.ADMIN_PASSWORD.length },
  }));
  const failing = route('GET', '/api/admin/fail', [], async () => {
    throw new Error('column "secret_detail" does not exist');
  });
  const routes = [echo, secret, failing];

  it('parses a JSON body and keeps repeated headers', async () => {
    const { openDb } = tracked();
    const response = await call(
      '/api/participant/echo',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: 1 }) },
      { env: {}, openDb, routes },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ body: { choice: 1 }, params: {} });
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('passes an empty body as undefined', async () => {
    const { openDb } = tracked();
    const init = { method: 'POST', headers: { 'content-type': 'application/json' } };
    const response = await call('/api/participant/echo', init, { env: {}, openDb, routes });
    expect(await response.json()).toEqual({ body: null, params: {} });
  });

  it.each([
    ['malformed JSON', { 'content-type': 'application/json' }, '{"choice":', 400, 'bad_request'],
    ['a form content type', { 'content-type': 'application/x-www-form-urlencoded' }, 'choice=1', 400, 'bad_request'],
    ['no content type', {}, '{"choice":1}', 400, 'bad_request'],
    ['a form post with no body', { 'content-type': 'application/x-www-form-urlencoded' }, undefined, 400, 'bad_request'],
    ['a post with no body and no content type', {}, undefined, 400, 'bad_request'],
    ['a body over the limit', { 'content-type': 'application/json' }, `"${'x'.repeat(MAX_BODY_BYTES)}"`, 413, 'body_too_large'],
  ])('refuses %s', async (_label, headers, body, status, code) => {
    const { stats, openDb } = tracked();
    const response = await call('/api/participant/echo', { method: 'POST', headers, body }, { env: {}, openDb, routes });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: expect.any(String) as string, code });
    expect(stats.opened).toBe(0);
  });

  it('checks the variables a route needs before running it, and fails closed', async () => {
    const { stats, openDb } = tracked();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const short = await call('/api/admin/secret', {}, { env: { ADMIN_PASSWORD: 'pw-9f3k' }, openDb, routes });
      expect(short.status).toBe(500);
      expect(await short.json()).toEqual({ error: expect.any(String) as string, code: 'misconfigured' });
      expect(log).toHaveBeenCalledWith('GET /api/admin/secret: ADMIN_PASSWORD is too short');
      expect(JSON.stringify(log.mock.calls)).not.toContain('pw-9f3k');
      expect(stats.opened).toBe(0);
    } finally {
      log.mockRestore();
    }
    const good = await call('/api/admin/secret', {}, { env: { ADMIN_PASSWORD: 'x'.repeat(16) }, openDb, routes });
    expect(await good.json()).toEqual({ length: 16 });
  });

  it('answers 500 internal without the error details, and still ends the Db', async () => {
    const { stats, openDb } = tracked();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await call('/api/admin/fail', {}, { env: {}, openDb, routes });
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: expect.any(String) as string, code: 'internal' });
      expect(text).not.toContain('secret_detail');
      expect(log).toHaveBeenCalled();
      expect(stats).toEqual({ opened: 1, ended: 1 });
    } finally {
      log.mockRestore();
    }
  });
});

describe('errorForLog', () => {
  it("logs an error's name, code, message and stack, never its other fields", () => {
    // A URL error keeps the whole value in `input`: here, a connection string with its password.
    let thrown: unknown;
    try {
      new URL('postgresql://owner:pw-9f3k/zz@ep-x.example.invalid/neondb');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'ERR_INVALID_URL' });
    const line = errorForLog(thrown);
    expect(line).toMatch(/^TypeError \[ERR_INVALID_URL\]: Invalid URL\n\s+at /);
    expect(line).not.toContain('pw-9f3k');
  });

  it('describes a thrown value that is not an Error by its type only', () => {
    expect(errorForLog('pw-9f3k')).toBe('a thrown string');
    expect(errorForLog({ password: 'pw-9f3k' })).toBe('a thrown Object');
  });

  it('names a thrown event, such as a failed WebSocket connection, and logs the error it holds', () => {
    class ErrorEvent {
      readonly type = 'error';
      readonly error = new Error('getaddrinfo ENOTFOUND ep-x.example.invalid');
      readonly target = { url: 'wss://ep-x.example.invalid/v2', password: 'pw-9f3k' };
    }
    const line = errorForLog(new ErrorEvent());
    expect(line).toMatch(/^a thrown ErrorEvent \(type error\); error: Error: getaddrinfo ENOTFOUND ep-x\.example\.invalid\n\s+at /);
    expect(line).not.toContain('pw-9f3k');
  });

  it('logs the error that caused it the same way, a few levels deep at most', () => {
    const failed = Object.assign(new Error('relation "nowhere" does not exist'), { code: '42P01', detail: 'pw-9f3k' });
    const line = errorForLog(new Error('0002_bad.sql ended the run', { cause: failed }));
    expect(line).toMatch(/^Error: 0002_bad\.sql ended the run\n/);
    expect(line).toMatch(/\ncaused by: Error \[42P01\]: relation "nowhere" does not exist\n\s+at /);
    expect(line).not.toContain('pw-9f3k');
    const loop = new Error('loop');
    loop.cause = loop;
    expect(errorForLog(loop).match(/caused by:/g)).toHaveLength(3);
  });
});
