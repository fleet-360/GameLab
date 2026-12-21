import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Experiment, ExperimentInput, Game } from '../src/lib/api-types.js';
import { AdminClient, randomAdminEnv, sampleGame } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';

let t: TestDb;
let admin: AdminClient;
let approved: Game;
let otherApproved: Game;
let draft: Game;

async function approvedGame(title: string): Promise<Game> {
  const created = await admin.post('/api/admin/games', sampleGame({ title }));
  await admin.post(`/api/admin/games/${created.body.game.id}/submit`);
  return (await admin.post(`/api/admin/games/${created.body.game.id}/approve`)).body.game;
}

beforeAll(async () => {
  t = await createTestDb();
  admin = new AdminClient(t, randomAdminEnv());
  await admin.login();
  approved = await approvedGame('Approved');
  otherApproved = await approvedGame('Other approved');
  draft = (await admin.post('/api/admin/games', sampleGame({ title: 'Draft' }))).body.game;
});
afterAll(async () => {
  await t.close();
});

const at = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2027, 0, day, hour, minute)).toISOString();

function experiment(overrides: Partial<ExperimentInput> = {}): ExperimentInput {
  return {
    title: 'Class A',
    game_id: approved.id,
    learning_interactions: 3,
    decision_seconds: 30,
    mode: 'reactive',
    conversion: '0.5',
    identifier_label: 'קוד משתתף',
    participant_cap: 60,
    windows: [{ join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15) }],
    ...overrides,
  };
}

async function create(overrides: Partial<ExperimentInput> = {}): Promise<Experiment> {
  const reply = await admin.post('/api/admin/experiments', experiment(overrides));
  expect(reply.status).toBe(201);
  return reply.body.experiment;
}

function fieldsOf(body: { fields?: Array<{ field: string }> }): string[] {
  return (body.fields ?? []).map((f) => f.field);
}

/** The body that saves the experiment as it is, for edits. */
function asInput(x: Experiment): ExperimentInput {
  return {
    title: x.title,
    game_id: x.game_id,
    learning_interactions: x.learning_interactions,
    decision_seconds: x.decision_seconds,
    mode: x.mode,
    conversion: x.conversion,
    identifier_label: x.identifier_label,
    participant_cap: x.participant_cap,
    windows: x.windows.map(({ id, join_opens_at, join_closes_at, session_ends_at }) => ({
      id,
      join_opens_at,
      join_closes_at,
      session_ends_at,
    })),
  };
}

describe('create', () => {
  it('creates a planned experiment with three windows numbered by opening time, session end defaulting to +60 min (Q9)', async () => {
    const x = await create({
      windows: [
        { join_opens_at: at(12, 8), join_closes_at: at(12, 8, 15) },
        { join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15), session_ends_at: at(10, 10) },
        { join_opens_at: '2027-01-11T10:00:00+02:00', join_closes_at: '2027-01-11T10:15:00+02:00' },
      ],
    });
    expect(x).toMatchObject({
      title: 'Class A',
      game_id: approved.id,
      game_title: 'Approved',
      learning_interactions: 3,
      decision_seconds: 30,
      mode: 'reactive',
      conversion: '0.5',
      identifier_label: 'קוד משתתף',
      participant_cap: 60,
      status: 'planned',
      participant_count: 0,
    });
    expect(x.windows.map((w) => [w.window_index, w.join_opens_at, w.join_closes_at, w.session_ends_at])).toEqual([
      [0, '2027-01-10T08:00:00.000Z', '2027-01-10T08:15:00.000Z', '2027-01-10T10:00:00.000Z'],
      [1, '2027-01-11T08:00:00.000Z', '2027-01-11T08:15:00.000Z', '2027-01-11T09:15:00.000Z'],
      [2, '2027-01-12T08:00:00.000Z', '2027-01-12T08:15:00.000Z', '2027-01-12T09:15:00.000Z'],
    ]);
    expect(x.windows.every((w) => w.participant_count === 0)).toBe(true);
  });

  it('refuses a game that is not approved, or does not exist', async () => {
    for (const gameId of [draft.id, '00000000-0000-4000-8000-000000000000']) {
      const reply = await admin.post('/api/admin/experiments', experiment({ game_id: gameId }));
      expect(reply.status).toBe(400);
      expect(fieldsOf(reply.body)).toEqual(['game_id']);
    }
  });

  it.each<[string, Partial<ExperimentInput>, string[]]>([
    ['a blank title', { title: '  ' }, ['title']],
    ['0 learning interactions', { learning_interactions: 0 }, ['learning_interactions']],
    ['6 learning interactions', { learning_interactions: 6 }, ['learning_interactions']],
    ['2.5 learning interactions', { learning_interactions: 2.5 }, ['learning_interactions']],
    ['4 s to decide', { decision_seconds: 4 }, ['decision_seconds']],
    ['3601 s to decide', { decision_seconds: 3601 }, ['decision_seconds']],
    ['another mode', { mode: 'turns' as ExperimentInput['mode'] }, ['mode']],
    ['a conversion under 0.001 (Q28)', { conversion: '0.0001' }, ['conversion']],
    ['a conversion over 100 (Q28)', { conversion: '100.5' }, ['conversion']],
    ['a conversion with 7 decimals (Q28)', { conversion: '0.1234567' }, ['conversion']],
    ['a blank identifier label', { identifier_label: '' }, ['identifier_label']],
    ['a cap of 1', { participant_cap: 1 }, ['participant_cap']],
    ['a cap of 1001', { participant_cap: 1001 }, ['participant_cap']],
    ['no window', { windows: [] }, ['windows']],
    [
      'four windows',
      {
        windows: [1, 2, 3, 4].map((day) => ({ join_opens_at: at(day, 8), join_closes_at: at(day, 9) })),
      },
      ['windows'],
    ],
    ['a time without an offset', { windows: [{ join_opens_at: '2027-01-10T08:00', join_closes_at: at(10, 9) }] }, ['windows.0.join_opens_at']],
    ['a window closing as it opens', { windows: [{ join_opens_at: at(10, 8), join_closes_at: at(10, 8) }] }, ['windows.0.join_closes_at']],
    [
      'a session ending before the join closes',
      { windows: [{ join_opens_at: at(10, 8), join_closes_at: at(10, 9), session_ends_at: at(10, 8, 30) }] },
      ['windows.0.session_ends_at'],
    ],
    [
      'a window opening before the previous session ends (Q33)',
      {
        windows: [
          { join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15) },
          { join_opens_at: at(10, 9), join_closes_at: at(10, 9, 15) },
        ],
      },
      ['windows.1.join_opens_at'],
    ],
    ['a window id on a new experiment', { windows: [{ id: '00000000-0000-4000-8000-000000000001', join_opens_at: at(10, 8), join_closes_at: at(10, 9) }] }, ['windows.0.id']],
  ])('refuses %s, on its field', async (_name, overrides, fields) => {
    const reply = await admin.post('/api/admin/experiments', experiment(overrides));
    expect(reply.status).toBe(400);
    expect(reply.body.code).toBe('invalid_input');
    expect(fieldsOf(reply.body)).toEqual(fields);
  });

  it('accepts a window that opens exactly when the previous session ends', async () => {
    const x = await create({
      windows: [
        { join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15) },
        { join_opens_at: at(10, 9, 15), join_closes_at: at(10, 9, 30) },
      ],
    });
    expect(x.windows).toHaveLength(2);
  });
});

describe('update and status', () => {
  it('before anyone joins: changes every setting, and renumbers the windows, keeping their ids', async () => {
    const x = await create({
      windows: [
        { join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15) },
        { join_opens_at: at(11, 8), join_closes_at: at(11, 8, 15) },
      ],
    });
    const [first, second] = x.windows;
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, {
      ...asInput(x),
      game_id: otherApproved.id,
      mode: 'single',
      decision_seconds: 45,
      learning_interactions: 5,
      conversion: '1.25',
      windows: [
        { id: first?.id, join_opens_at: at(20, 8), join_closes_at: at(20, 8, 15) },
        { id: second?.id, join_opens_at: at(15, 8), join_closes_at: at(15, 8, 15) },
        { join_opens_at: at(25, 8), join_closes_at: at(25, 8, 15) },
      ],
    });
    expect(reply.status).toBe(200);
    const saved = reply.body.experiment;
    expect(saved).toMatchObject({ game_id: otherApproved.id, mode: 'single', decision_seconds: 45, learning_interactions: 5, conversion: '1.25' });
    expect(saved.windows.map((w) => [w.window_index, w.id])).toEqual([
      [0, second?.id],
      [1, first?.id],
      [2, expect.any(String)],
    ]);
  });

  it('refuses a window id from another experiment', async () => {
    const x = await create();
    const other = await create();
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, {
      ...asInput(x),
      windows: [{ ...asInput(other).windows[0] }],
    });
    expect(reply.status).toBe(400);
    expect(fieldsOf(reply.body)).toEqual(['windows.0.id']);
  });

  it('refuses a game that is not approved', async () => {
    const x = await create();
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, { ...asInput(x), game_id: draft.id });
    expect(fieldsOf(reply.body)).toEqual(['game_id']);
  });

  it('sets the status, in any order; saving keeps it (Q6)', async () => {
    const x = await create();
    for (const status of ['active', 'closed', 'planned', 'active'] as const) {
      const reply = await admin.patch(`/api/admin/experiments/${x.id}/status`, { status });
      expect(reply.status).toBe(200);
      expect(reply.body.experiment.status).toBe(status);
    }
    const saved = await admin.put(`/api/admin/experiments/${x.id}`, { ...asInput(x), title: 'Renamed' });
    expect(saved.body.experiment).toMatchObject({ title: 'Renamed', status: 'active' });
    expect((await admin.patch(`/api/admin/experiments/${x.id}/status`, { status: 'running' })).status).toBe(400);
    expect((await admin.patch('/api/admin/experiments/00000000-0000-4000-8000-000000000000/status', { status: 'active' })).status).toBe(404);
  });

  it('404 for an unknown experiment, 400 for an id that is not a uuid', async () => {
    expect((await admin.get('/api/admin/experiments/00000000-0000-4000-8000-000000000000')).body.code).toBe('experiment_not_found');
    expect((await admin.put('/api/admin/experiments/00000000-0000-4000-8000-000000000000', experiment())).status).toBe(404);
    expect((await admin.get('/api/admin/experiments/1')).status).toBe(400);
  });

  it('lists experiments, last changed first, with game titles and counts', async () => {
    const x = await create({ title: 'Listed' });
    const list = (await admin.get('/api/admin/experiments')).body.experiments;
    expect(list[0]).toMatchObject({ id: x.id, title: 'Listed', game_title: 'Approved', participant_count: 0 });
  });
});

describe('once a participant has joined (Q6)', () => {
  let x: Experiment;

  beforeAll(async () => {
    x = await create({
      windows: [
        { join_opens_at: at(10, 8), join_closes_at: at(10, 8, 15) },
        { join_opens_at: at(11, 8), join_closes_at: at(11, 8, 15) },
        { join_opens_at: at(12, 8), join_closes_at: at(12, 8, 15) },
      ],
    });
    // A participant in the second window, inserted directly: joining arrives in stage 3.
    await t.db.query(`INSERT INTO participants (experiment_id, window_id, identifier) VALUES ($1, $2, 'p-1')`, [
      x.id,
      x.windows[1]?.id ?? null,
    ]);
    x = (await admin.get(`/api/admin/experiments/${x.id}`)).body.experiment;
    expect(x.participant_count).toBe(1);
    expect(x.windows.map((w) => w.participant_count)).toEqual([0, 1, 0]);
  });

  it.each<[keyof ExperimentInput, unknown]>([
    ['game_id', 'other'],
    ['mode', 'single'],
    ['decision_seconds', 31],
    ['learning_interactions', 4],
    ['conversion', '0.51'],
  ])('refuses a change to %s with 409 experiment_frozen, on the server', async (field, value) => {
    const body = { ...asInput(x), [field]: value === 'other' ? otherApproved.id : value };
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, body);
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe('experiment_frozen');
    expect(fieldsOf(reply.body)).toEqual([field]);
    expect(reply.body.experiment).toMatchObject({ id: x.id, [field]: x[field as keyof Experiment] });
  });

  it('accepts the same conversion written differently, and changes to the title, label and cap', async () => {
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, {
      ...asInput(x),
      conversion: '0.50',
      title: 'Class A, renamed',
      identifier_label: 'מספר סטודנט',
      participant_cap: 40,
    });
    expect(reply.status).toBe(200);
    expect(reply.body.experiment).toMatchObject({ conversion: '0.5', title: 'Class A, renamed', participant_cap: 40 });
  });

  it('refuses to remove a window with participants (409 window_in_use)', async () => {
    const input = asInput(x);
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, { ...input, windows: [input.windows[0], input.windows[2]] });
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe('window_in_use');
  });

  it('keeps the index of a window with participants while its times change, removes an empty window, and gives a new one the lowest free index', async () => {
    const input = asInput(x);
    const [first, busy, third] = input.windows;
    const reply = await admin.put(`/api/admin/experiments/${x.id}`, {
      ...input,
      windows: [
        { ...busy, join_opens_at: at(5, 8), join_closes_at: at(5, 9), session_ends_at: null },
        third,
        { join_opens_at: at(1, 8), join_closes_at: at(1, 8, 15) },
      ],
    });
    expect(reply.status).toBe(200);
    const saved = reply.body.experiment;
    expect(saved.windows.map((w) => [w.window_index, w.id, w.join_opens_at, w.session_ends_at])).toEqual([
      [0, expect.not.stringMatching(first?.id ?? ''), at(1, 8), '2027-01-01T09:15:00.000Z'],
      [1, busy?.id, at(5, 8), '2027-01-05T10:00:00.000Z'],
      [2, third?.id, at(12, 8), third?.session_ends_at],
    ]);
  });
});
