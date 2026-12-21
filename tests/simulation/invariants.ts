// What every simulation run must end with, read straight from the database: every interaction and
// participant in a terminal state, every stored event explained by the engine (replay.ts), quotas
// and reasons that match the interactions and their events, and exactly one payment per finished
// participant, the one the participant was shown.
import type pg from 'pg';
import { EVENT_COLUMNS, INTERACTION_COLUMNS } from '../../server/interactions.js';
import { type EventRow, type GameRules, type InteractionState, type Mode, paymentAmount } from '../../src/engine/index.js';
import type { Bot } from './bot.js';
import { type ReplayCall, replayInteraction } from './replay.js';

export interface RunReport {
  problems: string[];
  interactions: { completed: number; incomplete: number };
  events: number;
  /** Final participants by status, and reason where there is one. */
  outcomes: Record<string, number>;
  /** Paid by the test interaction or a learning one (rule 11: about 80/20). */
  payments: { test: number; learning: number };
  ties: number;
  sweeps: number;
  calls: number;
  /** How often the bots did each thing (Bot.did), summed. */
  behaviour: Record<string, number>;
}

interface ParticipantRow {
  id: string;
  identifier: string;
  status: string;
  completed_interactions: number;
  last_interaction_id: string | null;
  payment_interaction_id: string | null;
  payment_amount: string | null;
  excluded_reason: string | null;
  drop_reason: string | null;
  passed: number;
  failed: number;
}

interface ExperimentRow {
  id: string;
  mode: Mode;
  decision_seconds: number;
  learning_interactions: number;
  conversion: string;
}

const TERMINAL = new Set(['done', 'excluded', 'dropped']);

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

export async function checkRun(pool: pg.Pool, experimentId: string, bots: readonly Bot[]): Promise<RunReport> {
  const problems: string[] = [];
  const report: RunReport = {
    problems,
    interactions: { completed: 0, incomplete: 0 },
    events: 0,
    outcomes: {},
    payments: { test: 0, learning: 0 },
    ties: 0,
    sweeps: 0,
    calls: 0,
    behaviour: {},
  };
  for (const bot of bots) {
    for (const [what, count] of Object.entries(bot.did)) report.behaviour[what] = (report.behaviour[what] ?? 0) + count;
  }

  const experiment = (
    await pool.query<ExperimentRow>(
      'SELECT id, mode, decision_seconds, learning_interactions, conversion FROM experiments WHERE id = $1',
      [experimentId],
    )
  ).rows[0];
  if (!experiment) throw new Error(`experiment ${experimentId} is missing`);
  const game = (
    await pool.query<GameRules>(
      'SELECT g.actions1, g.actions2, g.payoffs FROM experiments x JOIN games g ON g.id = x.game_id WHERE x.id = $1',
      [experimentId],
    )
  ).rows[0] as GameRules;
  const participants = (
    await pool.query<ParticipantRow>(
      `SELECT p.id, p.identifier, p.status, p.completed_interactions, p.last_interaction_id, p.payment_interaction_id,
              p.payment_amount, p.excluded_reason, p.drop_reason,
              (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id AND a.passed) AS passed,
              (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id AND NOT a.passed) AS failed
         FROM participants p WHERE p.experiment_id = $1`,
      [experimentId],
    )
  ).rows;
  const interactions = (
    await pool.query<InteractionState>(
      `SELECT ${INTERACTION_COLUMNS.join(', ')} FROM interactions WHERE experiment_id = $1 ORDER BY started_at, id`,
      [experimentId],
    )
  ).rows;
  const events = (
    await pool.query<EventRow>(
      `SELECT ${EVENT_COLUMNS.join(', ')} FROM events WHERE experiment_id = $1 ORDER BY interaction_id, sequence`,
      [experimentId],
    )
  ).rows;
  report.events = events.length;

  const eventsOf = new Map<string, EventRow[]>();
  for (const event of events) {
    const list = eventsOf.get(event.interaction_id) ?? [];
    list.push(event);
    eventsOf.set(event.interaction_id, list);
  }
  for (const id of eventsOf.keys()) {
    if (!interactions.some((row) => row.id === id)) problems.push(`events of interaction ${id}, which does not exist`);
  }

  // The calls each interaction's replies showed, from both players' records.
  const callsOf = new Map<string, ReplayCall[]>();
  for (const bot of bots) {
    for (const call of bot.calls) {
      if (call.reply === null) continue;
      report.calls += 1;
      if (call.reply.serverNow !== call.reply.view.serverNow) problems.push(`${bot.identifier}: a reply with two clocks`);
      const list = callsOf.get(call.reply.view.interactionId) ?? [];
      list.push({ role: call.reply.view.role, kind: call.kind, body: call.body, view: call.reply.view });
      callsOf.set(call.reply.view.interactionId, list);
    }
  }

  // Interactions: terminal, events consistent, and every event the engine's.
  for (const row of interactions) {
    const mine = eventsOf.get(row.id) ?? [];
    const label = `interaction ${row.id.slice(0, 8)}`;
    if (row.status === 'completed') report.interactions.completed += 1;
    else if (row.status === 'incomplete') report.interactions.incomplete += 1;
    else problems.push(`${label} ended the run ${row.status}`);
    if (row.ended_at === null) problems.push(`${label} has no ended_at`);
    if (row.event_seq !== mine.length) problems.push(`${label}: event_seq ${row.event_seq} but ${mine.length} events`);
    mine.forEach((event, i) => {
      if (event.sequence !== i + 1) problems.push(`${label}: event ${i + 1} has sequence ${event.sequence}`);
    });
    const replay = replayInteraction({ row, events: mine, game, experiment, calls: callsOf.get(row.id) ?? [] });
    report.ties += replay.ties;
    report.sweeps += replay.sweeps;
    problems.push(...replay.problems.map((problem) => `${label} (${row.mode}): ${problem}`));
  }

  // Participants: terminal, quotas, reasons and payments.
  const byIdentifier = new Map(bots.map((bot) => [bot.identifier, bot]));
  const total = experiment.learning_interactions + 1;
  for (const p of participants) {
    const bot = byIdentifier.get(p.identifier);
    const label = `participant ${p.identifier}`;
    bump(report.outcomes, p.status + (p.excluded_reason ?? p.drop_reason ? `:${p.excluded_reason ?? p.drop_reason}` : ''));
    if (!bot) problems.push(`${label} has no bot`);
    if (!TERMINAL.has(p.status)) {
      // Q38: someone who never passed the check stays entering; no sweep closes it.
      if (!(p.status === 'entering' && p.passed === 0 && bot?.activity === 'gone')) problems.push(`${label} ended the run ${p.status}`);
    }

    const played = interactions.filter((row) => row.participant1_id === p.id || row.participant2_id === p.id);
    const completed = played.filter((row) => row.status === 'completed');
    if (p.completed_interactions !== completed.length) {
      problems.push(`${label}: completed_interactions ${p.completed_interactions}, but ${completed.length} completed interactions`);
    }
    // One interaction at a time, numbered by the completed ones before it (rule 8).
    let before = 0;
    let free = 0;
    for (const row of played) {
      const role = row.participant1_id === p.id ? 1 : 2;
      const number = role === 1 ? row.participant1_interaction_number : row.participant2_interaction_number;
      const isTest = role === 1 ? row.participant1_is_test : row.participant2_is_test;
      if (row.started_at.getTime() < free) problems.push(`${label} was in two interactions at once`);
      free = row.ended_at?.getTime() ?? Number.POSITIVE_INFINITY;
      if (number !== before + 1) problems.push(`${label}: interaction ${row.id.slice(0, 8)} numbered ${number}, expected ${before + 1}`);
      if (isTest !== number > experiment.learning_interactions) problems.push(`${label}: interaction ${number} has the wrong test flag`);
      if (row.status === 'completed') before += 1;
    }
    const last = played.at(-1);
    if ((last?.id ?? null) !== p.last_interaction_id) problems.push(`${label}: last_interaction_id is not their latest interaction`);
    const lastEvents = last ? (eventsOf.get(last.id) ?? []) : [];
    const theirs = (type: string): EventRow[] => lastEvents.filter((e) => e.participant_id === p.id && e.event_type === type);

    // Done exactly when every interaction was played, with exactly one payment, the one shown.
    const done = p.status === 'done';
    if (done !== (p.completed_interactions === total)) problems.push(`${label}: status ${p.status} with ${p.completed_interactions} of ${total} completed`);
    if (done !== (p.payment_interaction_id !== null) || done !== (p.payment_amount !== null)) {
      problems.push(`${label}: status ${p.status} with payment ${p.payment_interaction_id ?? 'none'} / ${p.payment_amount ?? 'none'}`);
    }
    if (p.payment_interaction_id !== null) {
      const paid = completed.find((row) => row.id === p.payment_interaction_id);
      if (!paid) {
        problems.push(`${label} was paid by an interaction that is not a completed one of theirs`);
      } else {
        const role = paid.participant1_id === p.id ? 1 : 2;
        const points = (role === 1 ? paid.final_payoff1 : paid.final_payoff2) ?? '0';
        const expected = paymentAmount(points, experiment.conversion);
        if (Number(expected) !== Number(p.payment_amount)) problems.push(`${label}: paid ${p.payment_amount}, expected ${expected}`);
        if (role === 1 ? paid.participant1_is_test : paid.participant2_is_test) report.payments.test += 1;
        else report.payments.learning += 1;
      }
      for (const call of bot?.calls ?? []) {
        const shown = call.reply?.payment;
        if (shown && (Number(shown.amount) !== Number(p.payment_amount))) problems.push(`${label} was shown a payment of ${shown.amount}, paid ${p.payment_amount}`);
      }
    }

    // Reasons, against the events of the interaction that ended it.
    const reason = p.excluded_reason ?? p.drop_reason;
    if ((p.status === 'excluded' || p.status === 'dropped') !== (reason !== null)) problems.push(`${label}: status ${p.status} with reason ${reason}`);
    if (p.excluded_reason !== null && p.drop_reason !== null) problems.push(`${label} has two reasons`);
    switch (reason) {
      case 'quiz_failed':
        if (p.failed !== 2 || p.passed !== 0 || played.length > 0) problems.push(`${label}: quiz_failed after ${p.failed} failed and ${p.passed} passed attempts, ${played.length} interactions`);
        break;
      case 'missed_both_chances':
        if (last?.status !== 'incomplete' || theirs('timeout_excluded').length !== 1) problems.push(`${label}: excluded without a timeout_excluded in their last interaction`);
        break;
      case 'no_heartbeat':
      case 'turn_not_seen':
        if (last?.status !== 'incomplete' || !theirs('disconnect').some((e) => e.metadata.reason === reason)) {
          problems.push(`${label}: dropped (${reason}) without that disconnect in their last interaction`);
        }
        break;
      case 'left_while_waiting':
        if (theirs('disconnect').length > 0 || theirs('timeout_excluded').length > 0) problems.push(`${label}: left_while_waiting after an interaction that dropped them`);
        break;
      default:
        if (reason !== null) problems.push(`${label}: unknown reason ${reason}`);
    }
    // The other way round: an interaction that dropped or excluded them left them so.
    for (const row of played) {
      const cut = (eventsOf.get(row.id) ?? []).filter((e) => e.participant_id === p.id && (e.event_type === 'disconnect' || e.event_type === 'timeout_excluded'));
      if (cut.length > 0 && (row.id !== p.last_interaction_id || !['dropped', 'excluded'].includes(p.status))) {
        problems.push(`${label} played on after interaction ${row.id.slice(0, 8)} ${cut[0]?.event_type === 'disconnect' ? 'dropped' : 'excluded'} them`);
      }
    }
  }
  if (participants.length !== bots.filter((bot) => bot.joined).length) {
    problems.push(`${participants.length} participants for ${bots.filter((bot) => bot.joined).length} bots that joined`);
  }
  for (const bot of bots) problems.push(...bot.problems);
  return report;
}
