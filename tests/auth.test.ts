import { describe, expect, it } from 'vitest';
import {
  DEVICE_COOKIE,
  deviceCookie,
  loginAddress,
  loginSource,
  newDeviceId,
  passwordMatches,
  readCookies,
  readDeviceId,
  SESSION_COOKIE,
  sessionCookie,
} from '../server/auth.js';
import { randomAdminEnv } from './helpers/admin.js';

const env = randomAdminEnv();

describe('loginAddress (Q22)', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['203.0.113.7, 10.0.0.1', '203.0.113.7'],
    [' 203.0.113.7 ', '203.0.113.7'],
    ['203.0.113.7:8080', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2:FFFF::1', '2001:db8:1:2::/64'],
    ['[2001:db8::1]:443', '2001:db8:0:0::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::ffff:cb00:7107', '203.0.113.7'],
    ['64:ff9b::203.0.113.7', '64:ff9b:0:0::/64'],
    ['not an address', 'not an address'],
    ['', 'unknown'],
    [null, 'unknown'],
  ])('%s -> %s', (header, expected) => {
    expect(loginAddress(header)).toBe(expected);
  });
});

describe('cookies', () => {
  it('reads cookies by name, the first of a repeated name winning', () => {
    const cookies = readCookies(new Headers({ cookie: 'a=1; b=2; a=3; junk; =x; c = 4 ' }));
    expect([...cookies]).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c', '4'],
    ]);
    expect(readCookies(new Headers()).size).toBe(0);
  });

  it('sets the session cookie for /api/admin only, httpOnly, Secure and SameSite=Strict, for 12 hours', () => {
    const value = sessionCookie({ id: '00000000-0000-4000-8000-000000000000', expiresAt: new Date(0) }, env);
    expect(value).toMatch(new RegExp(`^${SESSION_COOKIE}=00000000-0000-4000-8000-000000000000\\.0\\.[\\w-]{43}; `));
    expect(value).toContain('; Path=/api/admin; Max-Age=43200; HttpOnly; Secure; SameSite=Strict');
  });

  it('signs the device cookie, sent to the login route only, and reads back only an intact one', () => {
    const id = newDeviceId();
    expect(id).toMatch(/^[\w-]{24}$/);
    const line = deviceCookie(id, env);
    expect(line).toContain('; Path=/api/admin/login; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict');
    const value = line.slice(`${DEVICE_COOKIE}=`.length, line.indexOf(';'));
    expect(readDeviceId(new Headers({ cookie: `${DEVICE_COOKIE}=${value}` }), env)).toBe(id);
    const tampered = `${newDeviceId()}${value.slice(24)}`;
    expect(readDeviceId(new Headers({ cookie: `${DEVICE_COOKIE}=${tampered}` }), env)).toBeNull();
    expect(readDeviceId(new Headers({ cookie: `${DEVICE_COOKIE}=${value}` }), randomAdminEnv())).toBeNull();
    expect(readDeviceId(new Headers({ cookie: `${DEVICE_COOKIE}=short` }), env)).toBeNull();
  });

  it('counts a login against its device when the device cookie is valid, else against its address', () => {
    const id = newDeviceId();
    const value = deviceCookie(id, env).split(';')[0] ?? '';
    const device = loginSource(new Headers({ cookie: value, 'x-forwarded-for': '203.0.113.7' }), env);
    expect(device).toMatchObject({ kind: 'device', limit: 5, deviceId: id });
    const address = loginSource(new Headers({ 'x-forwarded-for': '203.0.113.7' }), env);
    expect(address).toMatchObject({ kind: 'address', limit: 10, deviceId: null });
    expect(address.keyHash).toMatch(/^[0-9a-f]{64}$/);
    // Only an HMAC is kept: the same address gives the same key, under this secret only.
    expect(loginSource(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), env).keyHash).toBe(address.keyHash);
    expect(loginSource(new Headers({ 'x-forwarded-for': '203.0.113.7' }), randomAdminEnv()).keyHash).not.toBe(
      address.keyHash,
    );
  });
});

describe('passwordMatches', () => {
  it('accepts only ADMIN_PASSWORD itself', () => {
    expect(passwordMatches(env.ADMIN_PASSWORD, env)).toBe(true);
    expect(passwordMatches(`${env.ADMIN_PASSWORD} `, env)).toBe(false);
    expect(passwordMatches(env.ADMIN_PASSWORD.slice(1), env)).toBe(false);
    expect(passwordMatches('', env)).toBe(false);
  });
});
