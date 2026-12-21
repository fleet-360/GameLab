/**
 * Games and their comprehension questions (docs/port-map.md, "adminGames"). The workflow is draft,
 * submitted, then approved or returned with a note; a returned game is edited and submitted again.
 * An approved game is read-only (the database refuses any change to it, db/migrations/0001_games.sql)
 * and is duplicated to edit. The engine validates every game (src/engine/validation.ts): save for a
 * draft, submit for approval (Q10), with one problem per field (Q28).
 */
import { z } from 'zod';
import { validateGame, type GameFields } from '../../src/engine/index.js';
import type { Game, GameQuestion, GameStatus, PayoffRow } from '../../src/lib/api-types.js';
import type { Queryable, Tx } from '../db/index.js';
import { readNow } from '../db/index.js';
import { BAD_ID, emptyBody, failure, invalid, iso, parseBody, pathId, textArray } from './admin-common.js';
import type { AdminHandler, HandlerResult } from './types.js';

/** The longest note a reviewer can return a game with. */
export const MAX_REVIEW_NOTE_LENGTH = 2000;

/** The fields the editor sends. Their values are left to validateGame, which reports each one. */
const GameBody = z.strictObject({
  title: z.unknown(),
  description: z.unknown(),
  actions1: z.unknown(),
  actions2: z.unknown(),
  payoffs: z.unknown(),
  conversion: z.unknown(),
  instructions: z.unknown(),
  show_table: z.unknown(),
  questions: z.unknown(),
});

const ReturnBody = z.strictObject({
  note: z
    .string()
    .trim()
    .min(1, { error: 'יש לכתוב הערה שמסבירה מה לתקן.' })
    .max(MAX_REVIEW_NOTE_LENGTH, { error: `ההערה יכולה להכיל עד ${MAX_REVIEW_NOTE_LENGTH} תווים.` }),
});

interface GameRow {
  id: string;
  title: string;
  description: string;
  status: GameStatus;
  actions1: string[];
  actions2: string[];
  payoffs: PayoffRow[];
  conversion: string;
  instructions: string;
  show_table: boolean;
  review_note: string | null;
  is_example: boolean;
  submitted_at: Date | null;
  approved_at: Date | null;
  created_at: Date;
  updated_at: Date;
  experiment_count: number;
  questions: GameQuestion[];
}

const GAME_SELECT = `
  SELECT g.id, g.title, g.description, g.status, g.actions1, g.actions2, g.payoffs, g.conversion,
         g.instructions, g.show_table, g.review_note, g.is_example, g.submitted_at, g.approved_at,
         g.created_at, g.updated_at,
         (SELECT count(*)::int FROM experiments e WHERE e.game_id = g.id) AS experiment_count,
         coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id', q.id, 'position', q.position, 'question', q.question,
                    'options', to_jsonb(q.options), 'correct_index', q.correct_index) ORDER BY q.position)
                   FROM comprehension_questions q WHERE q.game_id = g.id), '[]'::jsonb) AS questions
    FROM games g`;

function toGame(row: GameRow): Game {
  return {
    ...row,
    submitted_at: iso(row.submitted_at),
    approved_at: iso(row.approved_at),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function readGame(db: Queryable, id: string): Promise<Game | null> {
  const { rows } = await db.query<GameRow>(`${GAME_SELECT} WHERE g.id = $1`, [id]);
  return rows[0] ? toGame(rows[0]) : null;
}

/** A game read back inside its transaction, after a change. */
async function mustReadGame(tx: Tx, id: string): Promise<Game> {
  const game = await readGame(tx, id);
  if (!game) throw new Error(`game ${id} vanished inside its own transaction`);
  return game;
}

/** Locks the game row, so a save, a transition and a delete of one game run one at a time. */
async function lockGame(tx: Tx, id: string): Promise<{ status: GameStatus } | null> {
  const { rows } = await tx.query<{ status: GameStatus }>(`SELECT status FROM games WHERE id = $1 FOR UPDATE`, [id]);
  return rows[0] ?? null;
}

async function insertQuestions(tx: Tx, gameId: string, questions: GameFields['questions']): Promise<void> {
  if (questions.length === 0) return;
  await tx.query(
    `INSERT INTO comprehension_questions (game_id, position, question, options, correct_index)
     SELECT $1, (q.n - 1)::int, q.value->>'question',
            ${textArray(`q.value->'options'`)}, (q.value->>'correct_index')::int
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS q(value, n)`,
    [gameId, JSON.stringify(questions)],
  );
}

function gameParams(game: GameFields): (string | boolean)[] {
  return [
    game.title,
    game.description,
    JSON.stringify(game.actions1),
    JSON.stringify(game.actions2),
    JSON.stringify(game.payoffs),
    game.conversion,
    game.instructions,
    game.show_table,
  ];
}

/** The stored game as the editor would send it, for validation before a transition. */
function asInput(game: Game): GameFields {
  return {
    title: game.title,
    description: game.description,
    actions1: game.actions1,
    actions2: game.actions2,
    payoffs: game.payoffs,
    conversion: game.conversion,
    instructions: game.instructions,
    show_table: game.show_table,
    questions: game.questions.map(({ question, options, correct_index }) => ({ question, options, correct_index })),
  };
}

function wrongStatus(game: Game): HandlerResult {
  return failure(409, game.status === 'approved' ? 'game_read_only' : 'game_wrong_status', { game });
}

const notFound = (): HandlerResult => failure(404, 'game_not_found');

/** GET /api/admin/games: every game, last changed first. */
export const listGames: AdminHandler = async (_input, { db }) => {
  const { rows } = await db.query<GameRow>(`${GAME_SELECT} ORDER BY g.updated_at DESC, g.id`);
  return { status: 200, body: { games: rows.map(toGame) } };
};

/** GET /api/admin/games/:id */
export const getGame: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const game = await readGame(db, id);
  return game ? { status: 200, body: { game } } : notFound();
};

/** POST /api/admin/games: a new draft. */
export const createGame: AdminHandler = async (input, { db }) => {
  const body = parseBody(GameBody, input.body);
  if (!body.ok) return body.result;
  const checked = validateGame(body.data, 'save');
  if (!checked.ok) return invalid(checked.errors);
  const { game } = checked;
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO games (title, description, actions1, actions2, payoffs, conversion, instructions, show_table)
       VALUES ($1, $2, ${textArray('$3::jsonb')}, ${textArray('$4::jsonb')}, $5::jsonb, $6::numeric, $7, $8)
       RETURNING id`,
      gameParams(game),
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('INSERT ... RETURNING gave no row');
    await insertQuestions(tx, id, game.questions);
    return { status: 201, body: { game: await mustReadGame(tx, id) } };
  });
};

/**
 * PUT /api/admin/games/:id: saves a draft, a returned game, or a submitted one under review, which
 * stays submitted. The questions are replaced in the same transaction.
 */
export const updateGame: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const body = parseBody(GameBody, input.body);
  if (!body.ok) return body.result;
  return db.transaction(async (tx) => {
    const locked = await lockGame(tx, id);
    if (!locked) return notFound();
    if (locked.status === 'approved') return wrongStatus(await mustReadGame(tx, id));
    const checked = validateGame(body.data, 'save');
    if (!checked.ok) return invalid(checked.errors);
    await tx.query(
      `UPDATE games SET title = $2, description = $3, actions1 = ${textArray('$4::jsonb')},
              actions2 = ${textArray('$5::jsonb')}, payoffs = $6::jsonb, conversion = $7::numeric,
              instructions = $8, show_table = $9
        WHERE id = $1`,
      [id, ...gameParams(checked.game)],
    );
    await tx.query(`DELETE FROM comprehension_questions WHERE game_id = $1`, [id]);
    await insertQuestions(tx, id, checked.game.questions);
    return { status: 200, body: { game: await mustReadGame(tx, id) } };
  });
};

/** DELETE /api/admin/games/:id: any game but an approved one (which an experiment may use). */
export const deleteGame: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  return db.transaction(async (tx) => {
    const locked = await lockGame(tx, id);
    if (!locked) return notFound();
    if (locked.status === 'approved') return wrongStatus(await mustReadGame(tx, id));
    await tx.query(`DELETE FROM games WHERE id = $1`, [id]);
    return { status: 200, body: { ok: true } };
  });
};

/**
 * A transition: locks the game, checks its status, validates it for approval where asked, and
 * applies the update. Answers with the game as it is now.
 */
async function transition(
  input: Parameters<AdminHandler>[0],
  db: Parameters<AdminHandler>[1]['db'],
  from: readonly GameStatus[],
  validate: boolean,
  update: (tx: Tx, id: string, now: Date) => Promise<void>,
): Promise<HandlerResult> {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  return db.transaction(async (tx) => {
    const locked = await lockGame(tx, id);
    if (!locked) return notFound();
    const game = await mustReadGame(tx, id);
    if (!from.includes(locked.status)) return wrongStatus(game);
    if (validate) {
      const checked = validateGame(asInput(game), 'submit');
      if (!checked.ok) return invalid(checked.errors);
    }
    await update(tx, id, await readNow(tx));
    return { status: 200, body: { game: await mustReadGame(tx, id) } };
  });
}

/** POST /api/admin/games/:id/submit: a draft or a returned game, complete for approval (Q10). */
export const submitGame: AdminHandler = async (input, { db }) => {
  const body = parseBody(emptyBody, input.body);
  if (!body.ok) return body.result;
  return transition(input, db, ['draft', 'returned'], true, async (tx, id, now) => {
    // The reviewer's last note stays, so the next review can check it was addressed.
    await tx.query(`UPDATE games SET status = 'submitted', submitted_at = $2 WHERE id = $1`, [id, now]);
  });
};

/** POST /api/admin/games/:id/approve: a submitted game, validated again. From now on it is read-only. */
export const approveGame: AdminHandler = async (input, { db }) => {
  const body = parseBody(emptyBody, input.body);
  if (!body.ok) return body.result;
  return transition(input, db, ['submitted'], true, async (tx, id, now) => {
    await tx.query(`UPDATE games SET status = 'approved', approved_at = $2, review_note = NULL WHERE id = $1`, [id, now]);
  });
};

/** POST /api/admin/games/:id/return: a submitted game goes back to its author with a note. */
export const returnGame: AdminHandler = async (input, { db }) => {
  const body = parseBody(ReturnBody, input.body);
  if (!body.ok) return body.result;
  const { note } = body.data;
  return transition(input, db, ['submitted'], false, async (tx, id) => {
    await tx.query(`UPDATE games SET status = 'returned', review_note = $2 WHERE id = $1`, [id, note]);
  });
};

/** POST /api/admin/games/:id/duplicate: a new draft with the same content, to edit an approved game. */
export const duplicateGame: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (id === null) return BAD_ID;
  const body = parseBody(emptyBody, input.body);
  if (!body.ok) return body.result;
  return db.transaction(async (tx) => {
    const source = await readGame(tx, id);
    if (!source) return notFound();
    const copy = { ...asInput(source), title: `${source.title} (עותק)` };
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO games (title, description, actions1, actions2, payoffs, conversion, instructions, show_table)
       VALUES ($1, $2, ${textArray('$3::jsonb')}, ${textArray('$4::jsonb')}, $5::jsonb, $6::numeric, $7, $8)
       RETURNING id`,
      gameParams(copy),
    );
    const newId = rows[0]?.id;
    if (newId === undefined) throw new Error('INSERT ... RETURNING gave no row');
    await insertQuestions(tx, newId, copy.questions);
    return { status: 201, body: { game: await mustReadGame(tx, newId) } };
  });
};
