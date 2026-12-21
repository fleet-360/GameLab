// HTTP for the simulation: JSON requests to the simulation server, and the researcher's side
// (sign-in, the game, experiments, the monitor, the CSV exports, the scheduled sweep).
import type { Experiment, ExperimentInput, ExperimentMode, ExperimentMonitor, Game, GameInput } from '../../src/lib/api-types.js';

export interface Reply<T> {
  /** 0 when no answer arrived. */
  status: number;
  body: T;
}

export async function send<T>(
  base: string,
  method: string,
  path: string,
  options: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
): Promise<Reply<T> & { setCookies: string[] }> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'DELETE') {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body ?? {});
  }
  try {
    const response = await fetch(`${base}${path}`, init);
    const body = (await response.json().catch(() => null)) as T;
    return { status: response.status, body, setCookies: response.headers.getSetCookie() };
  } catch {
    return { status: 0, body: null as T, setCookies: [] };
  }
}

/** The researcher: one signed-in session, kept in its cookies. */
export class Researcher {
  private cookie = '';

  constructor(private readonly base: string) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
    const reply = await send<T>(this.base, method, `/api/admin${path}`, { body, headers: { cookie: this.cookie } });
    return reply;
  }

  private async expect<T>(method: string, path: string, body: unknown, status: number): Promise<T> {
    const reply = await this.call<T>(method, path, body);
    if (reply.status !== status) throw new Error(`${method} /api/admin${path}: ${reply.status} ${JSON.stringify(reply.body)}`);
    return reply.body;
  }

  async signIn(password: string): Promise<void> {
    const reply = await send<unknown>(this.base, 'POST', '/api/admin/login', { body: { password } });
    if (reply.status !== 200) throw new Error(`sign-in: ${reply.status}`);
    this.cookie = reply.setCookies.map((cookie) => cookie.split(';')[0]).join('; ');
  }

  /** Creates the game, submits and approves it. */
  async approvedGame(input: GameInput): Promise<string> {
    const { game } = await this.expect<{ game: Game }>('POST', '/games', input, 201);
    await this.expect('POST', `/games/${game.id}/submit`, {}, 200);
    await this.expect('POST', `/games/${game.id}/approve`, {}, 200);
    return game.id;
  }

  async createExperiment(input: ExperimentInput): Promise<Experiment> {
    return (await this.expect<{ experiment: Experiment }>('POST', '/experiments', input, 201)).experiment;
  }

  async activate(experimentId: string): Promise<void> {
    await this.expect('PATCH', `/experiments/${experimentId}/status`, { status: 'active' }, 200);
  }

  /** The live monitor, as the status page polls it. */
  monitor(experimentId: string): Promise<Reply<ExperimentMonitor>> {
    return this.call<ExperimentMonitor>('GET', `/experiments/${experimentId}/status`);
  }

  /** One CSV file, decoded from its bytes with the BOM kept (Response.text() would drop it). */
  async download(experimentId: string, file: string): Promise<{ status: number; text: string }> {
    try {
      const response = await fetch(`${this.base}/api/admin/experiments/${experimentId}/export/${file}`, {
        headers: { cookie: this.cookie },
      });
      const bytes = await response.arrayBuffer();
      return { status: response.status, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
      return { status: 0, text: '' };
    }
  }

  /**
   * Ends the experiment's window now: joining closes and the session ends, so rule 9 drops whoever
   * still waits. Only the window's times change; the frozen settings are sent as they are (Q6).
   */
  async endWindowNow(experiment: Experiment, mode: ExperimentMode): Promise<void> {
    const now = new Date().toISOString();
    const input: ExperimentInput = {
      title: experiment.title,
      game_id: experiment.game_id,
      learning_interactions: experiment.learning_interactions,
      decision_seconds: experiment.decision_seconds,
      mode,
      conversion: experiment.conversion,
      identifier_label: experiment.identifier_label,
      participant_cap: experiment.participant_cap,
      windows: experiment.windows.map((w) => ({ id: w.id, join_opens_at: w.join_opens_at, join_closes_at: now, session_ends_at: now })),
    };
    await this.expect('PUT', `/experiments/${experiment.id}`, input, 200);
  }
}

/** GET /api/sweep, as Vercel Cron calls it. */
export async function cronSweep(base: string, secret: string): Promise<number> {
  return (await send<unknown>(base, 'GET', '/api/sweep', { headers: { authorization: `Bearer ${secret}` } })).status;
}
