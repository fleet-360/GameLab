// pnpm load-test: a class of bot participants plays one experiment on a deployed site, from this
// computer (so every bot shares one IP, as a class on one network does), through the participant
// routes only: no admin access, no database access. It reports the latency of each route (p50,
// p95, p99, max), the answers by status and error code, and every participant's end state, and
// writes every timed call to a JSON file.
//
//   pnpm load-test --base https://example.vercel.app --experiment <id> --bots 60
//
// The experiment must be open, with a game whose comprehension questions are one of the seeded
// examples (server/seed.ts), or pass the right answers with --answers 2,0,1.
// --cold first sends three requests one after another, the first of them after the site and the
// database have idled: run it only after 5 minutes or more without traffic.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { EXAMPLE_GAMES } from '../server/seed.js';
import type { ParticipantSession, PublicExperiment } from '../src/lib/api-types.js';
import { LoadBot, type Plan, type Route, type Timing } from '../tests/load/bot.js';

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    experiment: { type: 'string' },
    bots: { type: 'string', default: '60' },
    'join-seconds': { type: 'string', default: '60' },
    prefix: { type: 'string', default: 'load' },
    refreshes: { type: 'string', default: '4' },
    'closed-tabs': { type: 'string', default: '3' },
    'quiz-fails': { type: 'string', default: '3' },
    answers: { type: 'string' },
    cold: { type: 'boolean', default: false },
    seed: { type: 'string' },
    out: { type: 'string', default: 'load-test-result.json' },
    'max-minutes': { type: 'string', default: '30' },
  },
});

function fail(text: string): never {
  console.error(`load-test: ${text}`);
  process.exit(2);
}

const base = (values.base ?? fail('pass --base, the site\'s address')).replace(/\/+$/, '');
const experimentId = values.experiment ?? fail('pass --experiment, the experiment\'s id');
const count = (name: string, text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) fail(`--${name} must be a whole number, not ${text}`);
  return value;
};
const bots = count('bots', values.bots);
const joinSeconds = count('join-seconds', values['join-seconds']);
const refreshes = count('refreshes', values.refreshes);
const closedTabs = count('closed-tabs', values['closed-tabs']);
const quizFails = count('quiz-fails', values['quiz-fails']);
const maxMinutes = count('max-minutes', values['max-minutes']);
if (refreshes + closedTabs + quizFails > bots * 3) fail('more interruptions than bots');

// A small seeded generator (mulberry32), so a run's plan can be repeated with --seed.
const seed = values.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : count('seed', values.seed);
function generator(start: number): () => number {
  let a = start >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = generator(seed);

/** The right answers: from --answers, or by the question's text among the seeded games. */
function answersFor(questions: ParticipantSession['game']['questions']): { right: number[]; wrong: number[] } {
  let right: number[];
  if (values.answers !== undefined) {
    right = values.answers.split(',').map((text) => count('answers', text.trim()));
  } else {
    const known = new Map(EXAMPLE_GAMES.flatMap((game) => game.questions.map((q) => [q.question, q.correct_index] as const)));
    right = questions.map((q) => known.get(q.question) ?? fail(`no known answer to "${q.question}": pass --answers`));
  }
  if (right.length !== questions.length) fail(`${right.length} answers for ${questions.length} questions`);
  const wrong = right.map((index, i) => (index + 1) % (questions[i]?.options.length ?? 2));
  return { right, wrong };
}

/** Picks n distinct bots. */
function pick(n: number, taken: Set<number>): number[] {
  const chosen: number[] = [];
  while (chosen.length < n && taken.size < bots) {
    const index = Math.floor(random() * bots);
    if (taken.has(index)) continue;
    taken.add(index);
    chosen.push(index);
  }
  return chosen;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

const ms = (value: number): string => (Number.isNaN(value) ? '-' : `${Math.round(value)}`);

async function timed(path: string): Promise<{ status: number; ms: number }> {
  const start = performance.now();
  try {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
    await response.arrayBuffer();
    return { status: response.status, ms: performance.now() - start };
  } catch {
    return { status: 0, ms: performance.now() - start };
  }
}

async function main(): Promise<void> {
  const cold: Array<{ status: number; ms: number }> = [];
  if (values.cold) {
    for (let i = 0; i < 3; i++) cold.push(await timed(`/api/participant/experiments/${experimentId}`));
    console.log(`cold start: ${cold.map((c) => `${c.status} in ${ms(c.ms)} ms`).join(', then ')}`);
  }
  const info = await fetch(`${base}/api/participant/experiments/${experimentId}`).then((r) => r.json() as Promise<PublicExperiment>);
  if (info.joinState !== 'open') fail(`the experiment is not open to join (${info.joinState})`);
  console.log(`${info.experiment.title} · ${info.experiment.gameTitle} · window ends ${info.openWindow?.sessionEndsAt ?? '?'}`);

  // The interruptions, each on bots of its own.
  const taken = new Set<number>();
  const failing = new Set(pick(quizFails, taken));
  const closing = pick(closedTabs, taken);
  const refreshing = new Set(pick(refreshes, taken));
  const plans: Plan[] = Array.from({ length: bots }, (_, i) => {
    const closeAt = closing.indexOf(i);
    return {
      joinAfter: random() * joinSeconds,
      failQuizOnce: failing.has(i),
      refreshAfter: refreshing.has(i) ? 20 + random() * 60 : null,
      closeAfter: closeAt >= 0 ? 15 + random() * 45 : null,
      // The first closed tab comes back after 20 seconds; the others stay away.
      reopenAfter: closeAt === 0 ? 20 : null,
      think: [2, 15],
    };
  });

  const startedAt = Date.now();
  const run = `${values.prefix}-${seed.toString(36)}`;
  const crowd = plans.map(
    (plan, i) => new LoadBot(base, experimentId, `${run}-${String(i + 1).padStart(3, '0')}`, answersFor, plan, generator(seed + i + 1), startedAt),
  );
  console.log(`run ${run}: ${bots} bots join within ${joinSeconds} s (seed ${seed})`);

  const progress = setInterval(() => {
    const by = new Map<string, number>();
    for (const bot of crowd) by.set(bot.activity, (by.get(bot.activity) ?? 0) + 1);
    const calls = crowd.reduce((sum, bot) => sum + bot.timings.length, 0);
    console.log(`  ${Math.round((Date.now() - startedAt) / 1000)} s · ${calls} calls · ${[...by].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }, 15_000);
  const deadline = setTimeout(() => crowd.forEach((bot) => bot.stop()), maxMinutes * 60_000);
  await Promise.all(crowd.map((bot) => bot.run()));
  clearTimeout(deadline);

  // A closed tab's participant ends when the server drops it (rule 7: 40 or 45 seconds in its turn,
  // rule 9: 5 minutes in the pool). Its end state is read once, after that has had time to happen.
  const gone = crowd.filter((bot) => bot.goneAt !== null);
  if (gone.length > 0) {
    const readAt = Math.max(...gone.map((bot) => (bot.goneAt ?? 0) + 6 * 60_000));
    const waitMs = readAt - (Date.now() - startedAt);
    if (waitMs > 0) console.log(`waiting ${Math.round(waitMs / 1000)} s to read the closed tabs' end states`);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, waitMs)));
    for (const bot of gone) await bot.readEndState();
  }
  clearInterval(progress);
  const seconds = (Date.now() - startedAt) / 1000;

  const all: Timing[] = crowd.flatMap((bot) => bot.timings);
  const routes: Route[] = ['join', 'session', 'quiz', 'lobby', 'state', 'action'];
  console.log(`\n${bots} bots, ${all.length} calls in ${Math.round(seconds)} s\n`);
  console.log('route    calls   p50   p95   p99   max  (ms)   answers');
  for (const route of routes) {
    const these = all.filter((t) => t.route === route);
    const sorted = these.map((t) => t.ms).sort((a, b) => a - b);
    const answers = new Map<string, number>();
    for (const t of these) {
      const key = `${t.status}${t.code ? ` ${t.code}` : ''}`;
      answers.set(key, (answers.get(key) ?? 0) + 1);
    }
    console.log(
      `${route.padEnd(8)} ${String(these.length).padStart(5)} ${ms(percentile(sorted, 50)).padStart(5)} ${ms(percentile(sorted, 95)).padStart(5)} ${ms(percentile(sorted, 99)).padStart(5)} ${ms(sorted.at(-1) ?? NaN).padStart(5)}        ${[...answers].map(([k, v]) => `${k}: ${v}`).join(', ')}`,
    );
  }
  const slow = all.filter((t) => t.ms > 5000);
  console.log(`\ncalls over 5 s: ${slow.length}; with no answer: ${all.filter((t) => t.status === 0).length}; 5xx: ${all.filter((t) => t.status >= 500).length}`);

  const ends = new Map<string, number>();
  for (const bot of crowd) {
    const key = `${bot.status ?? 'never joined'}${bot.reason ? `:${bot.reason}` : ''}`;
    ends.set(key, (ends.get(key) ?? 0) + 1);
  }
  console.log(`end states: ${[...ends].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const problems = crowd.flatMap((bot) => bot.problems);
  console.log(`problems: ${problems.length}`);
  for (const problem of problems.slice(0, 40)) console.log(`  ${problem}`);

  writeFileSync(
    values.out,
    JSON.stringify(
      {
        base,
        experimentId,
        run,
        seed,
        bots,
        joinSeconds,
        seconds,
        cold,
        participants: crowd.map((bot) => ({
          identifier: bot.identifier,
          plan: bot.plan,
          status: bot.status,
          reason: bot.reason,
          completed: bot.completed,
          total: bot.total,
          payment: bot.payment,
          problems: bot.problems,
        })),
        timings: crowd.flatMap((bot) => bot.timings.map((t) => ({ bot: bot.identifier, ...t }))),
      },
      null,
      1,
    ),
  );
  console.log(`every call: ${values.out}`);
  process.exit(problems.length > 0 ? 1 : 0);
}

await main();
