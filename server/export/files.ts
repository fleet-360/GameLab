/**
 * The three export files (CLAUDE.md, "Export columns"; port map, "## CSV export"): their columns
 * in order, where each comes from, and the keyset-paged queries that stream them. Each page is its
 * own query, so no transaction stays open while the client reads. Pages follow a fixed order on
 * columns that never change once a row exists (participants by created_at, then id; interactions
 * by started_at, then id; events by their interaction's started_at, interaction id and sequence),
 * so every row that existed when the download started appears exactly once, and rows added during
 * the download appear when their place comes after the page being read.
 */
import type { Queryable } from '../db/index.js';
import { BOM, headerLine, rowLine, type Column } from './csv.js';

export const EXPORT_FILES = ['participants.csv', 'interactions.csv', 'events.csv'] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];

export function isExportFile(value: string): value is ExportFile {
  return (EXPORT_FILES as readonly string[]).includes(value);
}

/** Rows per page: small enough to keep each query short, large enough to keep round trips few. */
export const PAGE_ROWS = 1000;

/** Every query returns the keyset of its row: the time as Postgres text (microseconds kept), then the ids. */
interface Keyed {
  cursor_at: string;
}

interface ParticipantRow extends Keyed {
  id: string;
  experiment_id: string;
  experiment_title: string;
  identifier: string;
  window_index: number;
  quiz_attempts: number;
  quiz_passed: boolean;
  status: string;
  completed_interactions: number;
  payment_interaction_id: string | null;
  payment_amount: string | null;
  excluded_reason: string | null;
  reason: string | null;
  last_seen_at: Date | null;
  created_at: Date;
  game_id: string;
  game_title: string;
}

export const PARTICIPANT_COLUMNS: readonly Column<ParticipantRow>[] = [
  { name: 'participant_id', kind: 'code', get: (r) => r.id },
  { name: 'experiment_id', kind: 'code', get: (r) => r.experiment_id },
  { name: 'experiment_title', kind: 'text', get: (r) => r.experiment_title },
  { name: 'identifier', kind: 'text', get: (r) => r.identifier },
  { name: 'window_index', kind: 'int', get: (r) => r.window_index },
  { name: 'quiz_attempts', kind: 'int', get: (r) => r.quiz_attempts },
  { name: 'quiz_passed', kind: 'bool', get: (r) => r.quiz_passed },
  { name: 'status', kind: 'code', get: (r) => r.status },
  { name: 'completed_interactions', kind: 'int', get: (r) => r.completed_interactions },
  { name: 'payment_interaction_id', kind: 'code', get: (r) => r.payment_interaction_id },
  { name: 'payment_amount', kind: 'decimal', get: (r) => r.payment_amount },
  { name: 'excluded_reason', kind: 'code', get: (r) => r.excluded_reason },
  { name: 'reason', kind: 'code', get: (r) => r.reason },
  { name: 'last_seen_at', kind: 'time', get: (r) => r.last_seen_at },
  { name: 'created_date', kind: 'time', get: (r) => r.created_at },
  // Spec section 13: the game's identifier in the data, last in every file (Q42).
  { name: 'game_id', kind: 'code', get: (r) => r.game_id },
  { name: 'game_title', kind: 'text', get: (r) => r.game_title },
];

const PARTICIPANTS_SQL = `
  SELECT p.id, p.experiment_id, x.title AS experiment_title, p.identifier, w.window_index,
         (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id) AS quiz_attempts,
         coalesce((SELECT bool_or(a.passed) FROM comprehension_attempts a WHERE a.participant_id = p.id), false)
           AS quiz_passed,
         p.status, p.completed_interactions, p.payment_interaction_id, p.payment_amount, p.excluded_reason,
         coalesce(p.excluded_reason, p.drop_reason) AS reason, p.last_seen_at, p.created_at,
         g.id AS game_id, g.title AS game_title,
         p.created_at::text AS cursor_at
    FROM participants p
    JOIN experiments x ON x.id = p.experiment_id
    JOIN games g ON g.id = x.game_id
    JOIN participation_windows w ON w.id = p.window_id
   WHERE p.experiment_id = $1
     AND ($2::timestamptz IS NULL OR (p.created_at, p.id) > ($2::timestamptz, $3::uuid))
   ORDER BY p.created_at, p.id
   LIMIT $4`;

interface InteractionRow extends Keyed {
  id: string;
  experiment_id: string;
  interaction_number: number;
  is_test: boolean;
  status: string;
  mode: string;
  window_index: number;
  participant1_id: string;
  participant1_identifier: string;
  participant2_id: string;
  participant2_identifier: string;
  pair_id: string;
  first_mover: number | null;
  initial_action1_index: number | null;
  initial_action1: string | null;
  initial_action2_index: number | null;
  initial_action2: string | null;
  final_action1_index: number | null;
  final_action1: string | null;
  final_action2_index: number | null;
  final_action2: string | null;
  final_payoff1: string | null;
  final_payoff2: string | null;
  change_count: number;
  started_at: Date;
  ended_at: Date | null;
  end_reason: string | null;
  participant1_interaction_number: number;
  participant1_is_test: boolean;
  participant2_interaction_number: number;
  participant2_is_test: boolean;
  game_id: string;
  game_title: string;
}

export const INTERACTION_EXPORT_COLUMNS: readonly Column<InteractionRow>[] = [
  { name: 'interaction_id', kind: 'code', get: (r) => r.id },
  { name: 'experiment_id', kind: 'code', get: (r) => r.experiment_id },
  { name: 'interaction_number', kind: 'int', get: (r) => r.interaction_number },
  { name: 'is_test', kind: 'test_flag', get: (r) => r.is_test },
  { name: 'status', kind: 'code', get: (r) => r.status },
  { name: 'mode', kind: 'code', get: (r) => r.mode },
  { name: 'window_index', kind: 'int', get: (r) => r.window_index },
  { name: 'participant1_id', kind: 'code', get: (r) => r.participant1_id },
  { name: 'participant1_identifier', kind: 'text', get: (r) => r.participant1_identifier },
  { name: 'participant2_id', kind: 'code', get: (r) => r.participant2_id },
  { name: 'participant2_identifier', kind: 'text', get: (r) => r.participant2_identifier },
  { name: 'pair_id', kind: 'code', get: (r) => r.pair_id },
  { name: 'first_mover', kind: 'int', get: (r) => r.first_mover },
  { name: 'initial_action1_index', kind: 'int', get: (r) => r.initial_action1_index },
  { name: 'initial_action1', kind: 'text', get: (r) => r.initial_action1 },
  { name: 'initial_action2_index', kind: 'int', get: (r) => r.initial_action2_index },
  { name: 'initial_action2', kind: 'text', get: (r) => r.initial_action2 },
  { name: 'final_action1_index', kind: 'int', get: (r) => r.final_action1_index },
  { name: 'final_action1', kind: 'text', get: (r) => r.final_action1 },
  { name: 'final_action2_index', kind: 'int', get: (r) => r.final_action2_index },
  { name: 'final_action2', kind: 'text', get: (r) => r.final_action2 },
  { name: 'final_payoff1', kind: 'decimal', get: (r) => r.final_payoff1 },
  { name: 'final_payoff2', kind: 'decimal', get: (r) => r.final_payoff2 },
  { name: 'change_count', kind: 'int', get: (r) => r.change_count },
  { name: 'started_at', kind: 'time', get: (r) => r.started_at },
  { name: 'ended_at', kind: 'time', get: (r) => r.ended_at },
  { name: 'end_reason', kind: 'code', get: (r) => r.end_reason },
  { name: 'participant1_interaction_number', kind: 'int', get: (r) => r.participant1_interaction_number },
  { name: 'participant1_is_test', kind: 'test_flag', get: (r) => r.participant1_is_test },
  { name: 'participant2_interaction_number', kind: 'int', get: (r) => r.participant2_interaction_number },
  { name: 'participant2_is_test', kind: 'test_flag', get: (r) => r.participant2_is_test },
  { name: 'game_id', kind: 'code', get: (r) => r.game_id },
  { name: 'game_title', kind: 'text', get: (r) => r.game_title },
];

// Action labels come from the experiment's approved game, which cannot change (CLAUDE.md,
// "Database at a glance"); Postgres arrays are 1-based.
const INTERACTIONS_SQL = `
  SELECT i.id, i.experiment_id, i.interaction_number, i.is_test, i.status, i.mode, w.window_index,
         i.participant1_id, p1.identifier AS participant1_identifier,
         i.participant2_id, p2.identifier AS participant2_identifier,
         i.pair_id, i.first_mover,
         i.initial_action1_index, g.actions1[i.initial_action1_index + 1] AS initial_action1,
         i.initial_action2_index, g.actions2[i.initial_action2_index + 1] AS initial_action2,
         i.final_action1_index, g.actions1[i.final_action1_index + 1] AS final_action1,
         i.final_action2_index, g.actions2[i.final_action2_index + 1] AS final_action2,
         i.final_payoff1, i.final_payoff2, i.change_count, i.started_at, i.ended_at, i.end_reason,
         i.participant1_interaction_number, i.participant1_is_test,
         i.participant2_interaction_number, i.participant2_is_test,
         g.id AS game_id, g.title AS game_title,
         i.started_at::text AS cursor_at
    FROM interactions i
    JOIN experiments x ON x.id = i.experiment_id
    JOIN games g ON g.id = x.game_id
    JOIN participants p1 ON p1.id = i.participant1_id
    JOIN participants p2 ON p2.id = i.participant2_id
    JOIN participation_windows w ON w.id = p1.window_id
   WHERE i.experiment_id = $1
     AND ($2::timestamptz IS NULL OR (i.started_at, i.id) > ($2::timestamptz, $3::uuid))
   ORDER BY i.started_at, i.id
   LIMIT $4`;

interface EventRow extends Keyed {
  id: string;
  interaction_id: string;
  interaction_number: number;
  experiment_id: string;
  participant_id: string | null;
  participant_identifier: string | null;
  event_type: string;
  action_index: number | null;
  action_label: string | null;
  is_timeout: boolean;
  seen_at: Date | null;
  decision_ms: number | null;
  sequence: number;
  occurred_at: Date;
  participant_interaction_number: number | null;
  participant_is_test: boolean | null;
  game_id: string;
  game_title: string;
}

export const EVENT_EXPORT_COLUMNS: readonly Column<EventRow>[] = [
  { name: 'event_id', kind: 'code', get: (r) => r.id },
  { name: 'interaction_id', kind: 'code', get: (r) => r.interaction_id },
  { name: 'interaction_number', kind: 'int', get: (r) => r.interaction_number },
  { name: 'experiment_id', kind: 'code', get: (r) => r.experiment_id },
  { name: 'participant_id', kind: 'code', get: (r) => r.participant_id },
  { name: 'participant_identifier', kind: 'text', get: (r) => r.participant_identifier },
  { name: 'event_type', kind: 'code', get: (r) => r.event_type },
  { name: 'action_index', kind: 'int', get: (r) => r.action_index },
  { name: 'action_label', kind: 'text', get: (r) => r.action_label },
  { name: 'is_timeout', kind: 'bool', get: (r) => r.is_timeout },
  { name: 'seen_at', kind: 'time', get: (r) => r.seen_at },
  { name: 'decision_ms', kind: 'int', get: (r) => r.decision_ms },
  { name: 'sequence', kind: 'int', get: (r) => r.sequence },
  { name: 'timestamp', kind: 'time', get: (r) => r.occurred_at },
  { name: 'participant_interaction_number', kind: 'int', get: (r) => r.participant_interaction_number },
  { name: 'participant_is_test', kind: 'test_flag', get: (r) => r.participant_is_test },
  { name: 'game_id', kind: 'code', get: (r) => r.game_id },
  { name: 'game_title', kind: 'text', get: (r) => r.game_title },
];

const EVENTS_SQL = `
  SELECT e.id, e.interaction_id, i.interaction_number, e.experiment_id, e.participant_id,
         p.identifier AS participant_identifier, e.event_type, e.action_index,
         CASE WHEN e.participant_id = i.participant1_id THEN g.actions1[e.action_index + 1]
              WHEN e.participant_id = i.participant2_id THEN g.actions2[e.action_index + 1] END AS action_label,
         e.is_timeout, e.seen_at, e.decision_ms, e.sequence, e.occurred_at,
         CASE WHEN e.participant_id = i.participant1_id THEN i.participant1_interaction_number
              WHEN e.participant_id = i.participant2_id THEN i.participant2_interaction_number END
           AS participant_interaction_number,
         CASE WHEN e.participant_id = i.participant1_id THEN i.participant1_is_test
              WHEN e.participant_id = i.participant2_id THEN i.participant2_is_test END AS participant_is_test,
         g.id AS game_id, g.title AS game_title,
         i.started_at::text AS cursor_at
    FROM events e
    JOIN interactions i ON i.id = e.interaction_id
    JOIN experiments x ON x.id = e.experiment_id
    JOIN games g ON g.id = x.game_id
    LEFT JOIN participants p ON p.id = e.participant_id
   WHERE e.experiment_id = $1
     AND ($2::timestamptz IS NULL
          OR (i.started_at, i.id, e.sequence) > ($2::timestamptz, $3::uuid, $4::int))
   ORDER BY i.started_at, i.id, e.sequence
   LIMIT $5`;

interface FileSpec<R extends Keyed> {
  readonly columns: readonly Column<R>[];
  readonly page: (q: Queryable, experimentId: string, after: R | null, limit: number) => Promise<R[]>;
}

const SPECS: { readonly [F in ExportFile]: FileSpec<Keyed> } = {
  'participants.csv': {
    columns: PARTICIPANT_COLUMNS as readonly Column<Keyed>[],
    page: async (q, experimentId, after, limit) => {
      const last = after as ParticipantRow | null;
      return (await q.query<ParticipantRow>(PARTICIPANTS_SQL, [experimentId, last?.cursor_at ?? null, last?.id ?? null, limit])).rows;
    },
  },
  'interactions.csv': {
    columns: INTERACTION_EXPORT_COLUMNS as readonly Column<Keyed>[],
    page: async (q, experimentId, after, limit) => {
      const last = after as InteractionRow | null;
      return (await q.query<InteractionRow>(INTERACTIONS_SQL, [experimentId, last?.cursor_at ?? null, last?.id ?? null, limit])).rows;
    },
  },
  'events.csv': {
    columns: EVENT_EXPORT_COLUMNS as readonly Column<Keyed>[],
    page: async (q, experimentId, after, limit) => {
      const last = after as EventRow | null;
      return (
        await q.query<EventRow>(EVENTS_SQL, [
          experimentId,
          last?.cursor_at ?? null,
          last?.interaction_id ?? null,
          last?.sequence ?? null,
          limit,
        ])
      ).rows;
    },
  },
};

/** The column names of a file, in order. */
export function exportColumns(file: ExportFile): string[] {
  return SPECS[file].columns.map((column) => column.name);
}

/**
 * The file as text chunks: the BOM and the header first, then one chunk per page of rows. Nothing
 * is read until the first chunk is asked for.
 */
export async function* exportChunks(
  q: Queryable,
  file: ExportFile,
  experimentId: string,
  pageRows: number = PAGE_ROWS,
): AsyncGenerator<string> {
  const spec = SPECS[file];
  yield BOM + headerLine(spec.columns);
  let after: Keyed | null = null;
  for (;;) {
    const rows = await spec.page(q, experimentId, after, pageRows);
    if (rows.length === 0) return;
    yield rows.map((row) => rowLine(spec.columns, row)).join('');
    if (rows.length < pageRows) return;
    after = rows[rows.length - 1] as Keyed;
  }
}
