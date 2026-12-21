// Participant entry and matching through the real pipeline, on PGlite (stage 3): the join page,
// join (rules 12 and 16, Q14, Q15, Q24), the token (Q7), the session, the comprehension check
// (rule 10, Q18), the lobby (rules 8 and 9, Q3, Q21, Q30), the waiting sweep and Q23's release.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgliteDb } from '../server/db/pglite.js';
import { participantToken } from '../server/participant-auth.js';
import { maskIdentifier } from '../server/participants.js';
import { routes } from '../server/routes.js';
import { cryptoRng } from '../server/random.js';
import { claimSweep, sweepExperiment } from '../server/sweep.js';
import type { Rng } from '../src/engine/index.js';
import { AdminClient, randomAdminEnv } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';
import {
  createExperimentFixture,
  FIXTURE_ANSWERS,
  ParticipantClient,
  randomParticipantEnv,
  type ExperimentFixture,
  type FixtureOptions,
} from './helpers/participant.js';

let t: TestDb;
const env = randomParticipantEnv();
const open = () => pgliteDb(t.pg);
const client = (rng?: Rng) => new ParticipantClient(open, env, rng);
const char = (codePoint: number): string => String.fromCodePoint(codePoint);
const PASS = [...FIXTURE_ANSWERS];
const FAIL = [0, 2];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const fixture = (options?: FixtureOptions) => createExperimentFixture(t.db, options);

async function rows<R>(sql: string, params: Array<string | number | null> = []): Promise<R[]> {
  return (await t.db.query<R>(sql, params)).rows;
}

async function participantRow(experimentId: string, identifier: string) {
  const [row] = await rows<{
    id: string;
    status: string;
    window_id: string;
    last_seen_at: Date | null;
    last_partner_id: string | null;
    last_interaction_id: string | null;
    drop_reason: string | null;
    excluded_reason: string | null;
  }>('SELECT * FROM participants WHERE experiment_id = $1 AND identifier = $2', [experimentId, identifier]);
  if (!row) throw new Error(`no participant ${identifier}`);
  return row;
}

/** Moves a participant's heartbeat back by `seconds`. */
async function silence(experimentId: string, identifier: string, seconds: number): Promise<void> {
  await t.db.query(
    `UPDATE participants SET last_seen_at = now() - make_interval(secs => $3::int) WHERE experiment_id = $1 AND identifier = $2`,
    [experimentId, identifier, seconds],
  );
}

/** A participant who joined and passed the quiz. */
async function waiting(x: ExperimentFixture, identifier: string, rng?: Rng): Promise<ParticipantClient> {
  const p = client(rng);
  expect((await p.join(x.id, identifier)).status).toBe(201);
  expect((await p.quiz(PASS)).body.passed).toBe(true);
  return p;
}

describe('every participant route but the join page and the join checks the token on the server', () => {
  const tokenRoutes = routes.filter((route) => route.group === 'participant' && route.auth === 'participant');

  it('covers the session, quiz, lobby, state and action, and every participant route needs the secret', () => {
    expect(tokenRoutes.map((route) => route.path).sort()).toEqual([
      '/api/participant/action',
      '/api/participant/lobby',
      '/api/participant/quiz',
      '/api/participant/session',
      '/api/participant/state',
    ]);
    for (const route of routes.filter((r) => r.group === 'participant')) expect(route.env).toContain('PARTICIPANT_TOKEN_SECRET');
  });

  it.each(tokenRoutes.map((route) => [route.method, route.path]))('%s %s answers 401 without a token, whatever the body', async (method, path) => {
    const reply = await client().request(method, path, undefined, { 'content-type': 'text/plain' });
    expect(reply.status).toBe(401);
    expect(reply.body).toEqual({ error: expect.any(String) as string, code: 'token_invalid' });
  });
});

describe('the join page (GET /api/participant/experiments/:id)', () => {
  it('shows the open window and what the form needs, and nothing about the game', async () => {
    const x = await fixture();
    const reply = await client().experiment(x.id);
    expect(reply.status).toBe(200);
    expect(reply.body.joinState).toBe('open');
    expect(reply.body.experiment).toEqual({ id: x.id, title: 'Fixture class', gameTitle: 'Fixture game', identifierLabel: 'קוד משתתף' });
    expect(reply.body.openWindow?.index).toBe(0);
    expect(reply.body.nextWindow).toBeNull();
    expect(Date.parse(reply.body.serverNow)).toBeGreaterThan(0);
    expect(reply.text).not.toMatch(/correct|First\?|payoffs/);
  });

  it('before the first window, between windows and after the last', async () => {
    const before = await client().experiment((await fixture({ windows: [[10, 20], [200, 210]] })).id);
    expect([before.body.joinState, before.body.openWindow, before.body.nextWindow?.index]).toEqual(['upcoming', null, 0]);
    const between = await client().experiment((await fixture({ windows: [[-300, -290, -280], [10, 20]] })).id);
    expect([between.body.joinState, between.body.nextWindow?.index]).toEqual(['upcoming', 1]);
    const after = await client().experiment((await fixture({ windows: [[-300, -290, -280]] })).id);
    expect([after.body.joinState, after.body.nextWindow]).toEqual(['over', null]);
  });

  it('a closed experiment is closed, even inside a window; planned and active are open (Q15)', async () => {
    expect((await client().experiment((await fixture({ status: 'closed' })).id)).body.joinState).toBe('closed');
    expect((await client().experiment((await fixture({ status: 'active' })).id)).body.joinState).toBe('open');
    expect((await client().experiment((await fixture({ status: 'planned' })).id)).body.joinState).toBe('open');
  });

  it('is full once the cap is reached (rule 16)', async () => {
    const x = await fixture({ cap: 2 });
    await client().join(x.id, 'one');
    expect((await client().experiment(x.id)).body.joinState).toBe('open');
    await client().join(x.id, 'two');
    expect((await client().experiment(x.id)).body.joinState).toBe('full');
  });

  it('an unknown or malformed id is not found', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope', '1%27']) {
      const reply = await client().experiment(id);
      expect([reply.status, reply.body.code]).toEqual([404, 'experiment_not_found']);
    }
  });

  it('fails closed without PARTICIPANT_TOKEN_SECRET, or with a short one', async () => {
    const x = await fixture();
    for (const broken of [{}, { PARTICIPANT_TOKEN_SECRET: 'short' }]) {
      const reply = await new ParticipantClient(open, broken).experiment(x.id);
      expect([reply.status, reply.body.code]).toEqual([500, 'misconfigured']);
    }
  });
});

describe('joining (POST /api/participant/join)', () => {
  it('creates an entering participant in the open window, with a token and the session to show', async () => {
    const x = await fixture();
    const reply = await client().join(x.id, 'student-1');
    expect(reply.status).toBe(201);
    expect(reply.body.token).toMatch(/^v1\./);
    const session = reply.body.session;
    expect(session).toMatchObject({
      status: 'entering',
      reason: null,
      quizAttempts: 0,
      completedInteractions: 0,
      totalInteractions: 3,
      interaction: null,
      payment: null,
      maskedIdentifier: 'st…-1',
      experiment: { id: x.id, title: 'Fixture class', gameTitle: 'Fixture game', identifierLabel: 'קוד משתתף' },
    });
    expect(session.game).toEqual({
      title: 'Fixture game',
      actions1: ['A', 'B'],
      actions2: ['C', 'D'],
      payoffs: expect.any(Array) as unknown[],
      instructions: '<p>Read me</p>',
      show_table: true,
      questions: [
        { question: 'First?', options: ['x', 'y'] },
        { question: 'Second?', options: ['x', 'y', 'z'] },
      ],
    });
    expect(reply.text).not.toMatch(/correct/);
    const row = await participantRow(x.id, 'student-1');
    expect([row.status, row.window_id]).toEqual(['entering', x.windowIds[0]]);
    expect(row.last_seen_at).toBeInstanceOf(Date);
  });

  it('normalizes the identifier, and refuses it again in any form (rule 12)', async () => {
    const x = await fixture();
    expect((await client().join(x.id, '  Student-7 ')).status).toBe(201);
    await participantRow(x.id, 'student-7');
    for (const again of ['student-7', 'STUDENT-7', ' student-7']) {
      const reply = await client().join(x.id, again);
      expect([reply.status, reply.body.code]).toEqual([409, 'already_joined']);
      expect(reply.body.error).toBe('השתתפת כבר בניסוי זה. אין אפשרות להשתתף פעם נוספת.');
    }
  });

  it('refuses what Q24 refuses, asking to type the identifier by hand, and stores nothing', async () => {
    const x = await fixture();
    const bad = ['', '   ', 'a;b', `a${char(0x200f)}b`, `${char(0x200e)}123`, `${char(0x200b)}abc`, `a${char(0x7f)}b`, 'a\tb', 'x'.repeat(65)];
    for (const identifier of bad) {
      const reply = await client().join(x.id, identifier);
      expect([reply.status, reply.body.code], JSON.stringify(identifier)).toEqual([400, 'identifier_invalid']);
      expect(reply.body.error).toMatch(/הקלידו אותו ידנית/);
    }
    expect(await rows('SELECT 1 FROM participants WHERE experiment_id = $1', [x.id])).toHaveLength(0);
  });

  it('accepts 64 characters, Hebrew, and inner spaces', async () => {
    const x = await fixture();
    for (const identifier of ['x'.repeat(64), 'ישראל ישראלי', "o'brien, dana@example.com"]) {
      expect((await client().join(x.id, identifier)).status, identifier).toBe(201);
    }
  });

  it("joins the window that is open now, which becomes the participant's (Q9)", async () => {
    const x = await fixture({ windows: [[-300, -290, -280], [-1, 14]] });
    await client().join(x.id, 'late');
    expect((await participantRow(x.id, 'late')).window_id).toBe(x.windowIds[1]);
  });

  it('outside every window: 409 with the next window, or none after the last', async () => {
    const early = await client().join((await fixture({ windows: [[10, 20]] })).id, 'a');
    expect([early.status, early.body.code, early.body.nextWindow?.index]).toEqual([409, 'outside_window', 0]);
    const late = await client().join((await fixture({ windows: [[-300, -290, -280]] })).id, 'a');
    expect([late.status, late.body.code, late.body.nextWindow]).toEqual([409, 'outside_window', null]);
  });

  it('a closed experiment refuses joins (Q6)', async () => {
    const reply = await client().join((await fixture({ status: 'closed' })).id, 'a');
    expect([reply.status, reply.body.code]).toEqual([409, 'experiment_closed']);
  });

  it('an unknown or malformed experiment is not found; a malformed body is refused', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      expect((await client().join(id, 'a')).status).toBe(404);
    }
    const p = client();
    expect((await p.request('POST', '/api/participant/join', { identifier: 'a' })).body.code).toBe('invalid_input');
    expect((await p.request('POST', '/api/participant/join', { experimentId: 'x', identifier: 'a', more: 1 })).status).toBe(400);
    const text = await p.request('POST', '/api/participant/join', { experimentId: 'x', identifier: 'a' }, { 'content-type': 'text/plain' });
    expect([text.status, text.body.code]).toEqual([400, 'bad_request']);
  });

  it('one identifier may join two experiments', async () => {
    expect((await client().join((await fixture()).id, 'twice')).status).toBe(201);
    expect((await client().join((await fixture()).id, 'twice')).status).toBe(201);
  });

  it('counts the cap as Q14 says, and shows rule 16 text when full', async () => {
    const x = await fixture({ cap: 2 });
    await client().join(x.id, 'a');
    const b = client();
    await b.join(x.id, 'b');
    const full = await client().join(x.id, 'c');
    expect([full.status, full.body.code, full.body.error]).toEqual([409, 'full', 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות']);
    // An entering participant whose last call is over 5 minutes old no longer holds a place.
    await t.db.query(
      `UPDATE participants SET last_seen_at = now() - interval '301 seconds', created_at = now() - interval '301 seconds'
        WHERE experiment_id = $1 AND identifier = 'a'`,
      [x.id],
    );
    expect((await client().join(x.id, 'c')).status).toBe(201);
    expect((await client().join(x.id, 'd')).body.code).toBe('full');
    // Neither does a waiting participant whom rule 9 has ended, before any sweep records it.
    await b.quiz(PASS);
    await silence(x.id, 'b', 301);
    expect((await client().join(x.id, 'd')).status).toBe(201);
    // A joined participant is never turned away later: 'a' calls again and is still entering.
    expect((await participantRow(x.id, 'a')).status).toBe('entering');
  });

  it("counts each participant only until their own window's session ends (Q14)", async () => {
    const x = await fixture({ cap: 2, windows: [[-300, -290, -280], [-1, 14]] });
    for (const identifier of ['old-1', 'old-2']) {
      await t.db.query(
        `INSERT INTO participants (experiment_id, window_id, identifier, status, last_seen_at) VALUES ($1, $2, $3, 'entering', now())`,
        [x.id, x.windowIds[0] ?? '', identifier],
      );
    }
    expect((await client().experiment(x.id)).body.joinState).toBe('open');
    expect((await client().join(x.id, 'new')).status).toBe(201);
  });
});

describe('the participant token (Q7)', () => {
  it('session, quiz and lobby need a token', async () => {
    const p = client();
    for (const reply of [await p.session(), await p.quiz(PASS), await p.lobby()]) {
      expect([reply.status, reply.body.code]).toEqual([401, 'token_invalid']);
    }
  });

  it('refuses a malformed, forged or foreign token', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'owner');
    const token = p.token ?? '';
    const id = (await participantRow(x.id, 'owner')).id;
    const other = await fixture();
    // The last character's lowest bit is padding: decoded, this is the same signature, spelled otherwise.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const respelled = alphabet[alphabet.indexOf(token.slice(-1)) ^ 1] ?? '';
    const forged = [
      `${token.slice(0, -1)}${token.endsWith('A') ? 'E' : 'A'}`,
      `${token.slice(0, -1)}${respelled}`,
      participantToken({ id, experimentId: x.id }, new Date(), randomParticipantEnv()),
      participantToken({ id, experimentId: other.id }, new Date(), env),
      token.replace('v1.', 'v2.'),
      `${token}.extra`,
    ];
    for (const bad of forged) {
      const reply = await p.request('GET', '/api/participant/session', undefined, { authorization: `Bearer ${bad}` });
      expect([reply.status, reply.body.code]).toEqual([401, 'token_invalid']);
    }
    for (const header of ['Basic abc', 'Bearer', token]) {
      const reply = await p.request('GET', '/api/participant/session', undefined, { authorization: header });
      expect(reply.status, header).toBe(401);
    }
    expect((await p.session()).status).toBe(200);
  });

  it("expires 2 hours after the participant's window session ends", async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'late');
    const move = (endsAgoMinutes: number) =>
      t.db.query(
        `UPDATE participation_windows
            SET join_opens_at = now() - make_interval(mins => $2::int + 20), join_closes_at = now() - make_interval(mins => $2::int + 10),
                session_ends_at = now() - make_interval(mins => $2::int)
          WHERE id = $1`,
        [x.windowIds[0] ?? '', endsAgoMinutes],
      );
    await move(119);
    expect((await p.session()).status).toBe(200);
    await move(121);
    const expired = await p.session();
    expect([expired.status, expired.body.code]).toEqual([401, 'token_expired']);
  });

  it('fails closed without the secret, before reading the token', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'someone');
    const broken = new ParticipantClient(open, {});
    broken.token = p.token;
    expect((await broken.session()).status).toBe(500);
  });
});

describe('the session (GET /api/participant/session)', () => {
  it('returns the step to resume from, and counts as a heartbeat', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'resume-me');
    await silence(x.id, 'resume-me', 120);
    const before = (await participantRow(x.id, 'resume-me')).last_seen_at?.getTime() ?? 0;
    const reply = await p.session();
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ status: 'entering', quizAttempts: 0, maskedIdentifier: 're…me' });
    expect((await participantRow(x.id, 'resume-me')).last_seen_at?.getTime()).toBeGreaterThan(before + 100_000);
    expect(reply.text).not.toMatch(/correct/);
  });

  it('masks the identifier: the first and last two characters, or the first alone up to 5 (Q7)', () => {
    expect(maskIdentifier('abcdef')).toBe('ab…ef');
    expect(maskIdentifier('abcde')).toBe('a…');
    expect(maskIdentifier('a')).toBe('a…');
    expect(maskIdentifier('ישראל ישראלי')).toBe('יש…לי');
    expect(maskIdentifier(char(0x1f600).repeat(6))).toBe(`${char(0x1f600).repeat(2)}…${char(0x1f600).repeat(2)}`);
  });

  it('rule 9 ends the wait of a waiting caller silent for over 5 minutes', async () => {
    const x = await fixture();
    const p = await waiting(x, 'gone');
    await silence(x.id, 'gone', 301);
    const reply = await p.session();
    expect(reply.body).toMatchObject({ status: 'dropped', reason: 'left_while_waiting' });
    expect((await participantRow(x.id, 'gone')).drop_reason).toBe('left_while_waiting');
  });
});

describe('the comprehension check (POST /api/participant/quiz)', () => {
  it('a pass on the first attempt joins the pool, and the attempt is stored per question', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'clever');
    const reply = await p.quiz(PASS);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ passed: true, attempt: 1, excluded: false });
    expect(reply.body.session).toMatchObject({ status: 'waiting', quizAttempts: 1 });
    expect(reply.text).not.toMatch(/correct/);
    const [attempt] = await rows<{ answers: unknown; correct_count: number; question_count: number; passed: boolean }>(
      `SELECT a.answers, a.correct_count, a.question_count, a.passed FROM comprehension_attempts a
         JOIN participants p ON p.id = a.participant_id WHERE p.experiment_id = $1`,
      [x.id],
    );
    expect(attempt).toMatchObject({ correct_count: 2, question_count: 2, passed: true });
    expect(attempt?.answers).toEqual([
      { question_id: expect.any(String) as string, selected_index: 1, correct: true },
      { question_id: expect.any(String) as string, selected_index: 2, correct: true },
    ]);
  });

  it('a first failure goes back to the instructions, without saying which answer was wrong (Q18)', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'second-try');
    const first = await p.quiz(FAIL);
    expect(first.body).toMatchObject({ passed: false, attempt: 1, excluded: false });
    expect(first.body.session).toMatchObject({ status: 'entering', quizAttempts: 1 });
    expect(first.text).not.toMatch(/correct/);
    const second = await p.quiz(PASS);
    expect(second.body).toMatchObject({ passed: true, attempt: 2, excluded: false });
    expect(second.body.session.status).toBe('waiting');
  });

  it('a second failure excludes with quiz_failed, and no third attempt is taken (rule 10)', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'twice-wrong');
    await p.quiz(FAIL);
    const second = await p.quiz([1, 0]);
    expect(second.body).toMatchObject({ passed: false, attempt: 2, excluded: true });
    expect(second.body.session).toMatchObject({ status: 'excluded', reason: 'quiz_failed' });
    const third = await p.quiz(PASS);
    expect([third.status, third.body.code]).toEqual([409, 'quiz_closed']);
    expect(await rows('SELECT 1 FROM comprehension_attempts a JOIN participants p ON p.id = a.participant_id WHERE p.experiment_id = $1', [x.id])).toHaveLength(2);
  });

  it('answers must be one option index per question; a refused body stores nothing', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'sloppy');
    for (const answers of [[1], [1, 2, 0], [1, 3], [1, -1], [1, 1.5], 'x', null]) {
      const reply = await p.quiz(answers);
      expect([reply.status, reply.body.code], JSON.stringify(answers)).toEqual([400, 'invalid_input']);
    }
    expect((await p.session()).body.quizAttempts).toBe(0);
  });

  it('a participant who passed cannot answer again', async () => {
    const x = await fixture();
    const p = await waiting(x, 'done-quiz');
    expect((await p.quiz(PASS)).body.code).toBe('quiz_closed');
  });
});

describe('the lobby (POST /api/participant/lobby)', () => {
  it('an entering participant must pass the quiz first', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'not-yet');
    const reply = await p.lobby();
    expect([reply.status, reply.body.code]).toEqual([409, 'quiz_not_passed']);
  });

  it('a lone waiting participant waits, and the call is a heartbeat', async () => {
    const x = await fixture();
    const p = await waiting(x, 'alone');
    await silence(x.id, 'alone', 20);
    const reply = await p.lobby();
    expect(reply.body).toMatchObject({ status: 'waiting', pooled: 1, interaction: null });
    const seen = (await participantRow(x.id, 'alone')).last_seen_at?.getTime() ?? 0;
    expect(Date.now() - seen).toBeLessThan(5000);
  });

  it('matches two live participants; both see the game at their next reply, whoever called first', async () => {
    const x = await fixture();
    const a = await waiting(x, 'a');
    const b = await waiting(x, 'b');
    const first = await a.lobby();
    expect(first.body).toMatchObject({ status: 'playing', interaction: { number: 1, isTest: false } });
    const second = await b.lobby();
    expect(second.body.status).toBe('playing');
    expect(second.body.interaction?.id).toBe(first.body.interaction?.id);

    const interactions = await rows<{ id: string; participant1_id: string; participant2_id: string; status: string }>(
      'SELECT id, participant1_id, participant2_id, status FROM interactions WHERE experiment_id = $1',
      [x.id],
    );
    expect(interactions).toHaveLength(1);
    const [interaction] = interactions;
    const pa = await participantRow(x.id, 'a');
    const pb = await participantRow(x.id, 'b');
    expect([interaction?.participant1_id, interaction?.participant2_id].sort()).toEqual([pa.id, pb.id].sort());
    expect([pa.status, pa.last_partner_id, pa.last_interaction_id]).toEqual(['playing', pb.id, interaction?.id]);
    expect([pb.status, pb.last_partner_id, pb.last_interaction_id]).toEqual(['playing', pa.id, interaction?.id]);
    const events = await rows<{ event_type: string }>('SELECT event_type FROM events WHERE interaction_id = $1', [interaction?.id ?? '']);
    expect(events.map((e) => e.event_type)).toEqual(['start']);
  });

  it('draws the roles at random (rule 8)', async () => {
    for (const [draw, callerIs] of [
      [0.1, 'participant1_id'],
      [0.9, 'participant2_id'],
    ] as const) {
      const x = await fixture();
      await waiting(x, 'other');
      const caller = await waiting(x, 'caller', () => draw);
      await caller.lobby();
      const [interaction] = await rows<Record<string, string>>('SELECT * FROM interactions WHERE experiment_id = $1', [x.id]);
      expect(interaction?.[callerIs]).toBe((await participantRow(x.id, 'caller')).id);
    }
  });

  it('never matches a participant silent for over 30 seconds (rule 8)', async () => {
    const x = await fixture();
    const a = await waiting(x, 'a');
    const b = await waiting(x, 'b');
    await silence(x.id, 'b', 31);
    expect((await a.lobby()).body).toMatchObject({ status: 'waiting', pooled: 1 });
    expect(await rows('SELECT 1 FROM interactions WHERE experiment_id = $1', [x.id])).toHaveLength(0);
    // Once b calls again, both are live and b's call matches them.
    expect((await b.lobby()).body.status).toBe('playing');
  });

  it('does not pair the last two again while someone else is live (Q30)', async () => {
    const x = await fixture();
    const a = await waiting(x, 'a');
    await waiting(x, 'b');
    await waiting(x, 'c');
    const pa = await participantRow(x.id, 'a');
    const pb = await participantRow(x.id, 'b');
    await t.db.query('UPDATE participants SET last_partner_id = $2 WHERE id = $1', [pa.id, pb.id]);
    await t.db.query('UPDATE participants SET last_partner_id = $2 WHERE id = $1', [pb.id, pa.id]);
    await a.lobby();
    expect((await participantRow(x.id, 'a')).last_partner_id).toBe((await participantRow(x.id, 'c')).id);
    expect((await participantRow(x.id, 'b')).status).toBe('waiting');
  });

  it('a closed experiment makes no new matches (Q6)', async () => {
    const x = await fixture();
    const a = await waiting(x, 'a');
    await waiting(x, 'b');
    await t.db.query(`UPDATE experiments SET status = 'closed' WHERE id = $1`, [x.id]);
    expect((await a.lobby()).body.status).toBe('waiting');
    expect(await rows('SELECT 1 FROM interactions WHERE experiment_id = $1', [x.id])).toHaveLength(0);
  });

  it('keeps the interaction number and test flag per participant (rule 8)', async () => {
    const x = await fixture({ learning: 1 });
    const a = await waiting(x, 'a');
    const b = await waiting(x, 'b');
    await t.db.query(`UPDATE participants SET completed_interactions = 1 WHERE experiment_id = $1 AND identifier = 'a'`, [x.id]);
    expect((await a.lobby()).body.interaction).toMatchObject({ number: 2, isTest: true });
    expect((await b.lobby()).body.interaction).toMatchObject({ number: 1, isTest: false });
  });

  it("drops a waiting participant whose window's session has ended (rule 9)", async () => {
    const x = await fixture({ windows: [[-100, -90, -60], [-1, 14]] });
    const [row] = await rows<{ id: string }>(
      `INSERT INTO participants (experiment_id, window_id, identifier, status, last_seen_at)
       VALUES ($1, $2, 'stayed-too-long', 'waiting', now()) RETURNING id`,
      [x.id, x.windowIds[0] ?? ''],
    );
    const p = client();
    p.token = participantToken({ id: row?.id ?? '', experimentId: x.id }, new Date(), env);
    expect((await p.lobby()).body).toMatchObject({ status: 'dropped', reason: 'left_while_waiting' });
  });

  it('sequential calls never put a participant in two interactions', async () => {
    const x = await fixture();
    const players = [];
    for (const name of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']) players.push(await waiting(x, name));
    for (let round = 0; round < 2; round++) for (const p of players) await p.lobby();
    const interactions = await rows<{ participant1_id: string; participant2_id: string }>(
      'SELECT participant1_id, participant2_id FROM interactions WHERE experiment_id = $1',
      [x.id],
    );
    expect(interactions).toHaveLength(3);
    const ids = interactions.flatMap((i) => [i.participant1_id, i.participant2_id]);
    expect(new Set(ids).size).toBe(6);
  });
});

describe('the waiting sweep (rule 9, CLAUDE.md "Sweep")', () => {
  it('runs from the lobby at most once every 15 seconds per experiment', async () => {
    const x = await fixture();
    const a = await waiting(x, 'a');
    await waiting(x, 'b');
    await silence(x.id, 'b', 301);
    await a.lobby();
    expect((await participantRow(x.id, 'b')).drop_reason).toBe('left_while_waiting');
    expect(await claimSweep(t.db, x.id)).toBe(false);
    await t.db.query(`UPDATE experiments SET swept_at = swept_at - interval '15 seconds' WHERE id = $1`, [x.id]);
    expect(await claimSweep(t.db, x.id)).toBe(true);
    expect(await claimSweep(t.db, x.id)).toBe(false);
  });

  it('drops only waiting participants rule 9 has ended', async () => {
    const x = await fixture();
    await waiting(x, 'quiet');
    await waiting(x, 'fresh');
    const entering = client();
    await entering.join(x.id, 'entering');
    await silence(x.id, 'quiet', 301);
    await silence(x.id, 'entering', 3600);
    expect(await sweepExperiment(t.db, x.id, cryptoRng)).toEqual({ claimed: true, interactions: 0, dropped: 1 });
    expect((await participantRow(x.id, 'quiet')).status).toBe('dropped');
    expect((await participantRow(x.id, 'fresh')).status).toBe('waiting');
    expect((await participantRow(x.id, 'entering')).status).toBe('entering');
    expect(await sweepExperiment(t.db, x.id, cryptoRng)).toEqual({ claimed: false, interactions: 0, dropped: 0 });
  });

  it('does not touch the updated_at of the experiment', async () => {
    const x = await fixture();
    const [before] = await rows<{ updated_at: Date }>('SELECT updated_at FROM experiments WHERE id = $1', [x.id]);
    await claimSweep(t.db, x.id);
    const [after] = await rows<{ updated_at: Date; swept_at: Date | null }>('SELECT updated_at, swept_at FROM experiments WHERE id = $1', [x.id]);
    expect(after?.updated_at).toEqual(before?.updated_at);
    expect(after?.swept_at).toBeInstanceOf(Date);
  });
});

describe('releasing an identifier (POST /api/admin/experiments/:id/participants/release, Q23)', () => {
  let admin: AdminClient;
  beforeAll(async () => {
    admin = new AdminClient(t, randomAdminEnv());
    await admin.login();
  });
  const release = (id: string, identifier: unknown) => admin.post(`/api/admin/experiments/${id}/participants/release`, { identifier });

  it('frees an entering participant who has not answered, so the identifier can join again', async () => {
    const x = await fixture();
    const p = client();
    await p.join(x.id, 'free-me');
    const reply = await release(x.id, ' FREE-ME ');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ released: { identifier: 'free-me' } });
    expect((await p.session()).body.code).toBe('token_invalid');
    expect((await client().join(x.id, 'free-me')).status).toBe(201);
  });

  it('refuses anyone who has answered the quiz', async () => {
    const x = await fixture();
    const failed = client();
    await failed.join(x.id, 'answered');
    await failed.quiz(FAIL);
    await waiting(x, 'waiting');
    for (const identifier of ['answered', 'waiting']) {
      const reply = await release(x.id, identifier);
      expect([reply.status, reply.body.code]).toEqual([409, 'release_refused']);
    }
  });

  it('answers 404, 400 and 401 where it should', async () => {
    const x = await fixture();
    expect((await release(x.id, 'nobody')).body.code).toBe('participant_not_found');
    expect((await release('00000000-0000-4000-8000-000000000000', 'nobody')).body.code).toBe('experiment_not_found');
    expect((await release('nope', 'nobody')).status).toBe(400);
    expect((await release(x.id, 'a;b')).body.code).toBe('identifier_invalid');
    expect((await release(x.id, 5)).body.code).toBe('invalid_input');
    const stranger = new AdminClient(t, admin.env);
    expect((await stranger.post(`/api/admin/experiments/${x.id}/participants/release`, { identifier: 'x' })).status).toBe(401);
  });
});
