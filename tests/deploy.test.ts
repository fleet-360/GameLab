// What a Vercel deployment uploads and serves. The ignore package is the matcher the Vercel CLI
// uses for .vercelignore.
import { readdir, readFile } from 'node:fs/promises';
import ignore from 'ignore';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(new URL(dir, root), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/'))
    .map((file) => file.slice(file.lastIndexOf(`/${dir}/`) + 1));
}

describe('vercel.json', () => {
  it('serves public/ with the Other preset until the frontend lands', async () => {
    const config = JSON.parse(await readFile(new URL('vercel.json', root), 'utf8')) as Record<string, unknown>;
    // With the vite devDependency Vercel would pick the Vite preset, whose build fails without
    // index.html; without public/ the Other preset would serve the repo root.
    expect(config.framework).toBeNull();
    expect(config.outputDirectory).toBe('public');
    // Well above the database budget (5 s to connect, 10 s per statement), so a slow request ends
    // in a database error and a JSON answer, not in Vercel's timeout.
    expect(config.functions).toEqual({ 'api/*.ts': { maxDuration: 30 } });
    expect(await filesUnder('public')).toEqual(['public/robots.txt']);
  });
});

describe('.vercelignore', () => {
  const matcher = async () => ignore().add(await readFile(new URL('.vercelignore', root), 'utf8'));

  it('uploads every file under api/, server/ and public/, and the root files a build needs', async () => {
    const ig = await matcher();
    const needed = [
      ...(await filesUnder('api')),
      ...(await filesUnder('server')),
      ...(await filesUnder('public')),
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'vercel.json',
    ];
    expect(needed).toContain('server/db/neon.ts');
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
