/** Time limits and bounds of the game rules. Every time limit passes only once it is exceeded. */

/** Rule 7, Q1, Q12: a pending decision not shown to its player within 45 s of opening drops them (turn_not_seen). */
export const UNSEEN_LIMIT_MS = 45_000;

/** Rule 7, Q2, Q12: a player with a seen pending decision and no heartbeat for 40 s is dropped (no_heartbeat). */
export const SILENCE_LIMIT_MS = 40_000;

/** Rule 8: only participants with a heartbeat in the last 30 s are matched. */
export const LIVE_WINDOW_MS = 30_000;

/** Rule 9: a waiting participant with no heartbeat for 5 minutes is dropped (left_while_waiting). */
export const WAITING_SILENCE_MS = 300_000;

/** Rule 11: the share of payment draws that pick the test interaction. */
export const TEST_DRAW_SHARE = 0.8;

/** Decision time bounds, as in experiments.decision_seconds. */
export const MIN_DECISION_SECONDS = 5;
export const MAX_DECISION_SECONDS = 3600;

/** Learning interactions per participant, before the one test interaction (db/migrations/0002_experiments.sql). */
export const MIN_LEARNING_INTERACTIONS = 1;
export const MAX_LEARNING_INTERACTIONS = 5;

/** Actions per player, as in games.actions1 and actions2. */
export const MIN_ACTIONS = 2;
export const MAX_ACTIONS = 4;

/** Payoff cells (Q28): at most this many points either way, with at most 2 decimal places. */
export const MAX_PAYOFF_POINTS = 100_000;
export const PAYOFF_DECIMALS = 2;

/**
 * Conversion rates (Q28): shekels per point, at least 0.001 as the reference's entity schemas
 * require, at most 100, with at most 6 decimal places.
 */
export const MIN_CONVERSION = 0.001;
export const MAX_CONVERSION = 100;
export const CONVERSION_DECIMALS = 6;

/**
 * Answers per comprehension question: at least 2, as comprehension_questions.options requires, and
 * at most 6; at most 20 questions per game. The reference editor allows the same.
 */
export const MIN_QUESTION_OPTIONS = 2;
export const MAX_QUESTION_OPTIONS = 6;
export const MAX_QUESTIONS = 20;
