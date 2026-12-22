// A local target for trying pnpm load-test: a fresh database on $TEST_POSTGRES_URL, the API on
// 127.0.0.1 (the simulation server), and one open experiment of the seeded Prisoner's Dilemma.
// Prints the base address and the experiment id, and serves until stopped. Never for a deployed site.
//
//   tsx tests/load/local-target.ts [--mode reactive|single] [--learning 2] [--decision 30]
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { Pool as NeonPool } from '@neondatabase/serverless';
import pg from 'pg';
import { getTypeParser, neonDb } from '../../server/db/neon.js';
import { loadMigrations, migrate } from '../../server/migrate.js';
import { EXAMPLE_GAMES } from '../../server/seed.js';
import type { ExperimentMode } from '../../src/lib/api-types.js';
import { Researcher } from '../simulation/client.js';
import { startSimulationServer } from '../simulation/server.js';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'reactive' },
    learning: { type: 'string', default: '2' },
    decision: { type: 'string', default: '30' },
  },
});
const serverUrl = process.env.TEST_POSTGRES_URL;
if (!serverUrl) throw new Error('set TEST_POSTGRES_URL');
const secret = (bytes: number): string => randomBytes(bytes).toString('base64url');

const name = `gamelab_load_${randomBytes(6).toString('hex')}`;
const admin = new pg.Client({ connectionString: serverUrl });
await admin.connect();
await admin.query(`CREATE DATABASE ${name}`);
await admin.end();
const target = new URL(serverUrl);
target.pathname = `/${name}`;
const pool = new pg.Pool({ connectionString: target.href, max: 1, types: { getTypeParser } });
const db = neonDb(pool as unknown as NeonPool);
await migrate(db, await loadMigrations());
await db.end();

const env = {
  DATABASE_URL: target.href,
  ADMIN_PASSWORD: secret(18),
  ADMIN_SESSION_SECRET: secret(36),
  PARTICIPANT_TOKEN_SECRET: secret(36),
  CRON_SECRET: secret(36),
};
const server = await startSimulationServer(target.href, env, 10);
const researcher = new Researcher(server.url);
await researcher.signIn(env.ADMIN_PASSWORD);
const game = EXAMPLE_GAMES[0];
if (!game) throw new Error('no example game');
const gameId = await researcher.approvedGame({ ...game, questions: game.questions.map((q) => ({ ...q })) });
const now = Date.now();
const experiment = await researcher.createExperiment({
  title: 'ניסוי עומס מקומי',
  game_id: gameId,
  learning_interactions: Number(values.learning),
  decision_seconds: Number(values.decision),
  mode: values.mode as ExperimentMode,
  conversion: '0.1',
  identifier_label: 'קוד משתתף',
  participant_cap: 200,
  windows: [
    {
      join_opens_at: new Date(now - 60_000).toISOString(),
      join_closes_at: new Date(now + 3_600_000).toISOString(),
      session_ends_at: new Date(now + 2 * 3_600_000).toISOString(),
    },
  ],
});
await researcher.activate(experiment.id);
console.log(`base ${server.url}`);
console.log(`experiment ${experiment.id}`);
console.log(`database ${name}`);
