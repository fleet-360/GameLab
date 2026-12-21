/**
 * The matching pick (rule 8, Q3) and the interaction it starts (T1). Ported from
 * base44/shared/matchmaking.ts. The caller is the participant whose lobby call runs the match:
 * the handler has just written their heartbeat, so they count as live.
 */
import { LIVE_WINDOW_MS } from './constants.js';
import { draw, drawIndex } from './random.js';
import { type InteractionState, recordEvent } from './state.js';
import type { EventRow, Mode, Rng } from './types.js';

/** The participants columns matching reads. */
export interface PoolParticipant {
  id: string;
  /** The last heartbeat; null after an interaction until the next lobby or session call (Q21). */
  last_seen_at: Date | null;
  last_partner_id: string | null;
  completed_interactions: number;
}

/** The experiments columns matching reads. */
export interface MatchExperiment {
  id: string;
  status: 'planned' | 'active' | 'closed';
  mode: Mode;
  decision_seconds: number;
  learning_interactions: number;
}

/** Rule 8: a heartbeat in the last 30 s, 30 s included, as in the reference (Q25). */
export function isLive(participant: Pick<PoolParticipant, 'last_seen_at'>, now: Date): boolean {
  const seen = participant.last_seen_at;
  return seen !== null && now.getTime() - seen.getTime() <= LIVE_WINDOW_MS;
}

/** Whether two participants played each other last, on either one's record. */
export function isRepeat(a: PoolParticipant, b: PoolParticipant): boolean {
  return a.last_partner_id === b.id || b.last_partner_id === a.id;
}

/** How many interactions each participant plays: the learning ones, then the test. */
export function interactionsPerParticipant(experiment: Pick<MatchExperiment, 'learning_interactions'>): number {
  return experiment.learning_interactions + 1;
}

/**
 * Rule 8, Q30: who the caller could be paired with: the other live waiting participants who still
 * have interactions to play, ordered by id. The lobby checks this without locks first, and takes
 * the experiment's lock to match only when someone is there.
 */
export function partnerCandidates(
  caller: PoolParticipant,
  waiting: readonly PoolParticipant[],
  experiment: Pick<MatchExperiment, 'learning_interactions'>,
  now: Date,
): PoolParticipant[] {
  const total = interactionsPerParticipant(experiment);
  return waiting
    .filter((p) => p.id !== caller.id && p.completed_interactions < total && isLive(p, now))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Rule 8, Q3: a uniform pick among the live waiting participants, skipping the caller's last
 * partner while anyone else can be picked (Q30). Candidates are ordered by id first, so the pick
 * depends only on who is waiting and on the random source.
 */
export function pickPartner(
  caller: PoolParticipant,
  waiting: readonly PoolParticipant[],
  experiment: Pick<MatchExperiment, 'learning_interactions'>,
  now: Date,
  rng: Rng,
): PoolParticipant | null {
  const candidates = partnerCandidates(caller, waiting, experiment, now);
  const fresh = candidates.filter((p) => !isRepeat(caller, p));
  const pool = fresh.length > 0 ? fresh : candidates;
  return pool.length === 0 ? null : (pool[drawIndex(rng, pool.length)] ?? null);
}

/** A match: the interaction row to insert and its start event. */
export interface Match {
  interaction: InteractionState;
  start: EventRow;
}

/**
 * The lobby's match for the caller, or null: no live partner, the caller has played everything, or
 * the experiment is closed (Q6). Draws the partner, then the roles (rule 8).
 */
export function matchParticipant(input: {
  caller: PoolParticipant;
  waiting: readonly PoolParticipant[];
  experiment: MatchExperiment;
  interactionId: string;
  now: Date;
  rng: Rng;
}): Match | null {
  const { caller, experiment, now, rng } = input;
  if (experiment.status === 'closed') return null;
  if (caller.completed_interactions >= interactionsPerParticipant(experiment)) return null;
  const partner = pickPartner(caller, input.waiting, experiment, now, rng);
  if (partner === null) return null;
  const callerIsFirst = draw(rng) < 0.5;
  return startInteraction({
    interactionId: input.interactionId,
    experiment,
    participant1: callerIsFirst ? caller : partner,
    participant2: callerIsFirst ? partner : caller,
    now,
  });
}

/**
 * T1: a new interaction with both initial decisions open, and its start event. Each side keeps its
 * own interaction number and test flag (rule 8): the number after its completed ones, and test once
 * past the learning interactions.
 */
export function startInteraction(input: {
  interactionId: string;
  experiment: Omit<MatchExperiment, 'status'>;
  participant1: Pick<PoolParticipant, 'id' | 'completed_interactions'>;
  participant2: Pick<PoolParticipant, 'id' | 'completed_interactions'>;
  now: Date;
}): Match {
  const { experiment, participant1, participant2, now } = input;
  if (participant1.id === participant2.id) throw new RangeError('a participant cannot play themselves');
  const number1 = participant1.completed_interactions + 1;
  const number2 = participant2.completed_interactions + 1;
  const at = now.getTime();
  const interaction: InteractionState = {
    id: input.interactionId,
    experiment_id: experiment.id,
    participant1_id: participant1.id,
    participant2_id: participant2.id,
    participant1_interaction_number: number1,
    participant1_is_test: number1 > experiment.learning_interactions,
    participant2_interaction_number: number2,
    participant2_is_test: number2 > experiment.learning_interactions,
    mode: experiment.mode,
    decision_seconds: experiment.decision_seconds,
    status: 'in_progress',
    phase: 'initial',
    end_reason: null,
    first_mover: null,
    current_turn: null,
    initial_action1_index: null,
    initial_action2_index: null,
    current_action1_index: null,
    current_action2_index: null,
    final_action1_index: null,
    final_action2_index: null,
    final_payoff1: null,
    final_payoff2: null,
    change_count: 0,
    p1_opened_at: new Date(at),
    p1_seen_at: null,
    p1_deadline: null,
    p1_initial_chance: 1,
    p1_last_seen_at: null,
    p2_opened_at: new Date(at),
    p2_seen_at: null,
    p2_deadline: null,
    p2_initial_chance: 1,
    p2_last_seen_at: null,
    version: 0,
    event_seq: 0,
    started_at: new Date(at),
    ended_at: null,
  };
  const start = recordEvent(interaction, { type: 'start', role: null, at, metadata: { decision_seconds: experiment.decision_seconds } }, at);
  return { interaction, start };
}
