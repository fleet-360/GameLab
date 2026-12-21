/**
 * Admin login, logout and session (game rule 15, Q22; docs/port-map.md, "Auth").
 */
import { z } from 'zod';
import {
  clearedSessionCookie,
  deviceCookie,
  LOGIN_LOCK_SPACE,
  LOGIN_WINDOW_MINUTES,
  loginLockKey,
  loginSource,
  newDeviceId,
  passwordMatches,
  SESSION_HOURS,
  sessionCookie,
  type AdminEnvName,
} from '../auth.js';
import { readNow } from '../db/index.js';
import { failure, iso } from './admin-common.js';
import type { AdminHandler, Handler } from './types.js';

/** A password longer than this is not a password; the body stays far below the 256 KB limit. */
const MAX_PASSWORD_LENGTH = 1024;

const LoginBody = z.strictObject({ password: z.string().max(MAX_PASSWORD_LENGTH) });

/**
 * POST /api/admin/login. Failures are counted per address, or per device for a browser that signed
 * in before, and from the limit on every login from that source gets 429 until its failures are
 * older than 15 minutes; a wrong password while blocked counts too (Q22). The password is compared
 * even when blocked, so the answer takes the same time.
 */
export const adminLogin: Handler<AdminEnvName> = async (input, { db, env }) => {
  const parsed = LoginBody.safeParse(input.body);
  if (!parsed.success) return failure(400, 'bad_request');
  const matches = passwordMatches(parsed.data.password, env);
  const source = loginSource(input.headers, env);

  return db.transaction(async (tx) => {
    // One login per source at a time, so parallel guesses cannot all pass the count.
    await tx.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [LOGIN_LOCK_SPACE, loginLockKey(source)]);
    const now = await readNow(tx);
    const since = new Date(now.getTime() - LOGIN_WINDOW_MINUTES * 60_000);
    // Forget failures older than the window. SKIP LOCKED: two logins never wait on each other here.
    await tx.query(
      `DELETE FROM admin_login_failures WHERE id IN (
         SELECT id FROM admin_login_failures WHERE failed_at <= $1 FOR UPDATE SKIP LOCKED)`,
      [since],
    );
    const { rows } = await tx.query<{ failures: number }>(
      `SELECT count(*)::int AS failures FROM admin_login_failures
        WHERE kind = $1 AND key_hash = $2 AND failed_at > $3`,
      [source.kind, source.keyHash, since],
    );
    const blocked = (rows[0]?.failures ?? 0) >= source.limit;

    if (!matches) {
      await tx.query(`INSERT INTO admin_login_failures (kind, key_hash, failed_at) VALUES ($1, $2, $3)`, [
        source.kind,
        source.keyHash,
        now,
      ]);
      return blocked ? failure(429, 'too_many_logins') : failure(401, 'wrong_password');
    }
    if (blocked) return failure(429, 'too_many_logins');

    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3_600_000);
    const session = await tx.query<{ id: string }>(
      `INSERT INTO admin_sessions (created_at, expires_at) VALUES ($1, $2) RETURNING id`,
      [now, expiresAt],
    );
    const id = session.rows[0]?.id;
    if (id === undefined) throw new Error('INSERT ... RETURNING gave no row');
    await tx.query(`DELETE FROM admin_sessions WHERE expires_at <= $1`, [now]);
    return {
      status: 200,
      body: { ok: true, expiresAt: iso(expiresAt) },
      headers: [
        ['set-cookie', sessionCookie({ id, expiresAt }, env)],
        ['set-cookie', deviceCookie(source.deviceId ?? newDeviceId(), env)],
      ],
    };
  });
};

/** POST /api/admin/logout: ends the session on the server, so a copy of the cookie stops working too. */
export const adminLogout: AdminHandler = async (_input, { db, session }) => {
  await db.transaction(async (tx) => {
    const now = await readNow(tx);
    await tx.query(`UPDATE admin_sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [session.id, now]);
  });
  return { status: 200, body: { ok: true }, headers: [['set-cookie', clearedSessionCookie()]] };
};

/** GET /api/admin/session: 200 while the session is valid; the pipeline answers 401 otherwise. */
export const adminSession: AdminHandler = (_input, { session }) =>
  Promise.resolve({ status: 200, body: { ok: true, expiresAt: iso(session.expiresAt) } });
