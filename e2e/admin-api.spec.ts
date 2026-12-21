import { expect, test } from '@playwright/test';
import { routes } from '../server/routes.js';
import { adminPassword, apiClient, approvedGame, signIn } from './helpers.js';

const SOME_ID = '00000000-0000-4000-8000-000000000001';

test('every admin route answers 401 without the session cookie, and with a forged one (rule 15)', async ({ playwright, baseURL }) => {
  const adminRoutes = routes.filter((r) => r.auth === 'admin');
  expect(adminRoutes.length).toBe(16);
  const anonymous = await apiClient(playwright, baseURL, '203.0.113.10');
  const forged = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.11', cookie: `gl_admin_session=${SOME_ID}.4102444800000.AAAA` },
  });
  for (const route of adminRoutes) {
    const path = route.path.replace(/:\w+/g, SOME_ID);
    for (const client of [anonymous, forged]) {
      const reply = await client.fetch(path, { method: route.method, ...(route.method === 'GET' || route.method === 'DELETE' ? {} : { data: {} }) });
      expect(reply.status(), `${route.method} ${route.path}`).toBe(401);
      expect(await reply.json()).toMatchObject({ code: 'unauthorized' });
    }
  }
  await anonymous.dispose();
  await forged.dispose();
});

test('10 failed logins from one address get 429, while a signed-in session keeps working (Q22)', async ({ playwright, baseURL }) => {
  const admin = await apiClient(playwright, baseURL, '203.0.113.20');
  await signIn(admin);
  const guesser = await apiClient(playwright, baseURL, '198.51.100.23');
  for (let attempt = 1; attempt <= 10; attempt++) {
    const reply = await guesser.post('/api/admin/login', { data: { password: `wrong-${attempt}` } });
    expect(reply.status(), `attempt ${attempt}`).toBe(401);
  }
  const blocked = await guesser.post('/api/admin/login', { data: { password: 'wrong-11' } });
  expect(blocked.status()).toBe(429);
  expect(await blocked.json()).toMatchObject({ code: 'too_many_logins' });
  // Even the right password waits while the address is blocked.
  expect((await guesser.post('/api/admin/login', { data: { password: adminPassword() } })).status()).toBe(429);
  // The signed-in session is untouched, and another address still signs in.
  expect((await admin.get('/api/admin/session')).status()).toBe(200);
  expect((await admin.get('/api/admin/games')).status()).toBe(200);
  const colleague = await apiClient(playwright, baseURL, '203.0.113.21');
  await signIn(colleague);
  await Promise.all([admin.dispose(), guesser.dispose(), colleague.dispose()]);
});

test('once a participant has joined, the frozen settings are refused on the server (Q6)', async ({ playwright, baseURL }) => {
  const api = await apiClient(playwright, baseURL, '203.0.113.30');
  await signIn(api);
  const gameId = await approvedGame(api, 'Q6 game');
  const otherGameId = await approvedGame(api, 'Q6 other game');
  const opens = Date.parse('2031-03-04T08:00:00.000Z');
  const at = (minutes: number) => new Date(opens + minutes * 60_000).toISOString();
  const body = {
    title: 'Q6 experiment',
    game_id: gameId,
    learning_interactions: 3,
    decision_seconds: 30,
    mode: 'reactive',
    conversion: '0.2',
    identifier_label: 'קוד משתתף',
    participant_cap: 60,
    windows: [
      { join_opens_at: at(0), join_closes_at: at(15), session_ends_at: null },
      { join_opens_at: at(24 * 60), join_closes_at: at(24 * 60 + 15), session_ends_at: null },
    ],
  };
  const created = await api.post('/api/admin/experiments', { data: body });
  expect(created.status()).toBe(201);
  const { experiment } = (await created.json()) as { experiment: { id: string; windows: { id: string; window_index: number }[] } };
  const windows = experiment.windows.map(({ id }, i) => ({ id, ...body.windows[i] }));

  // Insert the participant directly, as stage 3's join will (scripts/dev-api.ts, E2E_TEST_HOOKS).
  const hook = await playwright.request.newContext();
  const inserted = await hook.post(`${process.env.E2E_API_URL}/__e2e/participant`, {
    data: { experiment_id: experiment.id, identifier: 'p-1', window_index: 0 },
  });
  expect(inserted.status()).toBe(201);
  await hook.dispose();

  const frozen = { game_id: otherGameId, mode: 'single', decision_seconds: 45, learning_interactions: 4, conversion: '0.3' };
  for (const [field, value] of Object.entries(frozen)) {
    const reply = await api.put(`/api/admin/experiments/${experiment.id}`, { data: { ...body, windows, [field]: value } });
    expect(reply.status(), field).toBe(409);
    expect(await reply.json()).toMatchObject({ code: 'experiment_frozen', fields: [{ field, code: 'frozen' }] });
  }
  // The window the participant joined cannot be removed; an empty one can.
  const removeJoined = await api.put(`/api/admin/experiments/${experiment.id}`, { data: { ...body, windows: windows.slice(1) } });
  expect(removeJoined.status()).toBe(409);
  expect(await removeJoined.json()).toMatchObject({ code: 'window_in_use' });
  // Everything else still changes, the same conversion written differently included.
  const allowed = await api.put(`/api/admin/experiments/${experiment.id}`, {
    data: { ...body, conversion: '0.20', title: 'Q6 experiment, renamed', participant_cap: 40, windows: windows.slice(0, 1) },
  });
  expect(allowed.status()).toBe(200);
  expect(await allowed.json()).toMatchObject({
    experiment: { title: 'Q6 experiment, renamed', participant_cap: 40, decision_seconds: 30, participant_count: 1 },
  });
  await api.dispose();
});
