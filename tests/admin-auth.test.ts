import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../server/auth.js';
import { routes } from '../server/routes.js';
import { AdminClient, randomAdminEnv } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';

let t: TestDb;
const env = randomAdminEnv();

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.db.query('DELETE FROM admin_login_failures');
});

let next = 1;
/** A client on an address no other test uses, so the Q22 counts never mix. */
function client(address = `198.51.100.${next++}`): AdminClient {
  return new AdminClient(t, env, address);
}

describe('login, session and logout (rule 15)', () => {
  it('a wrong password gets 401 wrong_password and no cookie', async () => {
    const admin = client();
    const reply = await admin.login('not the password');
    expect(reply.status).toBe(401);
    expect(reply.body).toEqual({ error: 'סיסמה שגויה', code: 'wrong_password' });
    expect(reply.headers.getSetCookie()).toEqual([]);
  });

  it('the password signs in: a signed session cookie and a device cookie, both httpOnly', async () => {
    const admin = client();
    const reply = await admin.login();
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ok: true, expiresAt: expect.any(String) as string });
    const [session = '', device = ''] = reply.headers.getSetCookie();
    expect(session).toMatch(/^gl_admin_session=[0-9a-f-]{36}\.\d+\.[\w-]{43}; Path=\/api\/admin; Max-Age=43200; HttpOnly; Secure; SameSite=Strict$/);
    expect(device).toMatch(/^gl_admin_device=[\w-]{24}\.[\w-]{43}; Path=\/api\/admin\/login; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict$/);
    const expires = new Date(reply.body.expiresAt).getTime();
    expect(expires - Date.now()).toBeGreaterThan(11.9 * 3_600_000);

    expect((await admin.get('/api/admin/session')).status).toBe(200);
  });

  it('logout ends the session on the server: a copy of the cookie stops working too', async () => {
    const admin = client();
    await admin.login();
    const copy = admin.cookies.get(SESSION_COOKIE) ?? '';
    const reply = await admin.post('/api/admin/logout');
    expect(reply.status).toBe(200);
    expect(reply.headers.getSetCookie()).toEqual([
      'gl_admin_session=; Path=/api/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict',
    ]);
    expect(admin.cookies.has(SESSION_COOKIE)).toBe(false);
    const thief = client();
    thief.cookies.set(SESSION_COOKIE, copy);
    expect((await thief.get('/api/admin/session')).status).toBe(401);
  });

  it('refuses a cookie with a changed id, expiry or signature', async () => {
    const admin = client();
    await admin.login();
    const value = admin.cookies.get(SESSION_COOKIE) ?? '';
    const [id = '', expires = '', signature = ''] = value.split('.');
    const forged = [
      `${id.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))}.${expires}.${signature}`,
      `${id}.${Number(expires) + 1000}.${signature}`,
      `${id}.${expires}.${signature.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`,
      `${id}.${expires}`,
      'garbage',
    ];
    for (const cookie of forged) {
      const other = client();
      other.cookies.set(SESSION_COOKIE, cookie);
      expect((await other.get('/api/admin/session')).status).toBe(401);
    }
  });

  it('refuses an expired session, and every session once ADMIN_PASSWORD or ADMIN_SESSION_SECRET changes', async () => {
    const admin = client();
    await admin.login();
    const id = (admin.cookies.get(SESSION_COOKIE) ?? '').split('.')[0] ?? '';
    const changedPassword = new AdminClient(t, { ...env, ADMIN_PASSWORD: `${env.ADMIN_PASSWORD}x` }, admin.address);
    const changedSecret = new AdminClient(t, { ...env, ADMIN_SESSION_SECRET: `${env.ADMIN_SESSION_SECRET}x` }, admin.address);
    for (const other of [changedPassword, changedSecret]) {
      for (const [name, value] of admin.cookies) other.cookies.set(name, value);
      expect((await other.get('/api/admin/session')).status).toBe(401);
    }
    await t.db.query(`UPDATE admin_sessions SET expires_at = created_at + interval '1 millisecond' WHERE id = $1`, [id]);
    expect((await admin.get('/api/admin/session')).status).toBe(401);
  });

  it('a new sign-in deletes expired sessions', async () => {
    await t.db.query(
      `INSERT INTO admin_sessions (created_at, expires_at) VALUES (now() - interval '2 days', now() - interval '1 day')`,
    );
    await client().login();
    const { rows } = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM admin_sessions WHERE expires_at <= now()`);
    expect(rows[0]?.n).toBe(0);
  });

  it('refuses a login body that is not { password }', async () => {
    const admin = client();
    for (const body of [undefined, {}, { password: 1 }, { password: 'x', extra: true }, { password: 'x'.repeat(1025) }]) {
      expect((await admin.post('/api/admin/login', body)).status).toBe(400);
    }
    const { rows } = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM admin_login_failures');
    expect(rows[0]?.n).toBe(0);
  });

  it('answers 500 misconfigured, before anything else, when a secret is missing or too short', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const broken of [{ ...env, ADMIN_PASSWORD: 'short' }, { ...env, ADMIN_SESSION_SECRET: '' }, {}]) {
        const admin = new AdminClient(t, broken as typeof env);
        expect((await admin.login()).body.code).toBe('misconfigured');
        expect((await admin.get('/api/admin/games')).body.code).toBe('misconfigured');
      }
    } finally {
      log.mockRestore();
    }
  });
});

describe('every admin route checks the session on the server', () => {
  const adminRoutes = routes.filter((route) => route.group === 'admin' && route.path !== '/api/admin/login');
  const concrete = (path: string) => path.replace(/:\w+/g, (name) => (name === ':file' ? 'events.csv' : '00000000-0000-4000-8000-000000000000'));

  it('covers every admin route but the login', () => {
    expect(adminRoutes.every((route) => route.auth === 'admin')).toBe(true);
    expect(adminRoutes).toHaveLength(19);
  });

  it.each(adminRoutes.map((route) => [route.method, route.path]))('%s %s answers 401 without a session', async (method, path) => {
    const reply = await client().request(method, concrete(path), {});
    expect(reply.status).toBe(401);
    expect(reply.body).toEqual({ error: expect.any(String) as string, code: 'unauthorized' });
  });

  it.each(adminRoutes.map((route) => [route.method, route.path]))(
    '%s %s answers 401 with a forged cookie, and with an expired session',
    async (method, path) => {
      const admin = client();
      await admin.login();
      const value = admin.cookies.get(SESSION_COOKIE) ?? '';
      const [id = '', expires = '', signature = ''] = value.split('.');
      const forged = client();
      forged.cookies.set(SESSION_COOKIE, `${id}.${expires}.${signature.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`);
      expect((await forged.request(method, concrete(path), {})).status).toBe(401);
      await t.db.query(`UPDATE admin_sessions SET expires_at = created_at + interval '1 millisecond' WHERE id = $1`, [id]);
      const reply = await admin.request(method, concrete(path), {});
      expect(reply.status).toBe(401);
      expect(reply.body).toMatchObject({ code: 'unauthorized' });
    },
  );

  it('checks the session before the body: no session and a bad body is still 401', async () => {
    const reply = await client().request('POST', '/api/admin/games', undefined, { 'content-type': 'text/plain' });
    expect(reply.status).toBe(401);
  });
});

describe('failed login limits (Q22)', () => {
  async function fail(admin: AdminClient, times: number): Promise<number[]> {
    const statuses: number[] = [];
    for (let i = 0; i < times; i++) statuses.push((await admin.login('wrong')).status);
    return statuses;
  }

  it('10 failures from one address: from then on 429, even with the right password', async () => {
    const guesser = client('203.0.113.50');
    expect(await fail(guesser, 10)).toEqual(Array<number>(10).fill(401));
    expect((await guesser.login('wrong')).status).toBe(429);
    const reply = await client('203.0.113.50').login();
    expect(reply.status).toBe(429);
    expect(reply.body.code).toBe('too_many_logins');
    expect(reply.headers.getSetCookie()).toEqual([]);
    // Another address is not affected.
    expect((await client('203.0.113.51').login()).status).toBe(200);
  });

  it('a signed-in session keeps working while its address is blocked', async () => {
    const researcher = client('203.0.113.60');
    expect((await researcher.login()).status).toBe(200);
    await fail(client('203.0.113.60'), 12);
    expect((await client('203.0.113.60').login()).status).toBe(429);
    expect((await researcher.get('/api/admin/session')).status).toBe(200);
    expect((await researcher.get('/api/admin/games')).status).toBe(200);
  });

  it('a browser that signed in before has its own limit of 5, apart from its address', async () => {
    const researcher = client('203.0.113.70');
    await researcher.login();
    await researcher.post('/api/admin/logout');
    await fail(client('203.0.113.70'), 10);
    // The address is blocked, but the device cookie counts this browser on its own.
    expect((await researcher.login()).status).toBe(200);
    await researcher.post('/api/admin/logout');
    expect(await fail(researcher, 5)).toEqual(Array<number>(5).fill(401));
    expect((await researcher.login()).status).toBe(429);
  });

  it('counts an IPv6 client by its /64', async () => {
    await fail(client('2001:db8:aa:1::1'), 10);
    expect((await client('2001:db8:aa:1:ffff::2').login()).status).toBe(429);
    expect((await client('2001:db8:aa:2::1').login()).status).toBe(200);
  });

  it('stores only an HMAC of the address, and forgets failures after 15 minutes', async () => {
    await fail(client('203.0.113.80'), 10);
    const { rows } = await t.db.query<{ kind: string; key_hash: string }>('SELECT kind, key_hash FROM admin_login_failures');
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.kind === 'address' && /^[0-9a-f]{64}$/.test(row.key_hash))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('203.0.113.80');
    expect((await client('203.0.113.80').login()).status).toBe(429);
    await t.db.query(`UPDATE admin_login_failures SET failed_at = failed_at - interval '15 minutes'`);
    expect((await client('203.0.113.80').login()).status).toBe(200);
    const left = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM admin_login_failures');
    expect(left.rows[0]?.n).toBe(0);
  });

  it('parallel guesses from one address cannot pass the limit together', async () => {
    const guesses = await Promise.all(Array.from({ length: 14 }, () => client('203.0.113.90').login('wrong')));
    expect(guesses.filter((reply) => reply.status === 401)).toHaveLength(10);
    expect(guesses.filter((reply) => reply.status === 429)).toHaveLength(4);
  });
});
