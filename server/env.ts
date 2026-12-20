/**
 * Environment variables, read so that they fail closed (CLAUDE.md): a route lists the variables
 * it needs, and a missing, too short or invalid one stops it before it runs. The caller answers
 * 500 with code `misconfigured` and logs the variable's name, never its value.
 */

/** Every variable the app reads, with its minimum length in characters. */
export const ENV_MIN_LENGTH = {
  DATABASE_URL: 1,
  ADMIN_PASSWORD: 16,
  ADMIN_SESSION_SECRET: 32,
  PARTICIPANT_TOKEN_SECRET: 32,
  CRON_SECRET: 32,
} as const;

export type EnvName = keyof typeof ENV_MIN_LENGTH;

export type EnvSource = Readonly<Record<string, string | undefined>>;

export type EnvProblem = 'missing' | 'too_short' | 'invalid';

export class MisconfiguredError extends Error {
  override name = 'MisconfiguredError';

  constructor(
    readonly variable: EnvName,
    readonly problem: EnvProblem,
  ) {
    super(`${variable} is ${problem.replace('_', ' ')}`);
  }
}

/**
 * Query parameters the driver reads in place of the URL's own host, ignores in favour of the URL
 * (user, password, port, database), or reads files for. Refused, so the URL is read as written.
 */
const REFUSED_URL_PARAMS = new Set([
  'host',
  'hostaddr',
  'port',
  'user',
  'password',
  'database',
  'dbname',
  'sslcert',
  'sslkey',
  'sslrootcert',
]);

/**
 * A postgres:// URL the Neon driver reads as written. The driver parses the value as a URL, then
 * again with an http: scheme; it decodes the user name, password and database name, splits the
 * decoded "user:password" at its first ':', and decodes the database name once more. It first
 * re-encodes the whole value if a '%' is not followed by two hex digits. Checking the same way
 * here means a bad value stops the route as misconfigured instead of failing in the driver, or
 * reaching another host: the driver's URL error would carry the whole value, password included,
 * into the log.
 */
function isUsableDatabaseUrl(value: string): boolean {
  if (!/^postgres(ql)?:\/\/\S+$/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) return false;
  try {
    const url = new URL(value);
    const asHttp = new URL(`http:${value.slice(value.indexOf(':') + 1)}`);
    const user = decodeURIComponent(asHttp.username);
    decodeURIComponent(asHttp.password);
    const database = decodeURIComponent(asHttp.pathname);
    // An encoded ':' in the user name would move the rest of it into the password, and a '%' left
    // in the database name would be decoded again.
    if (user.includes(':') || database.includes('%')) return false;
    // A '/', '?', '#' or '\\' in the password ends the host part early, so the driver reads part of
    // the password as the host; an '@' is then left after the host. An '@' there must be %40.
    if (`${asHttp.pathname}${asHttp.search}${asHttp.hash}`.includes('@')) return false;
    if (value.includes('@') && asHttp.username === '' && asHttp.password === '') return false;
    for (const key of asHttp.searchParams.keys()) if (REFUSED_URL_PARAMS.has(key)) return false;
    return url.hostname !== '' && asHttp.hostname !== '';
  } catch {
    // The error holds the value: drop it.
    return false;
  }
}

/** Returns the named variables, or throws MisconfiguredError for the first one that fails. */
export function readEnv<const N extends EnvName>(source: EnvSource, names: readonly N[]): Record<N, string> {
  const values: Partial<Record<N, string>> = {};
  for (const name of names) {
    const value = source[name];
    if (value === undefined || value.trim() === '') throw new MisconfiguredError(name, 'missing');
    if (Array.from(value).length < ENV_MIN_LENGTH[name]) throw new MisconfiguredError(name, 'too_short');
    if (name === 'DATABASE_URL' && !isUsableDatabaseUrl(value)) {
      throw new MisconfiguredError(name, 'invalid');
    }
    values[name] = value;
  }
  return values as Record<N, string>;
}
