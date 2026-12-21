/**
 * Request and response bodies of the API. The client (src/lib/api.ts) and the server handlers both
 * use these types; server/ may import them, src/ never imports server/ (docs/port-map.md,
 * "src/lib/api.ts"). Field names follow the schema (db/migrations); times are ISO 8601 in UTC.
 */
import type { PayoffRow } from '../engine/types.js';

export type { PayoffRow };

/** One problem with a field of a request body. field is a dotted path, such as "windows.1.join_opens_at". */
export interface FieldProblem {
  field: string;
  code: string;
  /** Hebrew, shown next to the field. */
  message: string;
}

/** Every error response: { error, code }, plus the failing fields for 400 invalid_input. */
export interface ApiErrorBody {
  error: string;
  code: string;
  fields?: FieldProblem[];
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
