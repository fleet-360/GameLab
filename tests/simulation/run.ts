// One simulation run: a fresh database on the Postgres server, the API in-process over HTTP, a
// researcher who builds a random game and experiment, and a class of bots who join over a few
// seconds and play it out. When nobody is left who could still be matched, the window ends (rule 9
// then drops whoever waits) and the scheduled sweep is called until every interaction and
// participant has reached its end; then the invariants are checked against the database.
import { randomBytes } from 'node:crypto';
import type { Pool as NeonPool } from '@neondatabase/serverless';
import pg from 'pg';
import { getTypeParser, neonDb } from '../../server/db/neon.js';
import { loadMigrations, migrate } from '../../server/migrate.js';
import type { ExperimentMode, GameInput } from '../../src/lib/api-types.js';
import { withServer } from '../helpers/db.js';
import { type Activity, type Behaviour, Bot, DEFAULT_BEHAVIOUR } from './bot.js';
import { cronSweep, Researcher } from './client.js';
import { checkExportsDuring, checkResearcherAfter, monitorProblems, type ResearcherChecks } from './exports.js';
import { checkRun, type RunReport } from './invariants.js';
import { startSimulationServer } from './server.js';

export interface RunOptions {
  /** A Postgres server; each run creates its own database there and drops it afterwards. */
  serverUrl: string;
  bots: number;
  seed: number;
  behaviour?: Behaviour;
  /** Give up after this long, and report it. */
  maxMinutes?: number;
  /** Keep the database when the run finds a problem, to look into it. */
  keepOnFailure?: boolean;
}

export interface RunSummary extends RunReport {
  /** What the researcher's side checked: CSV files downloaded and monitor calls. */
  researcher: ResearcherChecks;
  bots: number;
  seed: number;
  mode: ExperimentMode;
  learning: number;
  decisionSeconds: number;
  seconds: number;
  /** Set when the database was kept. */
  database: string | null;
}

/** A small seeded generator (mulberry32), so a run's choices can be repeated. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const secret = (bytes: number): string => randomBytes(bytes).toString('base64url');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function randomGame(random: () => number): GameInput {
  const count1 = 2 + Math.floor(random() * 3);
  const count2 = 2 + Math.floor(random() * 3);
  // Hebrew labels, one formula-like and one with a quote and a comma, for the exports.
  const label = (side: number, i: number): string =>
    side === 1 && i === 1 ? '+פעולה 1-2' : side === 2 && i === 1 ? 'פעולה "2-2", ב' : `פעולה ${side}-${i + 1}`;
  const points = (): number => Math.round((random() * 40 - 5) * (random() < 0.3 ? 100 : 1)) / (random() < 0.3 ? 100 : 1);
  const payoffs: GameInput['payoffs'] = [];
  for (let a1 = 0; a1 < count1; a1++) for (let a2 = 0; a2 < count2; a2++) payoffs.push({ a1, a2, p1: points(), p2: points() });
  const questions = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, q) => {
    const options = Array.from({ length: 2 + Math.floor(random() * 3) }, (_, o) => `תשובה ${o + 1}`);
    return { question: `שאלה ${q + 1}`, options, correct_index: Math.floor(random() * options.length) };
  });
  return {
    title: 'משחק סימולציה',
    description: 'נוצר על ידי הסימולציה',
    actions1: Array.from({ length: count1 }, (_, i) => label(1, i)),
    actions2: Array.from({ length: count2 }, (_, i) => label(2, i)),
    payoffs,
    conversion: '0.5',
    instructions: 'הוראות המשחק',
    show_table: random() < 0.5,
    questions,
  };
}

async function createDatabase(serverUrl: string): Promise<{ name: string; url: string }> {
  const name = `gamelab_sim_${randomBytes(8).toString('hex')}`;
  await withServer(serverUrl, (client) => client.query(`CREATE DATABASE ${name}`));
  const target = new URL(serverUrl);
  target.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: target.href, max: 1, types: { getTypeParser } });
  const db = neonDb(pool as unknown as NeonPool);
  try {
    await migrate(db, await loadMigrations());
  } finally {
    await db.end();
  }
  return { name, url: target.href };
}

const ACTIVE: ReadonlySet<Activity> = new Set(['starting', 'entering', 'game', 'result', 'closed']);

export async function simulate(options: RunOptions): Promise<RunSummary> {
  const started = Date.now();
  const random = seeded(options.seed);
  const behaviour = options.behaviour ?? DEFAULT_BEHAVIOUR;
  const deadline = started + (options.maxMinutes ?? 20) * 60_000;
  const { name, url } = await createDatabase(options.serverUrl);
  const env = {
    DATABASE_URL: url,
    ADMIN_PASSWORD: secret(18),
    ADMIN_SESSION_SECRET: secret(36),
    PARTICIPANT_TOKEN_SECRET: secret(36),
    CRON_SECRET: secret(36),
  };
  const server = await startSimulationServer(url, env, Math.min(10, Math.max(3, options.bots)));
  const pool = new pg.Pool({ connectionString: url, max: 2, types: { getTypeParser } });
  const extra: string[] = [];
  let summary: RunSummary | null = null;
  try {
    const researcher = new Researcher(server.url);
    await researcher.signIn(env.ADMIN_PASSWORD);
    const game = randomGame(random);
    const gameId = await researcher.approvedGame(game);
    const mode: ExperimentMode = random() < 0.6 ? 'reactive' : 'single';
    const now = Date.now();
    const experiment = await researcher.createExperiment({
      title: `סימולציה ${options.seed}: "כיתה", א׳`,
      game_id: gameId,
      learning_interactions: 1 + Math.floor(random() * 3),
      decision_seconds: 5 + Math.floor(random() * 6),
      mode,
      conversion: random() < 0.5 ? '0.5' : '0.125',
      identifier_label: 'מספר זהות',
      participant_cap: 60,
      windows: [
        {
          join_opens_at: new Date(now - 60_000).toISOString(),
          join_closes_at: new Date(now + 2 * 3_600_000).toISOString(),
          session_ends_at: new Date(now + 3 * 3_600_000).toISOString(),
        },
      ],
    });
    await researcher.activate(experiment.id);

    const correct = game.questions.map((q) => q.correct_index);
    const wrong = correct.map((answer, i) => (i === 0 ? (answer + 1) % (game.questions[0]?.options.length ?? 2) : answer));
    // Identifiers in Hebrew, formula-like, and with a comma and quotes, for the exports.
    const identifier = (i: number): string =>
      [`bot-${options.seed}-${i}`, `משתתף-${options.seed}-${i}`, `-${options.seed}-${i}`, `x,"${options.seed}-${i}"`, `@${options.seed}-${i}`][i % 5] ?? '';
    const bots = Array.from(
      { length: options.bots },
      (_, i) => new Bot(server.url, experiment.id, identifier(i), { correct, wrong }, behaviour, seeded(options.seed * 1000 + i + 1)),
    );
    const context = { experimentId: experiment.id, experimentTitle: experiment.title, gameId, gameTitle: game.title, conversion: experiment.conversion };
    const researcherProblems: string[] = [];
    const checks: ResearcherChecks = { downloads: 0, monitors: 0, spec13: [] };
    // The class joins over a few seconds.
    const runs = bots.map(async (bot) => {
      await sleep(random() * 4000);
      await bot.run();
    });

    // Until nobody is left who could still be matched: no bot is entering, playing or away for a
    // while, and at most one waits in the lobby.
    // Meanwhile the researcher watches the status page (every 5 s) and downloads the files a few times.
    for (let tick = 1; Date.now() < deadline; tick++) {
      await sleep(1000);
      if (tick % 5 === 0) {
        researcherProblems.push(...monitorProblems(await researcher.monitor(experiment.id)));
        checks.monitors += 1;
      }
      if (tick === 12 || tick === 40 || tick === 90) {
        await checkExportsDuring(researcher, context, researcherProblems);
        checks.downloads += 3;
      }
      const active = bots.filter((bot) => ACTIVE.has(bot.activity)).length;
      const waiting = bots.filter((bot) => bot.activity === 'lobby').length;
      if (active === 0 && waiting <= 1) break;
    }
    await researcher.endWindowNow(experiment, mode);

    // The tail: dropouts of abandoned interactions, and rule 9 for whoever still waits.
    let open = Number.POSITIVE_INFINITY;
    while (Date.now() < deadline) {
      const status = await cronSweep(server.url, env.CRON_SECRET);
      if (status !== 200) extra.push(`the scheduled sweep answered ${status}`);
      const { rows } = await pool.query<{ open: number }>(
        `SELECT (SELECT count(*)::int FROM interactions WHERE experiment_id = $1 AND status = 'in_progress')
              + (SELECT count(*)::int FROM participants WHERE experiment_id = $1 AND status IN ('waiting', 'playing')) AS open`,
        [experiment.id],
      );
      open = rows[0]?.open ?? 0;
      if (open === 0) break;
      await sleep(2000);
    }
    if (open !== 0) extra.push(`the run did not end within ${options.maxMinutes ?? 20} minutes: ${open} interactions or participants still open`);
    for (const bot of bots) bot.stop();
    await Promise.all(runs);

    const report = await checkRun(pool, experiment.id, bots);
    checks.spec13 = await checkResearcherAfter(researcher, pool, context, researcherProblems);
    checks.downloads += 3;
    checks.monitors += 1;
    report.problems.push(...extra, ...researcherProblems, ...server.failures.map((failure) => `server error: ${failure}`));
    summary = {
      ...report,
      researcher: checks,
      bots: options.bots,
      seed: options.seed,
      mode,
      learning: experiment.learning_interactions,
      decisionSeconds: experiment.decision_seconds,
      seconds: Math.round((Date.now() - started) / 1000),
      database: null,
    };
    return summary;
  } finally {
    await pool.end();
    await server.close();
    const keep = options.keepOnFailure === true && (summary === null || summary.problems.length > 0);
    if (keep) {
      if (summary) summary.database = name;
    } else {
      await withServer(options.serverUrl, (client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    }
  }
}
