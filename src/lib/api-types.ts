/**
 * Request and response bodies of the API. The client (src/lib/api.ts) and the server handlers both
 * use these types; server/ may import them, src/ never imports server/ (docs/port-map.md,
 * "src/lib/api.ts"). Field names follow the schema (db/migrations); times are ISO 8601 in UTC.
 */
import type { PayoffRow } from '../engine/types.js';
import type { PlayerView } from '../engine/view.js';

export type { PayoffRow, PlayerView };

/** One problem with a field of a request body. field is a dotted path, such as "windows.1.join_opens_at". */
export interface FieldProblem {
  field: string;
  code: string;
  /** Hebrew, shown next to the field. */
  message: string;
}

/**
 * Every error response: { error, code }, plus the failing fields for 400 invalid_input, and for a
 * refused game action the caller's current state (GameReply), which the screen shows at once.
 */
export interface ApiErrorBody {
  error: string;
  code: string;
  fields?: FieldProblem[];
  state?: GameReply;
}

export interface AdminSessionInfo {
  ok: true;
  expiresAt: string;
}

export type GameStatus = 'draft' | 'submitted' | 'returned' | 'approved';

export interface GameQuestion {
  id: string;
  position: number;
  question: string;
  options: string[];
  /** Admin responses only: participant responses never carry it (rule 10). */
  correct_index: number;
}

export interface Game {
  id: string;
  title: string;
  description: string;
  status: GameStatus;
  actions1: string[];
  actions2: string[];
  payoffs: PayoffRow[];
  /** Shekels per point, decimal text. */
  conversion: string;
  instructions: string;
  show_table: boolean;
  review_note: string | null;
  is_example: boolean;
  submitted_at: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  questions: GameQuestion[];
  /** Experiments opened from this game. */
  experiment_count: number;
}

/**
 * What the editor sends to create or save a game. The engine's validateGame checks it on both
 * sides; an empty payoff cell is sent as null so that it is reported, not read as 0.
 */
export interface GameInput {
  title: string;
  description: string;
  actions1: string[];
  actions2: string[];
  payoffs: Array<{ a1: number; a2: number; p1: number | null; p2: number | null }>;
  conversion: string;
  instructions: string;
  show_table: boolean;
  questions: Array<{ question: string; options: string[]; correct_index: number }>;
}

export type ExperimentMode = 'reactive' | 'single';
export type ExperimentStatus = 'planned' | 'active' | 'closed';

export interface ExperimentWindow {
  id: string;
  /** 0-2. Kept once someone has joined the window (Q6). */
  window_index: number;
  join_opens_at: string;
  join_closes_at: string;
  session_ends_at: string;
  participant_count: number;
}

export interface Experiment {
  id: string;
  title: string;
  game_id: string;
  game_title: string;
  learning_interactions: number;
  decision_seconds: number;
  mode: ExperimentMode;
  /** Shekels per point, decimal text. */
  conversion: string;
  identifier_label: string;
  participant_cap: number;
  status: ExperimentStatus;
  created_at: string;
  updated_at: string;
  /** Once above 0, the game, mode, decision time, learning interactions and conversion are frozen (Q6). */
  participant_count: number;
  /** In window_index order. */
  windows: ExperimentWindow[];
}

export interface ExperimentWindowInput {
  /** An existing window's id; omitted for a new window. */
  id?: string;
  join_opens_at: string;
  join_closes_at: string;
  /** Defaults to join_closes_at + 60 minutes (Q9). */
  session_ends_at?: string;
}

export interface ExperimentInput {
  title: string;
  game_id: string;
  learning_interactions: number;
  decision_seconds: number;
  mode: ExperimentMode;
  conversion: string;
  identifier_label: string;
  participant_cap: number;
  windows: ExperimentWindowInput[];
}

// Participant area (stage 3). Every participant reply carries serverNow, the server's time.

export type ParticipantStatus = 'entering' | 'waiting' | 'playing' | 'done' | 'excluded' | 'dropped';

/** excluded_reason for an excluded participant, drop_reason for a dropped one. */
export type ParticipantReason = 'quiz_failed' | 'missed_both_chances' | 'no_heartbeat' | 'turn_not_seen' | 'left_while_waiting';

export interface JoinWindowInfo {
  /** 0 to 2; screens show it plus one. */
  index: number;
  joinOpensAt: string;
  joinClosesAt: string;
  sessionEndsAt: string;
}

/** What the join page shows before anyone has joined: no participant and no game details. */
export interface PublicExperimentInfo {
  id: string;
  title: string;
  gameTitle: string;
  identifierLabel: string;
}

/** GET /api/participant/experiments/:id */
export interface PublicExperiment {
  serverNow: string;
  experiment: PublicExperimentInfo;
  /**
   * open: the identifier form. full: rule 16's message (Q14). upcoming: before the first window or
   * between windows, with nextWindow. over: after the last window. closed: the researcher closed it.
   */
  joinState: 'open' | 'full' | 'upcoming' | 'over' | 'closed';
  openWindow: JoinWindowInfo | null;
  nextWindow: JoinWindowInfo | null;
}

/** The game as a participant sees it: no correct answers (rule 10), nothing from the review. */
export interface ParticipantGame {
  title: string;
  actions1: string[];
  actions2: string[];
  payoffs: PayoffRow[];
  instructions: string;
  show_table: boolean;
  questions: Array<{ question: string; options: string[] }>;
}

/** Where a participant stands; the lobby sends this on every poll. */
export interface ParticipantProgress {
  serverNow: string;
  status: ParticipantStatus;
  reason: ParticipantReason | null;
  /** Comprehension attempts so far: 0 or 1 while entering. */
  quizAttempts: number;
  completedInteractions: number;
  /** learning_interactions + 1 */
  totalInteractions: number;
  /** While playing: the interaction, with the participant's own number and test flag (rule 8). */
  interaction: { id: string; number: number; isTest: boolean } | null;
  /**
   * Once done (rule 11): the amount, and the paid interaction by the participant's own number and
   * test flag (rule 8), for the final screen, with what the participant saw on its result screen:
   * both final actions, their own points, and the experiment's shekels per point.
   */
  payment: {
    amount: string;
    interactionNumber: number;
    isTest: boolean;
    myAction: string;
    otherAction: string;
    points: string;
    conversion: string;
  } | null;
}

/** GET /api/participant/session, and inside the join and quiz replies. */
export interface ParticipantSession extends ParticipantProgress {
  experiment: PublicExperimentInfo;
  /** The first and last two characters, or the first one for 5 characters or fewer (Q7). */
  maskedIdentifier: string;
  game: ParticipantGame;
}

/** POST /api/participant/join (201) */
export interface JoinReply {
  token: string;
  session: ParticipantSession;
}

/** POST /api/participant/quiz: only whether it passed, never which answers were right (rule 10). */
export interface QuizReply {
  passed: boolean;
  attempt: number;
  excluded: boolean;
  session: ParticipantSession;
}

/** POST /api/participant/lobby */
export interface LobbyReply extends ParticipantProgress {
  /** Live participants waiting in this experiment, the caller included; null when not counted. */
  pooled: number | null;
}

// Live play (stage 4).

/**
 * POST /api/participant/action. interactionId is the interaction the click was made on: one that is
 * no longer the caller's current interaction gets 409 ended (port map, "gameAction"). version is the
 * view's version (change and keep); chance is 2 when the view showed myDecision.secondChance.
 */
export type ActionBody =
  | { interactionId: string; kind: 'initial'; actionIndex: number; chance: 1 | 2 }
  | { interactionId: string; kind: 'change'; actionIndex: number; version: number }
  | { interactionId: string; kind: 'keep'; version: number };

/**
 * POST /api/participant/state and /api/participant/action: the caller's own progress, with their
 * own status and reason (a dropped or excluded player learns it here), and the view of their
 * current or last interaction (src/engine/view.ts). serverNow is the time the view was built.
 */
export interface GameReply extends ParticipantProgress {
  view: PlayerView;
}

/** GET /api/sweep, the cron call: what one pass over every experiment did. */
export interface SweepReply {
  /** Experiments with interactions in progress or participants waiting. */
  experiments: number;
  /** Those this call swept; the others were swept by a request in the last 15 seconds. */
  swept: number;
  /** Interactions a due limit changed. */
  interactions: number;
  /** Waiting participants dropped by rule 9. */
  dropped: number;
}

/** POST /api/admin/experiments/:id/participants/release (Q23) */
export interface ReleaseReply {
  released: { identifier: string };
}

/** A participation window's state at the monitor's serverNow. */
export type WindowState = 'upcoming' | 'joining' | 'session' | 'ended';

export interface MonitorWindow {
  window_index: number;
  /** upcoming before join_opens_at; joining until join_closes_at; session until session_ends_at; then ended. */
  state: WindowState;
  join_opens_at: string;
  join_closes_at: string;
  session_ends_at: string;
  participant_count: number;
}

/** One side of an interaction in progress, with their own number and flag (rule 8). */
export interface MonitorPlayer {
  identifier: string;
  interaction_number: number;
  is_test: boolean;
  /** Their last heartbeat in this interaction, or null before their first call. */
  last_seen_at: string | null;
}

export interface MonitorInteraction {
  id: string;
  mode: ExperimentMode;
  /** initial: the simultaneous choice; turn: reactive turns. */
  phase: 'initial' | 'turn';
  /** The turn holder in the turn phase, else null. */
  current_turn: 1 | 2 | null;
  change_count: number;
  started_at: string;
  participant1: MonitorPlayer;
  participant2: MonitorPlayer;
}

/** A participant who joined and has not passed the comprehension check (Q23, Q38). */
export interface MonitorEntering {
  identifier: string;
  window_index: number;
  joined_at: string;
  last_seen_at: string | null;
  quiz_attempts: number;
  /** Q23: releasable only without a quiz attempt. */
  releasable: boolean;
}

/** GET /api/admin/experiments/:id/status: the live monitor, after the lazy sweep. */
export interface ExperimentMonitor {
  serverNow: string;
  /** The last sweep's claim time, or null if none has run. */
  swept_at: string | null;
  participants: Record<ParticipantStatus, number> & { total: number };
  /** Excluded and dropped participants by reason code. */
  reasons: Record<ParticipantReason, number>;
  /** Participants with a heartbeat in the last 30 seconds (rule 8). */
  live: number;
  /** Q14: participants counted toward the cap (rule 16) against the experiment's cap. */
  cap: { used: number; limit: number };
  interactions: { in_progress: number; completed: number; incomplete: number };
  /** Interactions in progress, oldest first. */
  active: MonitorInteraction[];
  windows: MonitorWindow[];
  /** Oldest first. */
  entering: MonitorEntering[];
}
