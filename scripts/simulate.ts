// pnpm simulate: the simulation harness (tests/simulation). Classes of bot participants play whole
// experiments through the HTTP API against the Postgres server at $TEST_POSTGRES_URL, each run on a
// database of its own that is dropped afterwards, and every run is checked: every interaction and
// participant ends in a terminal state, every event is the engine's, and every finished participant
// has exactly one payment. Exits 1 if any run finds a problem.
//
//   pnpm simulate --bots 2,7,20 --runs 50 --parallel 12
//
// --seed sets the first run's seed (the bots' and the researcher's choices; timing still varies),
// --keep keeps the database of a run that found a problem, and --max-minutes bounds each run.
import { parseArgs } from 'node:util';
import { type RunSummary, simulate } from '../tests/simulation/run.js';

const { values } = parseArgs({
  options: {
    bots: { type: 'string', default: '2,7,20' },
    runs: { type: 'string', default: '1' },
    parallel: { type: 'string', default: '4' },
    seed: { type: 'string' },
    keep: { type: 'boolean', default: false },
    'max-minutes': { type: 'string', default: '20' },
  },
});

const serverUrl = process.env.TEST_POSTGRES_URL;
if (!serverUrl) {
  console.error('simulate: set TEST_POSTGRES_URL to a Postgres server, e.g. postgres://postgres@localhost:5432/postgres');
  process.exit(2);
}

function positive(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`simulate: --${name} must be a positive whole number, not ${text}`);
    process.exit(2);
  }
  return value;
}

const sizes = values.bots.split(',').map((text) => positive('bots', text.trim()));
const runsPerSize = positive('runs', values.runs);
const parallel = positive('parallel', values.parallel);
const maxMinutes = positive('max-minutes', values['max-minutes']);
const firstSeed = values.seed === undefined ? Math.floor(Math.random() * 1_000_000) : positive('seed', values.seed);

// Sizes interleaved, so a batch mixes small and large classes.
const plan = Array.from({ length: runsPerSize }, (_, run) => sizes.map((bots) => ({ bots, run }))).flat();
const results: Array<RunSummary | { bots: number; seed: number; error: string }> = [];
let next = 0;
let finished = 0;

function outcomeText(outcomes: Record<string, number>): string {
  return Object.entries(outcomes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key} ${count}`)
    .join(', ');
}

async function worker(): Promise<void> {
  while (next < plan.length) {
    const index = next++;
    const { bots } = plan[index] as { bots: number; run: number };
    const seed = firstSeed + index;
    try {
      const summary = await simulate({ serverUrl: serverUrl as string, bots, seed, maxMinutes, keepOnFailure: values.keep });
      results.push(summary);
      finished += 1;
      const verdict = summary.problems.length === 0 ? 'ok' : `${summary.problems.length} PROBLEMS`;
      console.log(
        `[${String(finished).padStart(3)}/${plan.length}] ${bots} bots · seed ${seed} · ${summary.mode} · ${summary.learning}+1 interactions · ` +
          `${summary.decisionSeconds} s · ${summary.seconds} s · ${summary.interactions.completed} completed, ${summary.interactions.incomplete} incomplete · ` +
          `${summary.events} events · ${outcomeText(summary.outcomes)} · ${verdict}`,
      );
      for (const problem of summary.problems.slice(0, 15)) console.log(`      ${problem}`);
      if (summary.problems.length > 15) console.log(`      … and ${summary.problems.length - 15} more`);
      if (summary.database) console.log(`      kept database ${summary.database}`);
    } catch (error) {
      finished += 1;
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      results.push({ bots, seed, error: text });
      console.log(`[${String(finished).padStart(3)}/${plan.length}] ${bots} bots · seed ${seed} · FAILED: ${text}`);
    }
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: Math.min(parallel, plan.length) }, () => worker()));

console.log('');
let failed = 0;
for (const bots of sizes) {
  const mine = results.filter((result) => result.bots === bots);
  const done = mine.filter((result): result is RunSummary => 'problems' in result);
  const bad = mine.length - done.filter((result) => result.problems.length === 0).length;
  failed += bad;
  const sum = (pick: (r: RunSummary) => number): number => done.reduce((total, r) => total + pick(r), 0);
  console.log(
    `${bots} bots: ${mine.length} runs, ${mine.length - bad} clean, ${bad} with problems · ` +
      `${sum((r) => r.interactions.completed)} completed and ${sum((r) => r.interactions.incomplete)} incomplete interactions · ` +
      `${sum((r) => r.events)} events · ${sum((r) => r.calls)} game calls replayed · ${sum((r) => r.sweeps)} sweep changes · ` +
      `${sum((r) => r.ties)} same-millisecond transactions · ${sum((r) => r.researcher.downloads)} CSV files and ` +
      `${sum((r) => r.researcher.monitors)} monitor calls checked · ${Math.round(sum((r) => r.seconds) / Math.max(1, done.length))} s a run`,
  );
  const behaviour: Record<string, number> = {};
  for (const r of done) for (const [what, count] of Object.entries(r.behaviour)) behaviour[what] = (behaviour[what] ?? 0) + count;
  console.log(`  the bots: ${outcomeText(behaviour)}`);
}
const paid = results.filter((result): result is RunSummary => 'problems' in result);
const test = paid.reduce((total, r) => total + r.payments.test, 0);
const learning = paid.reduce((total, r) => total + r.payments.learning, 0);
if (test + learning > 0) {
  console.log(`payments: ${test + learning}, by the test interaction ${((100 * test) / (test + learning)).toFixed(1)}% (rule 11: 80%)`);
}
console.log(`${plan.length} runs in ${Math.round((Date.now() - started) / 1000)} s, first seed ${firstSeed}: ${failed === 0 ? 'all clean' : `${failed} with problems`}`);
process.exit(failed === 0 ? 0 : 1);
