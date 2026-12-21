/**
 * Calls participant routes through the real pipeline (server/http.ts), holding the token as the
 * browser does. Each request opens its own Db, as a function does, so tests can run requests at
 * once. The token secret is random per test file: nothing secret is committed.
 */
import { randomBytes } from 'node:crypto';
import type { ClosableDb, Queryable } from '../../server/db/index.js';
import { handleApiRequest } from '../../server/http.js';
import type { ParticipantEnv } from '../../server/participant-auth.js';
import type { Rng } from '../../src/engine/index.js';
import type {
  ActionBody,
  FieldProblem,
  GameReply,
  JoinReply,
  JoinWindowInfo,
  LobbyReply,
  ParticipantSession,
  PublicExperiment,
  QuizReply,
} from '../../src/lib/api-types.js';

export function randomParticipantEnv(): ParticipantEnv {
  return { PARTICIPANT_TOKEN_SECRET: randomBytes(32).toString('base64url') };
}

/**
 * Every field a participant reply may carry. A test reads the ones its route sends; a missing one
 * fails the test when it is read.
 */
export type ParticipantReplyBody = JoinReply &
  QuizReply &
  LobbyReply &
  ParticipantSession &
  GameReply &
  PublicExperiment & {
    error: string;
    code: string;
    fields: FieldProblem[];
    nextWindow: JoinWindowInfo | null;
    /** A refused game action's current state. */
    state: GameReply;
  };

export interface ParticipantReply {
  status: number;
  body: ParticipantReplyBody;
  /** The body as sent, to check what it must never hold. */
  text: string;
}

export class ParticipantClient {
  token: string | null = null;

  constructor(
    readonly open: () => ClosableDb,
    readonly env: Readonly<Record<string, string | undefined>>,
    readonly rng?: Rng,
  ) {}

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<ParticipantReply> {
    const headers: Record<string, string> = { ...extra };
    if (this.token !== null) headers.authorization ??= `Bearer ${this.token}`;
    const init: RequestInit = { method, headers };
    if (method !== 'GET') {
      headers['content-type'] ??= 'application/json';
      if (body !== undefined) init.body = JSON.stringify(body);
    }
    const response = await handleApiRequest(new Request(`http://localhost${path}`, init), {
      group: 'participant',
      env: this.env,
      openDb: this.open,
      ...(this.rng ? { rng: this.rng } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? {} : JSON.parse(text)) as ParticipantReplyBody, text };
  }

  experiment(id: string): Promise<ParticipantReply> {
    return this.request('GET', `/api/participant/experiments/${id}`);
  }

  async join(experimentId: string, identifier: string): Promise<ParticipantReply> {
    const reply = await this.request('POST', '/api/participant/join', { experimentId, identifier });
    if (reply.status === 201) this.token = reply.body.token;
    return reply;
  }

  session = (): Promise<ParticipantReply> => this.request('GET', '/api/participant/session');
  quiz = (answers: unknown): Promise<ParticipantReply> => this.request('POST', '/api/participant/quiz', { answers });
  lobby = (): Promise<ParticipantReply> => this.request('POST', '/api/participant/lobby');
  state = (): Promise<ParticipantReply> => this.request('POST', '/api/participant/state');
  action = (body: ActionBody | Record<string, unknown>): Promise<ParticipantReply> =>
    this.request('POST', '/api/participant/action', body);
}

export interface ExperimentFixture {
  id: string;
  gameId: string;
  /** In window_index order. */
  windowIds: string[];
}

export interface FixtureOptions {
  cap?: number;
  learning?: number;
  mode?: 'reactive' | 'single';
  /** 30 by default. */
  decisionSeconds?: number;
  status?: 'planned' | 'active' | 'closed';
  /** [opens, closes, session ends] in minutes from now; the session ends 60 minutes after closing by default. */
  windows?: Array<readonly [number, number, number?]>;
}

/** The fixture game's questions: the correct answers are [1, 2]. */
export const FIXTURE_ANSWERS = [1, 2] as const;

/**
 * An approved game with two questions, and an experiment on it whose windows are placed around
 * the database's clock (one open now by default). Plain SQL, so it runs on PGlite and Postgres.
 */
export async function createExperimentFixture(db: Queryable, options: FixtureOptions = {}): Promise<ExperimentFixture> {
  const game = await db.query<{ id: string }>(
    `INSERT INTO games (title, actions1, actions2, payoffs, instructions)
     VALUES ('Fixture game', ARRAY['A', 'B'], ARRAY['C', 'D'], $1::jsonb, '<p>Read me</p>')
     RETURNING id`,
    [
      JSON.stringify([
        { a1: 0, a2: 0, p1: 3, p2: 3 },
        { a1: 0, a2: 1, p1: 0, p2: 5 },
        { a1: 1, a2: 0, p1: 5, p2: 0 },
        { a1: 1, a2: 1, p1: 1, p2: 1 },
      ]),
    ],
  );
  const gameId = game.rows[0]?.id ?? '';
  await db.query(
    `INSERT INTO comprehension_questions (game_id, position, question, options, correct_index)
     VALUES ($1, 0, 'First?', ARRAY['x', 'y'], 1), ($1, 1, 'Second?', ARRAY['x', 'y', 'z'], 2)`,
    [gameId],
  );
  await db.query(`UPDATE games SET status = 'approved', approved_at = now() WHERE id = $1`, [gameId]);
  const experiment = await db.query<{ id: string }>(
    `INSERT INTO experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label, participant_cap)
     VALUES ($1, 'Fixture class', $2, $4, $5, 0.5, 'קוד משתתף', $3)
     RETURNING id`,
    [gameId, options.learning ?? 2, options.cap ?? 60, options.decisionSeconds ?? 30, options.mode ?? 'reactive'],
  );
  const id = experiment.rows[0]?.id ?? '';
  if (options.status && options.status !== 'planned') {
    await db.query('UPDATE experiments SET status = $2 WHERE id = $1', [id, options.status]);
  }
  const windowIds: string[] = [];
  for (const [index, [opens, closes, ends]] of (options.windows ?? [[-1, 14]]).entries()) {
    const window = await db.query<{ id: string }>(
      `INSERT INTO participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
       VALUES ($1, $2, now() + make_interval(mins => $3::int), now() + make_interval(mins => $4::int),
               now() + make_interval(mins => $5::int))
       RETURNING id`,
      [id, index, opens, closes, ends ?? closes + 60],
    );
    windowIds.push(window.rows[0]?.id ?? '');
  }
  return { id, gameId, windowIds };
}

/**
 * Moves every time of an interaction back by `seconds`, as if they had passed: how tests reach the
 * deadlines and the 40 s and 45 s limits without waiting. Events keep their times.
 */
export async function rewindInteraction(db: Queryable, interactionId: string, seconds: number): Promise<void> {
  const side = ['opened_at', 'seen_at', 'deadline', 'last_seen_at'];
  const columns = ['started_at', ...side.map((c) => `p1_${c}`), ...side.map((c) => `p2_${c}`)];
  const sets = columns.map((c) => `${c} = ${c} - make_interval(secs => $2::int)`).join(', ');
  await db.query(`UPDATE interactions SET ${sets} WHERE id = $1`, [interactionId, seconds]);
}
