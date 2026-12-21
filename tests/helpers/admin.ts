/**
 * Calls admin routes through the real pipeline (server/http.ts), on a PGlite database, with a
 * cookie jar per client. Secrets are random per test file: nothing password-like is committed.
 */
import { randomBytes } from 'node:crypto';
import type { AdminEnv } from '../../server/auth.js';
import { pgliteDb } from '../../server/db/pglite.js';
import { handleApiRequest } from '../../server/http.js';
import type { Experiment, FieldProblem, Game, GameInput } from '../../src/lib/api-types.js';
import type { TestDb } from './db.js';

export function randomAdminEnv(): AdminEnv {
  return {
    ADMIN_PASSWORD: randomBytes(18).toString('base64url'),
    ADMIN_SESSION_SECRET: randomBytes(32).toString('base64url'),
  };
}

/**
 * Every field an admin response may carry. A test reads the ones its route sends; a missing one
 * fails the test when it is read.
 */
export interface ReplyBody {
  ok: boolean;
  expiresAt: string;
  error: string;
  code: string;
  fields: FieldProblem[];
  game: Game;
  games: Game[];
  experiment: Experiment;
  experiments: Experiment[];
}

export interface ApiReply {
  status: number;
  body: ReplyBody;
  headers: Headers;
}

export class AdminClient {
  /** Cookies by name, as a browser keeps them (path rules aside: every test path is under /api/admin). */
  readonly cookies = new Map<string, string>();

  constructor(
    private readonly t: TestDb,
    readonly env: AdminEnv,
    /** The client address the pipeline sees, as Vercel's x-forwarded-for gives it. */
    public address = '203.0.113.10',
  ) {}

  /** A GET whose response is not JSON (the CSV exports): the response itself, unread. */
  download(path: string): Promise<Response> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.address };
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    return handleApiRequest(new Request(`http://localhost${path}`, { method: 'GET', headers }), {
      group: 'admin',
      env: this.env,
      openDb: () => pgliteDb(this.t.pg),
    });
  }

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiReply> {
    const init: RequestInit = { method, headers: { 'x-forwarded-for': this.address, ...headers } };
    const all = init.headers as Record<string, string>;
    if (this.cookies.size > 0) all.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    if (method !== 'GET' && method !== 'DELETE') {
      all['content-type'] ??= 'application/json';
      if (body !== undefined) init.body = JSON.stringify(body);
    }
    const response = await handleApiRequest(new Request(`http://localhost${path}`, init), {
      group: 'admin',
      env: this.env,
      openDb: () => pgliteDb(this.t.pg),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (/Max-Age=0/.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    const reply = (text === '' ? {} : JSON.parse(text)) as ReplyBody;
    return { status: response.status, body: reply, headers: response.headers };
  }

  login(password: string = this.env.ADMIN_PASSWORD): Promise<ApiReply> {
    return this.request('POST', '/api/admin/login', { password });
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body);
  put = (path: string, body?: unknown) => this.request('PUT', path, body);
  patch = (path: string, body?: unknown) => this.request('PATCH', path, body);
  delete = (path: string) => this.request('DELETE', path);
}

/** A complete 2x2 game, ready to submit. */
export function sampleGame(overrides: Partial<GameInput> = {}): GameInput {
  return {
    title: 'Test game',
    description: 'A game for the tests',
    actions1: ['A', 'B'],
    actions2: ['C', 'D'],
    payoffs: [
      { a1: 0, a2: 0, p1: 30, p2: 30 },
      { a1: 0, a2: 1, p1: 0, p2: 50 },
      { a1: 1, a2: 0, p1: 50, p2: 0 },
      { a1: 1, a2: 1, p1: 10, p2: 10 },
    ],
    conversion: '0.2',
    instructions: '<p>Read me</p>',
    show_table: true,
    questions: [{ question: 'Which?', options: ['x', 'y', 'z'], correct_index: 1 }],
    ...overrides,
  };
}

/** A full grid for any number of actions, every cell set. */
export function grid(count1: number, count2: number): GameInput['payoffs'] {
  const cells: GameInput['payoffs'] = [];
  for (let a1 = 0; a1 < count1; a1++) {
    for (let a2 = 0; a2 < count2; a2++) cells.push({ a1, a2, p1: a1 * 10 + a2, p2: a2 * 10 + a1 });
  }
  return cells;
}
