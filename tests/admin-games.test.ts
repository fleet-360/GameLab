import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../src/lib/api-types.js';
import { AdminClient, grid, randomAdminEnv, sampleGame } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';

let t: TestDb;
let admin: AdminClient;

beforeAll(async () => {
  t = await createTestDb();
  admin = new AdminClient(t, randomAdminEnv());
  expect((await admin.login()).status).toBe(200);
});
afterAll(async () => {
  await t.close();
});

async function create(overrides = {}): Promise<Game> {
  const reply = await admin.post('/api/admin/games', sampleGame(overrides));
  expect(reply.status).toBe(201);
  return reply.body.game;
}

describe('create and save', () => {
  it('creates a draft with its questions, correct answers included for the editor', async () => {
    const game = await create();
    expect(game).toMatchObject({
      title: 'Test game',
      status: 'draft',
      actions1: ['A', 'B'],
      actions2: ['C', 'D'],
      conversion: '0.2',
      show_table: true,
      review_note: null,
      is_example: false,
      submitted_at: null,
      approved_at: null,
      experiment_count: 0,
    });
    expect(game.payoffs).toHaveLength(4);
    expect(game.questions).toEqual([
      { id: expect.any(String) as string, position: 0, question: 'Which?', options: ['x', 'y', 'z'], correct_index: 1 },
    ]);
    expect((await admin.get(`/api/admin/games/${game.id}`)).body.game).toEqual(game);
  });

  it('creates a 3x4 game', async () => {
    const game = await create({ actions1: ['a', 'b', 'c'], actions2: ['w', 'x', 'y', 'z'], payoffs: grid(3, 4) });
    expect(game.payoffs).toHaveLength(12);
    expect(game.payoffs[11]).toEqual({ a1: 2, a2: 3, p1: 23, p2: 32 });
  });

  it('reports every failing field, as the engine names it (Q28)', async () => {
    const payoffs = sampleGame().payoffs.map((cell, i) => (i === 3 ? { ...cell, p2: null } : cell));
    const reply = await admin.post('/api/admin/games', sampleGame({ title: ' ', payoffs, conversion: '1000' }));
    expect(reply.status).toBe(400);
    expect(reply.body.code).toBe('invalid_input');
    const fields = (reply.body.fields as Array<{ field: string }>).map((f) => f.field);
    expect(fields).toEqual(['title', 'payoffs.1.1.p2', 'conversion']);
  });

  it('refuses fields the editor does not send, such as a status', async () => {
    const reply = await admin.post('/api/admin/games', { ...sampleGame(), status: 'approved' });
    expect(reply.status).toBe(400);
    expect(reply.body.fields).toEqual([{ field: 'status', code: 'unknown_field', message: expect.any(String) as string }]);
  });

  it('a save replaces the questions and keeps the status', async () => {
    const game = await create();
    const reply = await admin.put(
      `/api/admin/games/${game.id}`,
      sampleGame({ title: 'Renamed', questions: [{ question: 'New?', options: ['1', '2'], correct_index: 0 }] }),
    );
    expect(reply.status).toBe(200);
    expect(reply.body.game).toMatchObject({ title: 'Renamed', status: 'draft' });
    expect(reply.body.game.questions).toEqual([
      expect.objectContaining({ position: 0, question: 'New?', options: ['1', '2'], correct_index: 0 }),
    ]);
    const { rows } = await t.db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM comprehension_questions WHERE game_id = $1',
      [game.id],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('a draft may be incomplete: no questions, no instructions', async () => {
    const game = await create({ questions: [], instructions: '' });
    expect(game.questions).toEqual([]);
  });

  it('400 for an id that is not a uuid, 404 for an unknown one', async () => {
    expect((await admin.get('/api/admin/games/nope')).status).toBe(400);
    const reply = await admin.get('/api/admin/games/00000000-0000-4000-8000-000000000000');
    expect(reply.status).toBe(404);
    expect(reply.body.code).toBe('game_not_found');
    expect((await admin.put('/api/admin/games/00000000-0000-4000-8000-000000000000', sampleGame())).status).toBe(404);
  });

  it('lists every game, last changed first', async () => {
    const first = await create({ title: 'Older' });
    const second = await create({ title: 'Newer' });
    await admin.put(`/api/admin/games/${first.id}`, sampleGame({ title: 'Older, saved again' }));
    const list = (await admin.get('/api/admin/games')).body.games;
    expect(list.map((g) => g.id).slice(0, 2)).toEqual([first.id, second.id]);
  });
});

describe('workflow: draft, submitted, returned, approved', () => {
  it('runs draft -> submitted -> returned -> submitted -> approved, then the game is read-only', async () => {
    const game = await create();
    const submitted = await admin.post(`/api/admin/games/${game.id}/submit`);
    expect(submitted.status).toBe(200);
    expect(submitted.body.game).toMatchObject({ status: 'submitted' });
    expect(submitted.body.game.submitted_at).not.toBeNull();

    // The reviewer saves changes on a submitted game: it stays submitted.
    const saved = await admin.put(`/api/admin/games/${game.id}`, sampleGame({ title: 'Reviewed' }));
    expect(saved.body.game).toMatchObject({ status: 'submitted', title: 'Reviewed' });

    expect((await admin.post(`/api/admin/games/${game.id}/return`, { note: '  ' })).body.fields).toEqual([
      { field: 'note', code: 'too_small', message: expect.any(String) as string },
    ]);
    const returned = await admin.post(`/api/admin/games/${game.id}/return`, { note: ' Fix the payoffs ' });
    expect(returned.body.game).toMatchObject({ status: 'returned', review_note: 'Fix the payoffs' });

    const again = await admin.post(`/api/admin/games/${game.id}/submit`);
    expect(again.body.game).toMatchObject({ status: 'submitted', review_note: 'Fix the payoffs' });

    const approved = await admin.post(`/api/admin/games/${game.id}/approve`);
    expect(approved.status).toBe(200);
    expect(approved.body.game).toMatchObject({ status: 'approved', review_note: null });
    expect(approved.body.game.approved_at).not.toBeNull();

    for (const reply of [
      await admin.put(`/api/admin/games/${game.id}`, sampleGame()),
      await admin.delete(`/api/admin/games/${game.id}`),
      await admin.post(`/api/admin/games/${game.id}/submit`),
      await admin.post(`/api/admin/games/${game.id}/approve`),
      await admin.post(`/api/admin/games/${game.id}/return`, { note: 'x' }),
    ]) {
      expect(reply.status).toBe(409);
      expect(reply.body.code).toBe('game_read_only');
      expect(reply.body.game).toMatchObject({ id: game.id, status: 'approved', title: 'Reviewed' });
    }
  });

  it('refuses a transition from the wrong status with 409 and the current game', async () => {
    const game = await create();
    for (const action of ['approve', 'return']) {
      const reply = await admin.post(`/api/admin/games/${game.id}/${action}`, action === 'return' ? { note: 'x' } : undefined);
      expect(reply.status).toBe(409);
      expect(reply.body).toMatchObject({ code: 'game_wrong_status', game: { status: 'draft' } });
    }
    await admin.post(`/api/admin/games/${game.id}/submit`);
    expect((await admin.post(`/api/admin/games/${game.id}/submit`)).body.code).toBe('game_wrong_status');
  });

  it('submitting needs instructions and a question (Q10), each reported on its field', async () => {
    const game = await create({ questions: [], instructions: '<p> </p>' });
    const reply = await admin.post(`/api/admin/games/${game.id}/submit`);
    expect(reply.status).toBe(400);
    expect((reply.body.fields as Array<{ field: string }>).map((f) => f.field)).toEqual(['instructions', 'questions']);
    expect((await admin.get(`/api/admin/games/${game.id}`)).body.game.status).toBe('draft');
  });

  it('a transition takes an empty body only', async () => {
    const game = await create();
    expect((await admin.post(`/api/admin/games/${game.id}/submit`, { status: 'approved' })).status).toBe(400);
    expect((await admin.post(`/api/admin/games/${game.id}/submit`, {})).status).toBe(200);
  });

  it('duplicates a game into a new draft, questions included', async () => {
    const game = await create({ title: 'Original' });
    await admin.post(`/api/admin/games/${game.id}/submit`);
    await admin.post(`/api/admin/games/${game.id}/approve`);
    const reply = await admin.post(`/api/admin/games/${game.id}/duplicate`);
    expect(reply.status).toBe(201);
    const copy = reply.body.game;
    expect(copy).toMatchObject({ title: 'Original (עותק)', status: 'draft', is_example: false, review_note: null });
    expect(copy.id).not.toBe(game.id);
    expect(copy.payoffs).toEqual(game.payoffs);
    expect(copy.questions.map(({ question, options, correct_index }) => ({ question, options, correct_index }))).toEqual(
      game.questions.map(({ question, options, correct_index }) => ({ question, options, correct_index })),
    );
  });

  it('deletes a game that is not approved', async () => {
    const game = await create();
    expect((await admin.delete(`/api/admin/games/${game.id}`)).body).toEqual({ ok: true });
    expect((await admin.get(`/api/admin/games/${game.id}`)).status).toBe(404);
    expect((await admin.delete(`/api/admin/games/${game.id}`)).status).toBe(404);
  });
});
