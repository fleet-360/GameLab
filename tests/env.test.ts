import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ENV_MIN_LENGTH, MisconfiguredError, readEnv, type EnvName } from '../server/env.js';

const long = (n: number): string => 'x'.repeat(n);

function problem(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof MisconfiguredError) return `${error.variable}:${error.problem}`;
    throw error;
  }
  return undefined;
}

describe('readEnv', () => {
  it('returns only the variables asked for', () => {
    const env = { ADMIN_PASSWORD: long(16), CRON_SECRET: long(32), OTHER: 'x' };
    expect(readEnv(env, ['ADMIN_PASSWORD'])).toEqual({ ADMIN_PASSWORD: long(16) });
  });

  it.each([
    ['missing', {}, 'ADMIN_PASSWORD:missing'],
    ['empty', { ADMIN_PASSWORD: '' }, 'ADMIN_PASSWORD:missing'],
    ['blank', { ADMIN_PASSWORD: ' '.repeat(20) }, 'ADMIN_PASSWORD:missing'],
    ['15 characters', { ADMIN_PASSWORD: long(15) }, 'ADMIN_PASSWORD:too_short'],
  ])('fails closed on an ADMIN_PASSWORD that is %s', (_label, env, expected) => {
    expect(problem(() => readEnv(env, ['ADMIN_PASSWORD']))).toBe(expected);
  });

  it.each(['ADMIN_SESSION_SECRET', 'PARTICIPANT_TOKEN_SECRET', 'CRON_SECRET'] as const)(
    'needs %s to have at least 32 characters',
    (name) => {
      expect(problem(() => readEnv({ [name]: long(31) }, [name]))).toBe(`${name}:too_short`);
      expect(readEnv({ [name]: long(32) }, [name])).toEqual({ [name]: long(32) });
    },
  );

  it('counts characters, not bytes', () => {
    expect(readEnv({ ADMIN_PASSWORD: 'ס'.repeat(16) }, ['ADMIN_PASSWORD'])).toBeTruthy();
  });

  it('needs DATABASE_URL to be a postgres URL', () => {
    expect(problem(() => readEnv({ DATABASE_URL: 'https://example.com' }, ['DATABASE_URL']))).toBe(
      'DATABASE_URL:invalid',
    );
    expect(problem(() => readEnv({ DATABASE_URL: 'postgresql://u:p@h/db extra' }, ['DATABASE_URL']))).toBe(
      'DATABASE_URL:invalid',
    );
    expect(readEnv({ DATABASE_URL: 'postgres://u:p@h/db' }, ['DATABASE_URL'])).toBeTruthy();
  });

  it.each([
    ['a "/" in the password', 'postgresql://owner:pw/zz@ep-x-pooler.example.invalid/neondb'],
    ['a mistyped port', 'postgresql://owner:pw@ep-x-pooler.example.invalid:5432x/neondb'],
    ['a port out of range', 'postgresql://owner:pw@ep-x-pooler.example.invalid:99999/neondb'],
    ['no host', 'postgresql://owner:pw@/neondb'],
    ['a password that starts with "/"', 'postgresql://owner:/s3cretPW@ep-x-pooler.example.invalid/neondb'],
    ['a port-like password before a "/"', 'postgresql://owner:4711/s3cretPW@ep-x-pooler.example.invalid/neondb'],
    ['a password that starts with "?"', 'postgresql://owner:?s3cretPW@ep-x-pooler.example.invalid/neondb'],
    ['a password that starts with "#"', 'postgresql://owner:#s3cretPW@ep-x-pooler.example.invalid/neondb'],
    ['a backslash in the password', 'postgresql://owner:pw\\x@ep-x-pooler.example.invalid/neondb'],
    ['a "%" escape that is not UTF-8, in the password', 'postgresql://owner:s3cret%FFPW@ep-x.example.invalid/neondb'],
    ['a "%" escape that is not UTF-8, in the database name', 'postgresql://owner:pw@ep-x.example.invalid/neon%FFdb'],
    ['a "%" without two hex digits', 'postgresql://owner:s3cret%zzPW@ep-x.example.invalid/neondb'],
    ['a "%" at the end', 'postgresql://owner:pw@ep-x.example.invalid/neondb%'],
    ['an "@" and then a "/" in the password', 'postgresql://owner:p@ss/word@ep-x.example.invalid/neondb'],
    ['an "@" and then a "?" in the password', 'postgresql://owner:p@ss?word@ep-x.example.invalid/neondb'],
    ['an "@" and then a "#" in the password', 'postgresql://owner:p@ss#word@ep-x.example.invalid/neondb'],
    ['an "@" and then a backslash in the password', 'postgresql://owner:p@ss\\word@ep-x.example.invalid/neondb'],
    ['an "@" in the user name, then a port-like password and a "/"', 'postgresql://us@er:4711/x@ep-x.example.invalid/neondb'],
    ['an "@" in the database name', 'postgresql://owner:pw@ep-x.example.invalid/neon@db'],
    ['an encoded "%" in the database name, which the driver decodes twice', 'postgresql://owner:pw@ep-x.example.invalid/neon%25'],
    ['an encoded escape in the database name', 'postgresql://owner:pw@ep-x.example.invalid/neon%2541db'],
    ['an encoded ":" in the user name', 'postgresql://ow%3Aner:s3cretPW@ep-x.example.invalid/neondb'],
    ['a host parameter, which the driver connects to instead', 'postgresql://owner:pw@ep-preview.example.invalid/neondb?host=ep-prod.example.invalid'],
    ['an encoded host parameter', 'postgresql://owner:pw@ep-preview.example.invalid/neondb?ho%73t=ep-prod.example.invalid'],
    ['user and password parameters, which the driver ignores', 'postgresql://ep-x.example.invalid/neondb?user=neondb_owner&password=npg_secret'],
    ['a database parameter', 'postgresql://owner:pw@ep-x.example.invalid/neondb?sslmode=require&database=other'],
    ['a certificate file parameter', 'postgresql://owner:pw@ep-x.example.invalid/neondb?sslrootcert=/etc/ssl/ca.pem'],
  ])('refuses a DATABASE_URL with %s, which the driver would misread', (_label, value) => {
    expect(problem(() => readEnv({ DATABASE_URL: value }, ['DATABASE_URL']))).toBe('DATABASE_URL:invalid');
  });

  it.each([
    ['a percent-encoded "@" and "/" in the password', 'postgresql://owner:p%40ss%2Fword@ep-x.example.invalid/neondb'],
    ['an "@" left unencoded in the password', 'postgresql://owner:p@ss@ep-x.example.invalid/neondb'],
    ['a local server with no password', 'postgres://postgres@localhost:5432/gamelab'],
    ['a ":" in the password', 'postgresql://owner:pa:ss@ep-x.example.invalid/neondb'],
    ['an encoded space in the database name', 'postgresql://owner:pw@ep-x.example.invalid/my%20db'],
    ['the parameters Neon adds', 'postgresql://owner:pw@ep-x-pooler.example.invalid/neondb?sslmode=require&channel_binding=require'],
  ])('accepts a DATABASE_URL with %s', (_label, value) => {
    expect(readEnv({ DATABASE_URL: value }, ['DATABASE_URL'])).toEqual({ DATABASE_URL: value });
  });

  it('accepts the URL shape Neon gives', () => {
    const url = 'postgresql://neondb_owner:npg_AbC123xyz@ep-cool-name-a1b2c3d4-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require';
    expect(readEnv({ DATABASE_URL: url }, ['DATABASE_URL'])).toEqual({ DATABASE_URL: url });
  });

  it('never puts the value in the error message', () => {
    const secret = 'short-secret-value';
    try {
      readEnv({ CRON_SECRET: secret }, ['CRON_SECRET']);
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      return;
    }
    throw new Error('expected readEnv to throw');
  });
});

describe('.env.example', () => {
  it('lists every variable the app reads, with no values', async () => {
    const parsed = parseEnv(await readFile(new URL('../.env.example', import.meta.url), 'utf8'));
    expect(Object.keys(parsed).sort()).toEqual((Object.keys(ENV_MIN_LENGTH) as EnvName[]).sort());
    expect(Object.values(parsed).every((value) => value === '')).toBe(true);
  });
});
