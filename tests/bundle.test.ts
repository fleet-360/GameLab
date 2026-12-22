// The client bundle (security pass): a production build of the frontend, made here with marker
// values in every secret's environment variable, holds none of them, no database address, none of
// the seeded games' correct answers, and no server code. Correct answers reach only the admin
// routes; the participant routes' replies are checked in tests/participant.test.ts and
// tests/play.test.ts.
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { EXAMPLE_GAMES } from '../server/seed.js';

const SECRETS = ['DATABASE_URL', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET', 'PARTICIPANT_TOKEN_SECRET', 'CRON_SECRET'] as const;
const markers = Object.fromEntries(SECRETS.map((name) => [name, `marker${randomBytes(12).toString('hex')}`])) as Record<(typeof SECRETS)[number], string>;

let outDir = '';
const files: Array<{ name: string; text: string }> = [];
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'gamelab-bundle-'));
  for (const name of SECRETS) {
    saved[name] = process.env[name];
    // DATABASE_URL gets a postgres:// address that carries the marker, as Neon's would.
    process.env[name] = name === 'DATABASE_URL' ? `postgres://user:${markers[name]}@example.invalid/db` : markers[name];
    process.env[`VITE_${name}`] = undefined;
  }
  await build({ logLevel: 'silent', build: { outDir, emptyOutDir: true, sourcemap: true } });
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(js|css|html|map|json|txt|svg)$/.test(entry.name)) files.push({ name: path.slice(outDir.length + 1), text: await readFile(path, 'utf8') });
    }
  };
  await walk(outDir);
}, 120_000);

afterAll(async () => {
  for (const name of SECRETS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

describe('the client bundle', () => {
  it('was built, with JavaScript and an index.html', () => {
    expect(files.some((f) => f.name === 'index.html')).toBe(true);
    expect(files.some((f) => f.name.endsWith('.js'))).toBe(true);
  });

  it('holds no secret value and no database address', () => {
    for (const file of files) {
      for (const [name, marker] of Object.entries(markers)) expect(file.text, `${file.name} carries ${name}`).not.toContain(marker);
      expect(file.text, file.name).not.toMatch(/postgres(ql)?:\/\//);
    }
  });

  it("holds none of the seeded games' questions with their correct answers", () => {
    const all = files.map((f) => f.text).join('\n');
    for (const game of EXAMPLE_GAMES) {
      for (const question of game.questions) expect(all, question.question).not.toContain(question.question);
    }
  });

  it('holds no server code: the source maps list only the frontend and its packages', () => {
    const maps = files.filter((f) => f.name.endsWith('.map'));
    expect(maps.length).toBeGreaterThan(0);
    for (const map of maps) {
      const { sources } = JSON.parse(map.text) as { sources: string[] };
      for (const source of sources) expect(source, map.name).not.toMatch(/(^|\/)(server|api|db|scripts)\//);
    }
  });
});
