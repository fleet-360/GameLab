// What a Vercel deployment uploads and serves. The ignore package is the matcher the Vercel CLI
// uses for .vercelignore.
import { readdir, readFile } from 'node:fs/promises';
import ignore from 'ignore';
import { describe, expect, it } from 'vitest';
import { routes } from '../server/routes.js';

const root = new URL('../', import.meta.url);

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(new URL(dir, root), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/'))
    .map((file) => file.slice(file.lastIndexOf(`/${dir}/`) + 1));
}

interface Rewrite {
  readonly source: string;
  readonly destination: string;
}

interface VercelConfig {
  readonly framework: unknown;
  readonly outputDirectory: unknown;
  readonly functions: unknown;
  readonly rewrites: readonly Rewrite[];
  readonly crons: ReadonlyArray<{ readonly path: string; readonly schedule: string }>;
}

const readConfig = async () => JSON.parse(await readFile(new URL('vercel.json', root), 'utf8')) as VercelConfig;

/** A rewrite source as Vercel reads it (path-to-regexp): :name* is any number of segments. */
function sourcePattern(source: string): RegExp {
  const body = source.replace(/\/:\w+\*/g, '(?:/.*)?').replace(/:\w+/g, '[^/]+');
  return new RegExp('^' + body + '$');
}

describe('vercel.json', () => {
  it('builds the frontend with the Vite preset into dist/', async () => {
    const config = await readConfig();
    expect(config.framework).toBe('vite');
    expect(config.outputDirectory).toBe('dist');
    // Well above the database budget (5 s to connect, 10 s per statement), so a slow request ends
    // in a database error and a JSON answer, not in Vercel's timeout.
    expect(config.functions).toEqual({ 'api/*.ts': { maxDuration: 30 } });
    // Vite copies public/ into dist/.
    expect((await filesUnder('public')).sort()).toEqual(['public/favicon.svg', 'public/robots.txt']);
  });

  it('sends every admin path to api/admin.ts, every participant path to api/participant.ts, and every other page to the frontend', async () => {
    const { rewrites } = await readConfig();
    expect(rewrites).toEqual([
      { source: '/api/admin/:path*', destination: '/api/admin' },
      { source: '/api/participant/:path*', destination: '/api/participant' },
      { source: '/((?!api/).*)', destination: '/index.html' },
    ]);
    const toAdmin = sourcePattern(rewrites[0]?.source ?? '');
    const toParticipant = sourcePattern(rewrites[1]?.source ?? '');
    const toPage = sourcePattern(rewrites[2]?.source ?? '');
    const pathsOf = (group: string) => routes.filter((r) => r.group === group).map((r) => r.path.replace(/:\w+/g, 'x'));
    const adminPaths = pathsOf('admin');
    const participantPaths = pathsOf('participant');
    expect(adminPaths.length).toBeGreaterThan(10);
    expect(participantPaths.length).toBeGreaterThanOrEqual(5);
    for (const path of adminPaths) {
      expect(toAdmin.test(path), path).toBe(true);
      expect(toParticipant.test(path), path).toBe(false);
      expect(toPage.test(path), path).toBe(false);
    }
    // Stage 4 adds state and action to the same function.
    for (const path of [...participantPaths, '/api/participant/state', '/api/participant/action']) {
      expect(toParticipant.test(path), path).toBe(true);
      expect(toAdmin.test(path), path).toBe(false);
      expect(toPage.test(path), path).toBe(false);
    }
    // Deep links load the app; an unknown API path stays an API 404, never the page.
    for (const page of ['/', '/games/new', '/experiments/abc/status', '/join/abc', '/admin-login']) {
      expect(toPage.test(page), page).toBe(true);
    }
    for (const path of ['/api/health', '/api/nothing', '/api/participants']) {
      expect(toPage.test(path), path).toBe(false);
      expect(toParticipant.test(path), path).toBe(false);
    }
  });
});

describe('vercel.json crons', () => {
  it('calls the sweep route once a day, which Hobby allows; correctness never depends on it', async () => {
    const { crons, rewrites } = await readConfig();
    expect(crons).toEqual([{ path: '/api/sweep', schedule: '0 3 * * *' }]);
    const sweep = routes.find((r) => r.path === '/api/sweep');
    expect([sweep?.method, sweep?.group, sweep?.env]).toEqual(['GET', 'sweep', ['CRON_SECRET']]);
    // Served by api/sweep.ts itself: no rewrite catches the path.
    for (const rewrite of rewrites) expect(sourcePattern(rewrite.source).test('/api/sweep'), rewrite.source).toBe(false);
    // Minute and hour are fixed numbers: one run a day (Hobby rejects more frequent crons).
    for (const { schedule } of crons) expect(schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});

describe('.vercelignore', () => {
  const matcher = async () => ignore().add(await readFile(new URL('.vercelignore', root), 'utf8'));

  it('uploads api/, server/, src/, public/ and the root files the functions and the build need', async () => {
    const ig = await matcher();
    const needed = [
      ...(await filesUnder('api')),
      ...(await filesUnder('server')),
      ...(await filesUnder('src')),
      ...(await filesUnder('public')),
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'vercel.json',
      'index.html',
      'vite.config.ts',
      'tailwind.config.js',
      'postcss.config.js',
    ];
    expect(needed).toContain('server/db/neon.ts');
    expect(needed).toContain('src/engine/index.ts');
    expect(needed).toContain('src/tsconfig.json');
    expect(needed.filter((file) => ig.ignores(file))).toEqual([]);
  });

  it('keeps secrets, participant data, client material and the reference out', async () => {
    const ig = await matcher();
    const kept = [
      '.env',
      '.env.local',
      '.env.production',
      'docs/private/spec.md',
      'docs/port-map.md',
      'reference/base44/package.json',
      'db/migrations/0001_games.sql',
      'scripts/migrate.ts',
      'tests/db.test.ts',
      'e2e/health.spec.ts',
      '.pglite/base/1',
      'participants.csv',
      'exp_participants (1).csv',
      'server/exports/events.csv',
      'data.sql',
      'backups/prod-2026-12-20.sql',
      'public/dump.sql',
      'backup.dump',
      'backup.sql.gz',
      'backup.sql.xz',
      'devapi.log',
      'test-results/run/trace.zip',
      'coverage/index.html',
      'dist/index.html',
    ].filter((file) => !ig.ignores(file));
    expect(kept).toEqual([]);
  });
});

describe('.gitignore', () => {
  const matcher = async () => ignore().add(await readFile(new URL('.gitignore', root), 'utf8'));

  it('keeps participant data, dumps and secrets out of the public repo, wherever they are saved', async () => {
    const ig = await matcher();
    const committable = [
      '.env',
      '.env.local',
      'docs/private/spec.md',
      'participants.csv',
      'exports/exp_participants (1).csv',
      'data.sql',
      'backups/prod-2026-12-20.sql',
      'backups/prod.dump',
      'backups/prod.sql.gz',
      'backups/prod.sql.xz',
      'db/migrations/dump.sql',
      'db/migrations/backup.sql.gz',
      '.pglite/base/1',
    ].filter((file) => !ig.ignores(file));
    expect(committable).toEqual([]);
  });

  it('still lets the migrations, .env.example and the rest of the source be committed', async () => {
    const ig = await matcher();
    const migrations = (await readdir(new URL('db/migrations/', root))).map((name) => `db/migrations/${name}`);
    expect(migrations.length).toBeGreaterThan(0);
    const needed = [...migrations, '.env.example', 'server/db/neon.ts', 'public/robots.txt', 'tests/deploy.test.ts'];
    expect(needed.filter((file) => ig.ignores(file))).toEqual([]);
  });
});
