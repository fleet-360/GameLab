import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from '@playwright/test';

/** Set at random for each run by playwright.config.ts; never written anywhere. */
export function adminPassword(): string {
  const value = process.env.ADMIN_PASSWORD;
  if (!value) throw new Error('playwright.config.ts sets ADMIN_PASSWORD');
  return value;
}

/**
 * An API client with its own cookies. The server sees it coming from `address`, through the
 * x-forwarded-for header that Vercel sets in production (the Q22 login limits count by it).
 */
export function apiClient(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string | undefined,
  address: string,
): Promise<APIRequestContext> {
  return playwright.request.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': address } });
}

export async function signIn(api: APIRequestContext): Promise<void> {
  const reply = await api.post('/api/admin/login', { data: { password: adminPassword() } });
  expect(reply.status()).toBe(200);
}

export const sampleGame = (title: string) => ({
  title,
  description: '',
  actions1: ['A', 'B'],
  actions2: ['C', 'D'],
  payoffs: [
    { a1: 0, a2: 0, p1: 3, p2: 3 },
    { a1: 0, a2: 1, p1: 0, p2: 5 },
    { a1: 1, a2: 0, p1: 5, p2: 0 },
    { a1: 1, a2: 1, p1: 1, p2: 1 },
  ],
  conversion: '0.2',
  instructions: '<p>Instructions</p>',
  show_table: true,
  questions: [{ question: 'Q?', options: ['a', 'b'], correct_index: 0 }],
});

interface GameReply {
  game: { id: string; status: string };
}

/** Creates a game and takes it through submit and approve; returns its id. */
export async function approvedGame(api: APIRequestContext, title: string): Promise<string> {
  const created = await api.post('/api/admin/games', { data: sampleGame(title) });
  expect(created.status()).toBe(201);
  const { game } = (await created.json()) as GameReply;
  expect((await api.post(`/api/admin/games/${game.id}/submit`, { data: {} })).status()).toBe(200);
  const approved = await api.post(`/api/admin/games/${game.id}/approve`, { data: {} });
  expect(approved.status()).toBe(200);
  expect(((await approved.json()) as GameReply).game.status).toBe('approved');
  return game.id;
}
