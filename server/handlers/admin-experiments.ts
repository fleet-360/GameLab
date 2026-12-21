/**
 * Experiments and their participation windows (docs/port-map.md, "adminExperiments"). Only an
 * approved game opens an experiment. Once a participant has joined, the game, mode, decision time,
 * learning interactions and conversion rate are frozen, and a window with participants keeps its
 * index and cannot be removed (Q6). Saving never changes the status (Q6).
 */
import { z } from 'zod';
import {
  MAX_DECISION_SECONDS,
  MAX_LEARNING_INTERACTIONS,
  MIN_DECISION_SECONDS,
  MIN_LEARNING_INTERACTIONS,
  validateConversion,
} from '../../src/engine/index.js';
import type {
  Experiment,
  ExperimentMode,
  ExperimentStatus,
  ExperimentWindow,
  FieldProblem,
} from '../../src/lib/api-types.js';
import type { Queryable, Tx } from '../db/index.js';
import { lockExperiment } from '../participants.js';
import { BAD_ID, failure, idSchema, invalid, iso, parseBody, pathId } from './admin-common.js';
import type { AdminHandler, HandlerResult } from './types.js';

/** At most three windows (db/migrations/0002_experiments.sql). */
export const MAX_WINDOWS = 3;
/** Q9: a window's session ends this long after its join period closes, unless the researcher sets it. */
export const DEFAULT_SESSION_MINUTES = 60;
/** Rule 16's default cap, and the highest cap the form accepts (Q34). */
export const DEFAULT_PARTICIPANT_CAP = 60;
export const MIN_PARTICIPANT_CAP = 2;
export const MAX_PARTICIPANT_CAP = 1000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_IDENTIFIER_LABEL_LENGTH = 100;

const TEXT = {
  title: 'יש להזין שם לניסוי.',
  titleLong: `שם הניסוי יכול להכיל עד ${MAX_TITLE_LENGTH} תווים.`,
  game: 'יש לבחור משחק מאושר.',
  learning: `מספר אינטראקציות הלמידה צריך להיות מספר שלם בין ${MIN_LEARNING_INTERACTIONS} ל-${MAX_LEARNING_INTERACTIONS}.`,
  decision: `זמן ההחלטה צריך להיות מספר שלם של שניות בין ${MIN_DECISION_SECONDS} ל-${MAX_DECISION_SECONDS}.`,
  mode: 'יש לבחור אופן משחק.',
  label: 'יש להזין את שם שדה המזהה.',
  labelLong: `שם שדה המזהה יכול להכיל עד ${MAX_IDENTIFIER_LABEL_LENGTH} תווים.`,
  cap: `מספר המשתתפים המרבי צריך להיות מספר שלם בין ${MIN_PARTICIPANT_CAP} ל-${MAX_PARTICIPANT_CAP}.`,
  windowsCount: `צריך להגדיר בין חלון השתתפות אחד ל-${MAX_WINDOWS} חלונות.`,
  time: 'יש להזין תאריך ושעה.',
  windowId: 'החלון לא נמצא בניסוי הזה.',
  windowDuplicate: 'אותו חלון הופיע פעמיים.',
  closesAfterOpens: 'סגירת ההצטרפות צריכה להיות אחרי פתיחתה.',
  sessionAfterCloses: 'סיום המפגש לא יכול להיות לפני סגירת ההצטרפות.',
  overlap: 'החלונות חופפים: חלון יכול להיפתח רק אחרי סיום המפגש של החלון שלפניו.',
  frozen: 'משתתפים כבר הצטרפו, ולכן אי אפשר לשנות את השדה הזה.',
  windowInUse: 'משתתפים כבר הצטרפו לחלון הזה, ולכן אי אפשר להסיר אותו.',
  status: 'הסטטוס צריך להיות planned, active או closed.',
} as const;

const time = z.iso.datetime({ offset: true, error: TEXT.time }).transform((text) => new Date(text));

const WindowBody = z.strictObject({
  id: idSchema.optional(),
  join_opens_at: time,
  join_closes_at: time,
  session_ends_at: time.nullish(),
});

const int = (min: number, max: number, error: string) => z.int({ error }).min(min, { error }).max(max, { error });

const ExperimentBody = z.strictObject({
  title: z.string({ error: TEXT.title }).trim().min(1, { error: TEXT.title }).max(MAX_TITLE_LENGTH, { error: TEXT.titleLong }),
  game_id: z.guid({ error: TEXT.game }).transform((id) => id.toLowerCase()),
  learning_interactions: int(MIN_LEARNING_INTERACTIONS, MAX_LEARNING_INTERACTIONS, TEXT.learning),
  decision_seconds: int(MIN_DECISION_SECONDS, MAX_DECISION_SECONDS, TEXT.decision),
  mode: z.enum(['reactive', 'single'], { error: TEXT.mode }),
  conversion: z.union([z.string(), z.number()]),
  identifier_label: z
    .string({ error: TEXT.label })
    .trim()
    .min(1, { error: TEXT.label })
    .max(MAX_IDENTIFIER_LABEL_LENGTH, { error: TEXT.labelLong }),
  participant_cap: int(MIN_PARTICIPANT_CAP, MAX_PARTICIPANT_CAP, TEXT.cap),
  windows: z.array(WindowBody).min(1, { error: TEXT.windowsCount }).max(MAX_WINDOWS, { error: TEXT.windowsCount }),
});

type ExperimentBody = z.infer<typeof ExperimentBody>;

const StatusBody = z.strictObject({ status: z.enum(['planned', 'active', 'closed'], { error: TEXT.status }) });

/** A window as it will be stored, with its place in the request for error fields. */
interface PlannedWindow {
  readonly at: number;
  readonly id: string | undefined;
  readonly opens: Date;
  readonly closes: Date;
  readonly ends: Date;
}

/** The settings frozen once a participant has joined (Q6), as the request names them. */
const FROZEN = ['game_id', 'mode', 'decision_seconds', 'learning_interactions', 'conversion'] as const;

/**
 * Checks what the schema cannot: the conversion bounds (Q28), the order inside each window, and
 * that whole windows, from join open to session end, do not overlap (Q33).
 */
function checkExperiment(body: ExperimentBody): { conversion: string; windows: PlannedWindow[] } | FieldProblem[] {
  const problems: FieldProblem[] = [];
  const conversion = validateConversion(body.conversion);
  if (!conversion.ok) problems.push(conversion.error);

  const windows = body.windows.map((w, at) => ({
    at,
    id: w.id,
    opens: w.join_opens_at,
    closes: w.join_closes_at,
    ends: w.session_ends_at ?? new Date(w.join_closes_at.getTime() + DEFAULT_SESSION_MINUTES * 60_000),
  }));
  const seen = new Set<string>();
  for (const w of windows) {
    if (w.id !== undefined) {
      if (seen.has(w.id)) problems.push({ field: `windows.${w.at}.id`, code: 'duplicate', message: TEXT.windowDuplicate });
      seen.add(w.id);
    }
    if (w.closes <= w.opens) {
      problems.push({ field: `windows.${w.at}.join_closes_at`, code: 'order', message: TEXT.closesAfterOpens });
    } else if (w.ends < w.closes) {
      problems.push({ field: `windows.${w.at}.session_ends_at`, code: 'order', message: TEXT.sessionAfterCloses });
    }
  }
  const byOpen = [...windows].sort((a, b) => a.opens.getTime() - b.opens.getTime() || a.at - b.at);
  byOpen.forEach((w, i) => {
    const previous = byOpen[i - 1];
    if (previous && w.opens < previous.ends) {
      problems.push({ field: `windows.${w.at}.join_opens_at`, code: 'overlap', message: TEXT.overlap });
    }
  });
  return problems.length > 0 || !conversion.ok ? problems : { conversion: conversion.conversion, windows };
}

interface ExperimentRow {
  id: string;
  title: string;
  game_id: string;
  game_title: string;
  learning_interactions: number;
  decision_seconds: number;
  mode: ExperimentMode;
  conversion: string;
  identifier_label: string;
  participant_cap: number;
  status: ExperimentStatus;
  created_at: Date;
  updated_at: Date;
  participant_count: number;
  windows: Array<Omit<ExperimentWindow, 'join_opens_at' | 'join_closes_at' | 'session_ends_at'> & {
    join_opens_at: string;
    join_closes_at: string;
    session_ends_at: string;
  }>;
}

// Window times are built as ISO text in UTC inside the JSON, to the millisecond.
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const EXPERIMENT_SELECT = `
  SELECT x.id, x.title, x.game_id, g.title AS game_title, x.learning_interactions, x.decision_seconds,
         x.mode, x.conversion, x.identifier_label, x.participant_cap, x.status, x.created_at, x.updated_at,
         (SELECT count(*)::int FROM participants p WHERE p.experiment_id = x.id) AS participant_count,
         coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id', w.id, 'window_index', w.window_index,
                    'join_opens_at', to_char(w.join_opens_at AT TIME ZONE 'UTC', ${ISO_UTC}),
                    'join_closes_at', to_char(w.join_closes_at AT TIME ZONE 'UTC', ${ISO_UTC}),
                    'session_ends_at', to_char(w.session_ends_at AT TIME ZONE 'UTC', ${ISO_UTC}),
                    'participant_count', (SELECT count(*)::int FROM participants p WHERE p.window_id = w.id))
                    ORDER BY w.window_index)
                   FROM participation_windows w WHERE w.experiment_id = x.id), '[]'::jsonb) AS windows
    FROM experiments x JOIN games g ON g.id = x.game_id`;

function toExperiment(row: ExperimentRow): Experiment {
  return { ...row, created_at: iso(row.created_at), updated_at: iso(row.updated_at) };
}

async function readExperiment(db: Queryable, id: string): Promise<Experiment | null> {
  const { rows } = await db.query<ExperimentRow>(`${EXPERIMENT_SELECT} WHERE x.id = $1`, [id]);
  return rows[0] ? toExperiment(rows[0]) : null;
}

async function mustReadExperiment(tx: Tx, id: string): Promise<Experiment> {
  const experiment = await readExperiment(tx, id);
  if (!experiment) throw new Error(`experiment ${id} vanished inside its own transaction`);
  return experiment;
}

const notFound = (): HandlerResult => failure(404, 'experiment_not_found');

/** Whether the game exists and is approved; the schema's trigger refuses any other (0002_experiments.sql). */
async function gameApproved(tx: Tx, gameId: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM games WHERE id = $1 AND status = 'approved' FOR SHARE`, [gameId]);
  return rows.length > 0;
}

function gameProblem(): HandlerResult {
  return invalid([{ field: 'game_id', code: 'not_approved', message: TEXT.game }]);
}

async function insertWindow(tx: Tx, experimentId: string, index: number, w: PlannedWindow): Promise<void> {
  await tx.query(
    `INSERT INTO participation_windows (id, experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
     VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6)`,
    [w.id ?? null, experimentId, index, w.opens, w.closes, w.ends],
  );
}

/** GET /api/admin/experiments: every experiment, last changed first. */
export const listExperiments: AdminHandler = async (_input, { db }) => {
  const { rows } = await db.query<ExperimentRow>(`${EXPERIMENT_SELECT} ORDER BY x.updated_at DESC, x.id`);
  return { status: 200, body: { experiments: rows.map(toExperiment) } };
};

/** GET /api/admin/experiments/:id */
export const getExperiment: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const experiment = await readExperiment(db, id);
  return experiment ? { status: 200, body: { experiment } } : notFound();
};

/** POST /api/admin/experiments: a planned experiment, with its windows numbered by opening time. */
export const createExperiment: AdminHandler = async (input, { db }) => {
  const body = parseBody(ExperimentBody, input.body);
  if (!body.ok) return body.result;
  const checked = checkExperiment(body.data);
  if (Array.isArray(checked)) return invalid(checked);
  const ids = checked.windows.flatMap((w) => (w.id === undefined ? [] : [w.at]));
  if (ids.length > 0) {
    return invalid(ids.map((at) => ({ field: `windows.${at}.id`, code: 'unknown', message: TEXT.windowId })));
  }
  const data = body.data;
  return db.transaction(async (tx) => {
    if (!(await gameApproved(tx, data.game_id))) return gameProblem();
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion,
                                identifier_label, participant_cap)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8) RETURNING id`,
      [
        data.game_id,
        data.title,
        data.learning_interactions,
        data.decision_seconds,
        data.mode,
        checked.conversion,
        data.identifier_label,
        data.participant_cap,
      ],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('INSERT ... RETURNING gave no row');
    const ordered = [...checked.windows].sort((a, b) => a.opens.getTime() - b.opens.getTime());
    for (const [index, w] of ordered.entries()) await insertWindow(tx, id, index, w);
    return { status: 201, body: { experiment: await mustReadExperiment(tx, id) } };
  });
};

interface StoredExperiment {
  game_id: string;
  mode: ExperimentMode;
  decision_seconds: number;
  learning_interactions: number;
  conversion: string;
}

interface StoredWindow {
  id: string;
  window_index: number;
  participants: number;
}

/**
 * PUT /api/admin/experiments/:id. Before anyone has joined, the windows are replaced and numbered
 * by opening time. After that (Q6): the frozen settings must stay as they are; a window with
 * participants keeps its index, its times stay editable, and it cannot be removed; an empty window
 * can be removed; a new window takes the lowest free index. The cap, title and label stay editable.
 */
export const updateExperiment: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const body = parseBody(ExperimentBody, input.body);
  if (!body.ok) return body.result;
  const checked = checkExperiment(body.data);
  if (Array.isArray(checked)) return invalid(checked);
  const data = body.data;

  return db.transaction(async (tx) => {
    // The experiment's advisory lock first, as joins and matches take it (CLAUDE.md lock order): a
    // join and this save run one after the other, so the count below sees every committed join,
    // and a window is never removed while a join into it is under way.
    await lockExperiment(tx, id);
    const locked = await tx.query<StoredExperiment>(
      `SELECT game_id, mode, decision_seconds, learning_interactions, conversion FROM experiments WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const stored = locked.rows[0];
    if (!stored) return notFound();
    const existing = await tx.query<StoredWindow>(
      `SELECT w.id, w.window_index, (SELECT count(*)::int FROM participants p WHERE p.window_id = w.id) AS participants
         FROM participation_windows w WHERE w.experiment_id = $1 ORDER BY w.window_index FOR UPDATE`,
      [id],
    );
    const windows = new Map(existing.rows.map((w) => [w.id, w]));
    const unknown = checked.windows.filter((w) => w.id !== undefined && !windows.has(w.id));
    if (unknown.length > 0) {
      return invalid(unknown.map((w) => ({ field: `windows.${w.at}.id`, code: 'unknown', message: TEXT.windowId })));
    }
    const { rows: counted } = await tx.query<{ participants: number }>(
      `SELECT count(*)::int AS participants FROM participants WHERE experiment_id = $1`,
      [id],
    );
    const joined = (counted[0]?.participants ?? 0) > 0;

    if (joined) {
      const sameConversion = await tx.query<{ same: boolean }>(`SELECT $1::numeric = $2::numeric AS same`, [
        stored.conversion,
        checked.conversion,
      ]);
      const changed = FROZEN.filter((field) =>
        field === 'conversion' ? sameConversion.rows[0]?.same !== true : stored[field] !== data[field],
      );
      if (changed.length > 0) {
        return failure(409, 'experiment_frozen', {
          fields: changed.map((field) => ({ field, code: 'frozen', message: TEXT.frozen })),
          experiment: await mustReadExperiment(tx, id),
        });
      }
      const kept = new Set(checked.windows.flatMap((w) => (w.id === undefined ? [] : [w.id])));
      const inUse = existing.rows.filter((w) => w.participants > 0 && !kept.has(w.id));
      if (inUse.length > 0) {
        return failure(409, 'window_in_use', {
          fields: inUse.map((w) => ({
            field: 'windows',
            code: 'in_use',
            message: `${TEXT.windowInUse} (חלון ${w.window_index + 1})`,
          })),
          experiment: await mustReadExperiment(tx, id),
        });
      }
    } else if (stored.game_id !== data.game_id && !(await gameApproved(tx, data.game_id))) {
      return gameProblem();
    }

    await tx.query(
      `UPDATE experiments SET game_id = $2, title = $3, learning_interactions = $4, decision_seconds = $5,
              mode = $6, conversion = $7::numeric, identifier_label = $8, participant_cap = $9
        WHERE id = $1`,
      [
        id,
        data.game_id,
        data.title,
        data.learning_interactions,
        data.decision_seconds,
        data.mode,
        joined ? stored.conversion : checked.conversion,
        data.identifier_label,
        data.participant_cap,
      ],
    );

    if (!joined) {
      // Nothing points at a window yet: replace them, numbered by opening time, keeping their ids.
      await tx.query(`DELETE FROM participation_windows WHERE experiment_id = $1`, [id]);
      const ordered = [...checked.windows].sort((a, b) => a.opens.getTime() - b.opens.getTime());
      for (const [index, w] of ordered.entries()) await insertWindow(tx, id, index, w);
    } else {
      const keep = new Set<string>();
      for (const w of checked.windows) {
        if (w.id === undefined) continue;
        keep.add(w.id);
        await tx.query(
          `UPDATE participation_windows SET join_opens_at = $2, join_closes_at = $3, session_ends_at = $4 WHERE id = $1`,
          [w.id, w.opens, w.closes, w.ends],
        );
      }
      const removed = existing.rows.filter((w) => !keep.has(w.id)).map((w) => w.id);
      for (const windowId of removed) await tx.query(`DELETE FROM participation_windows WHERE id = $1`, [windowId]);
      const taken = new Set(existing.rows.filter((w) => keep.has(w.id)).map((w) => w.window_index));
      const added = checked.windows
        .filter((w) => w.id === undefined)
        .sort((a, b) => a.opens.getTime() - b.opens.getTime());
      for (const w of added) {
        const index = [0, 1, 2].find((i) => !taken.has(i));
        if (index === undefined) throw new Error('more windows than indexes, past the schema check');
        taken.add(index);
        await insertWindow(tx, id, index, w);
      }
    }
    return { status: 200, body: { experiment: await mustReadExperiment(tx, id) } };
  });
};

/** PATCH /api/admin/experiments/:id/status: planned, active or closed, in any order (Q6). */
export const setExperimentStatus: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const body = parseBody(StatusBody, input.body);
  if (!body.ok) return body.result;
  return db.transaction(async (tx) => {
    // Under the lock joins and matches take: none that read the old status commits after this (Q6).
    await lockExperiment(tx, id);
    const { rows } = await tx.query(`UPDATE experiments SET status = $2 WHERE id = $1 RETURNING id`, [id, body.data.status]);
    if (rows.length === 0) return notFound();
    return { status: 200, body: { experiment: await mustReadExperiment(tx, id) } };
  });
};
