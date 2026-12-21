/**
 * Admin authentication (game rule 15; docs/port-map.md, "Auth"). One shared password, compared in
 * constant time. A sign-in creates an admin_sessions row and sets a signed httpOnly cookie that
 * every admin route checks, signature and row, on the server. Failed logins are limited per client
 * address, and per device for a browser that signed in before (Q22).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Queryable } from './db/index.js';

/** The variables every admin route needs, checked before it runs (they fail closed). */
export const ADMIN_ENV = ['ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'] as const;
export type AdminEnvName = (typeof ADMIN_ENV)[number];
export type AdminEnv = Readonly<Record<AdminEnvName, string>>;

export const SESSION_COOKIE = 'gl_admin_session';
export const DEVICE_COOKIE = 'gl_admin_device';

/** A session lasts 12 hours from sign-in (proposal in docs/port-map.md, "Auth"). */
export const SESSION_HOURS = 12;
/** The device cookie lasts a year, renewed at every sign-in. */
export const DEVICE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** Q22: failures count for 15 minutes; 10 from one address, or 5 from one signed-in-before browser. */
export const LOGIN_WINDOW_MINUTES = 15;
export const ADDRESS_FAILURE_LIMIT = 10;
export const DEVICE_FAILURE_LIMIT = 5;

/**
 * The first key of the two-key advisory lock a login takes on its address or device, so attempts
 * from one source are counted one at a time. The two-key space never overlaps the one-key space
 * (PostgreSQL docs, "Advisory Locks"), and a login transaction takes no other lock.
 */
export const LOGIN_LOCK_SPACE = 0x4c4f4749; // "LOGI"

export interface AdminSession {
  readonly id: string;
  readonly expiresAt: Date;
}

/** Where a login is counted: its device cookie when it carries a valid one, else its address. */
export interface LoginSource {
  readonly kind: 'address' | 'device';
  /** HMAC-SHA256 of the address or device id, in hex: the only form stored. */
  readonly keyHash: string;
  readonly limit: number;
  /** The device id from a valid device cookie, kept at sign-in. */
  readonly deviceId: string | null;
}

/** HMAC-SHA256; also signs the participant tokens (server/participant-auth.ts). */
export function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/**
 * One key per purpose, derived from the secrets, so no value signs two kinds of data. The session
 * key also depends on the password: changing either variable ends every admin session.
 */
const keys = {
  session: (env: AdminEnv) => hmac(env.ADMIN_SESSION_SECRET, `gamelab admin session\0${env.ADMIN_PASSWORD}`),
  device: (env: AdminEnv) => hmac(env.ADMIN_SESSION_SECRET, 'gamelab admin device'),
  login: (env: AdminEnv) => hmac(env.ADMIN_SESSION_SECRET, 'gamelab admin login source'),
  password: (env: AdminEnv) => hmac(env.ADMIN_SESSION_SECRET, 'gamelab admin password check'),
};

export function sign(key: Buffer, data: string): string {
  return hmac(key, data).toString('base64url');
}

/**
 * Compares a submitted signature with the expected one in constant time, as text: only the exact
 * encoding the server issued matches. Decoding first would also accept other spellings of the last
 * base64url character, whose low bits are padding.
 */
export function sameSignature(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Whether the submitted password is ADMIN_PASSWORD. Both are hashed with HMAC first and the
 * digests compared with timingSafeEqual, so neither the content nor the length leaks.
 */
export function passwordMatches(submitted: string, env: AdminEnv): boolean {
  const key = keys.password(env);
  return timingSafeEqual(hmac(key, submitted), hmac(key, env.ADMIN_PASSWORD));
}

/** The cookies of a request, by name; the first one wins when a name repeats. */
export function readCookies(headers: Headers): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    const name = at < 0 ? '' : part.slice(0, at).trim();
    if (name !== '' && !cookies.has(name)) cookies.set(name, part.slice(at + 1).trim());
  }
  return cookies;
}

function cookie(name: string, value: string, path: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

/** The session cookie: the session id and its expiry, signed. Sent only to /api/admin. */
export function sessionCookie(session: AdminSession, env: AdminEnv): string {
  const payload = `${session.id}.${session.expiresAt.getTime()}`;
  return cookie(SESSION_COOKIE, `${payload}.${sign(keys.session(env), payload)}`, '/api/admin', SESSION_HOURS * 3600);
}

export function clearedSessionCookie(): string {
  return cookie(SESSION_COOKIE, '', '/api/admin', 0);
}

const SESSION_VALUE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{1,15})\.([\w-]{43})$/;

/**
 * The admin session of a request: a cookie with a valid signature whose row exists, has not
 * expired by the database's clock and was not revoked. Null otherwise; the route answers 401.
 */
export async function readAdminSession(headers: Headers, db: Queryable, env: AdminEnv): Promise<AdminSession | null> {
  const match = SESSION_VALUE.exec(readCookies(headers).get(SESSION_COOKIE) ?? '');
  if (!match) return null;
  const [, id = '', expires = '', signature = ''] = match;
  if (!sameSignature(signature, sign(keys.session(env), `${id}.${expires}`))) return null;
  const { rows } = await db.query<{ id: string; expires_at: Date }>(
    `SELECT id, expires_at FROM admin_sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [id],
  );
  const row = rows[0];
  return row ? { id: row.id, expiresAt: row.expires_at } : null;
}

/** A new device id, or the one the browser already has, signed into the device cookie. */
export function deviceCookie(deviceId: string, env: AdminEnv): string {
  return cookie(DEVICE_COOKIE, `${deviceId}.${sign(keys.device(env), deviceId)}`, '/api/admin/login', DEVICE_MAX_AGE_SECONDS);
}

export function newDeviceId(): string {
  return randomBytes(18).toString('base64url');
}

const DEVICE_VALUE = /^([\w-]{24})\.([\w-]{43})$/;

/** The device id of a valid device cookie, or null. */
export function readDeviceId(headers: Headers, env: AdminEnv): string | null {
  const match = DEVICE_VALUE.exec(readCookies(headers).get(DEVICE_COOKIE) ?? '');
  if (!match) return null;
  const [, id = '', signature = ''] = match;
  return sameSignature(signature, sign(keys.device(env), id)) ? id : null;
}

/** The eight 16-bit groups of a valid IPv6 address (net.isIP checked it). */
function ipv6Groups(address: string): number[] {
  const groups = (part: string): number[] =>
    part === ''
      ? []
      : part.split(':').flatMap((group) => {
          if (!group.includes('.')) return [Number.parseInt(group, 16)];
          const [a = 0, b = 0, c = 0, d = 0] = group.split('.').map(Number);
          return [a * 256 + b, c * 256 + d];
        });
  const [head = '', tail] = address.split('::');
  const first = groups(head);
  if (tail === undefined) return first;
  const last = groups(tail);
  return [...first, ...Array<number>(8 - first.length - last.length).fill(0), ...last];
}

/**
 * The address a login is counted against (Q22): an IPv4 address as is, an IPv6 address cut to its
 * /64 (an IPv4-mapped one becomes its IPv4 address), and anything else as written, so a missing
 * header shares one count.
 */
export function loginAddress(forwardedFor: string | null): string {
  let value = (forwardedFor ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracket?.[1] !== undefined) value = bracket[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(value)) value = value.slice(0, value.lastIndexOf(':'));
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  if (isIP(value) === 4) return value;
  if (isIP(value) === 6) {
    const groups = ipv6Groups(value);
    if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
      const [high = 0, low = 0] = groups.slice(6);
      return [high >> 8, high & 255, low >> 8, low & 255].join('.');
    }
    return `${groups
      .slice(0, 4)
      .map((group) => group.toString(16))
      .join(':')}::/64`;
  }
  return value === '' ? 'unknown' : value;
}

/** Where a login from these headers is counted (Q22). */
export function loginSource(headers: Headers, env: AdminEnv): LoginSource {
  const deviceId = readDeviceId(headers, env);
  if (deviceId !== null) {
    return {
      kind: 'device',
      keyHash: hmac(keys.login(env), `device\0${deviceId}`).toString('hex'),
      limit: DEVICE_FAILURE_LIMIT,
      deviceId,
    };
  }
  return {
    kind: 'address',
    keyHash: hmac(keys.login(env), `address\0${loginAddress(headers.get('x-forwarded-for'))}`).toString('hex'),
    limit: ADDRESS_FAILURE_LIMIT,
    deviceId: null,
  };
}

/** The second key of the login's advisory lock: the first 32 bits of its key hash. */
export function loginLockKey(source: LoginSource): number {
  return Buffer.from(source.keyHash, 'hex').readInt32BE(0);
}
