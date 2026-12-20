import { expect, test } from '@playwright/test';

test('GET /api/health answers 200 over HTTP', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true });
});

test('a POST with a JSON body to a GET-only route answers 405 with Allow', async ({ request }) => {
  const response = await request.post('/api/health', { data: { probe: true } });
  expect(response.status()).toBe(405);
  expect(response.headers()['allow']).toBe('GET');
  expect(await response.json()).toMatchObject({ code: 'method_not_allowed' });
});

test('an unknown API path answers 404 with a JSON error', async ({ request }) => {
  const response = await request.get('/api/nothing-here');
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ code: 'not_found' });
});
