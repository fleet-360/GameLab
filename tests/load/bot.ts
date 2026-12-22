// A load-test participant: one browser tab on a deployed site, through the participant routes only,
// with the join page's own cadence (the lobby every 1.5 s; the game every 1.5 s while the other
// player decides and every 5 s otherwise), a human think time before each decision, and now and
// then a refresh or a closed tab. Every call is timed, for the report (pnpm load-test).
import type {
  ActionBody,
  ApiErrorBody,
  GameReply,
  JoinReply,
  LobbyReply,
  ParticipantSession,
  ParticipantStatus,
  QuizReply,
} from '../../src/lib/api-types.js';

export type Route = 'join' | 'session' | 'quiz' | 'lobby' | 'state' | 'action';

export interface Timing {
  route: Route;
  /** 0 when no answer arrived (a network error or the client's timeout). */
  status: number;
  code: string | null;
  ms: number;
  /** Milliseconds since the run started. */
  at: number;
}

/** What one bot does besides playing, decided by the harness so that the counts are exact. */
export interface Plan {
  /** Seconds after the run starts at which it joins. */
  joinAfter: number;
  /** A wrong first answer to the comprehension check, then the right one. */
  failQuizOnce: boolean;
  /** Refreshes the page once, at this many seconds into its game; null for none. */
  refreshAfter: number | null;
  /** Closes the tab at this many seconds into its game; null for none. */
  closeAfter: number | null;
  /** Reopens the closed tab after this many seconds; null to stay away for good. */
  reopenAfter: number | null;
  /** Think time before a decision, in seconds. */
  think: [number, number];
}

export type Activity = 'waiting_to_join' | 'entering' | 'lobby' | 'game' | 'result' | 'closed' | 'gone' | 'finished';

const FINAL: ReadonlySet<ParticipantStatus> = new Set(['done', 'excluded', 'dropped']);
const CALL_TIMEOUT_MS = 30_000;

export class LoadBot {
  readonly timings: Timing[] = [];
  readonly problems: string[] = [];
  activity: Activity = 'waiting_to_join';
  status: ParticipantStatus | null = null;
  reason: string | null = null;
  completed = 0;
  total = 0;
  payment: string | null = null;
  token = '';
  /** When the tab closed for good (ms since the run started), for the end-state read. */
  goneAt: number | null = null;
  private stopped = false;
  private gameStartedAt: number | null = null;
  private refreshed = false;
  private closed = false;

  constructor(
    private readonly base: string,
    private readonly experimentId: string,
    readonly identifier: string,
    private readonly answers: (questions: ParticipantSession['game']['questions']) => { right: number[]; wrong: number[] },
    readonly plan: Plan,
    private readonly random: () => number,
    private readonly startedAt: number,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  async run(): Promise<void> {
    try {
      await this.pause(this.plan.joinAfter * 1000);
      if (!this.stopped) await this.live();
    } catch (error) {
      this.problems.push(`${this.identifier}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (this.activity !== 'gone') this.activity = 'finished';
    }
  }

  /** One timed JSON call. */
  async call<T>(route: Route, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) };
    if (method !== 'GET') {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body ?? {});
    }
    const start = performance.now();
    let status = 0;
    let parsed: T = null as T;
    try {
      const response = await fetch(`${this.base}${path}`, init);
      status = response.status;
      parsed = (await response.json().catch(() => null)) as T;
    } catch {
      // No answer: status stays 0.
    }
    const ms = performance.now() - start;
    const code = status === 200 || status === 201 ? null : ((parsed as ApiErrorBody | null)?.code ?? null);
    this.timings.push({ route, status, code, ms, at: Date.now() - this.startedAt });
    return { status, body: parsed };
  }

  private between([low, high]: [number, number]): number {
    return low + this.random() * (high - low);
  }

  private jitter(ms: number): number {
    return ms * (0.95 + 0.1 * this.random());
  }

  private async pause(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (!this.stopped && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, end - Date.now())));
    }
  }

  private problem(text: string): void {
    this.problems.push(`${this.identifier}: ${text}`);
  }

  private track(progress: { status: ParticipantStatus; reason: string | null; completedInteractions: number; totalInteractions: number; payment: { amount: string } | null }): void {
    this.status = progress.status;
    this.reason = progress.reason;
    this.completed = progress.completedInteractions;
    this.total = progress.totalInteractions;
    this.payment = progress.payment?.amount ?? null;
  }

  private async live(): Promise<void> {
    this.activity = 'entering';
    const joined = await this.call<JoinReply & ApiErrorBody>('join', 'POST', '/api/participant/join', {
      experimentId: this.experimentId,
      identifier: this.identifier,
    });
    if (joined.status !== 201) throw new Error(`join answered ${joined.status} ${joined.body?.code ?? ''}`);
    this.token = joined.body.token;
    this.track(joined.body.session);
    const { right, wrong } = this.answers(joined.body.session.game.questions);

    // Reading the instructions, then the comprehension check (rule 10).
    for (const answers of this.plan.failQuizOnce ? [wrong, right] : [right]) {
      await this.pause(this.between([4, 12]) * 1000);
      const reply = await this.call<QuizReply & ApiErrorBody>('quiz', 'POST', '/api/participant/quiz', { answers });
      if (reply.status !== 200) throw new Error(`quiz answered ${reply.status} ${reply.body?.code ?? ''}`);
      this.track(reply.body.session);
      if (this.status !== 'entering') break;
    }

    while (!this.stopped && !this.gone()) {
      if (this.status === 'waiting') await this.lobby();
      else if (this.status === 'playing') await this.game();
      else break;
    }
    if (this.status !== null && !FINAL.has(this.status) && !this.gone() && !this.stopped) {
      this.problem(`stopped with status ${this.status}`);
    }
  }

  /** Read through a method: the calls above change the activity behind the compiler's back. */
  private gone(): boolean {
    return this.activity === 'gone';
  }

  private async session(): Promise<void> {
    const reply = await this.call<ParticipantSession & ApiErrorBody>('session', 'GET', '/api/participant/session');
    if (reply.status === 200) this.track(reply.body);
    else this.problem(`session answered ${reply.status} ${reply.body?.code ?? ''}`);
  }

  /** The end-state read for a tab that closed for good: one session call. */
  async readEndState(): Promise<void> {
    await this.session();
  }

  private async lobby(): Promise<void> {
    this.activity = 'lobby';
    while (!this.stopped && this.status === 'waiting') {
      const reply = await this.call<LobbyReply & ApiErrorBody>('lobby', 'POST', '/api/participant/lobby');
      if (reply.status === 200) this.track(reply.body);
      else this.problem(`lobby answered ${reply.status} ${reply.body?.code ?? ''}`);
      if (this.status !== 'waiting') return;
      await this.pause(this.jitter(1500));
    }
  }

  /** A refresh or a closed tab, when its time in the game has come. Returns true when gone for good. */
  private async interruptions(): Promise<boolean> {
    const inGame = this.gameStartedAt === null ? 0 : (Date.now() - this.gameStartedAt) / 1000;
    if (!this.refreshed && this.plan.refreshAfter !== null && inGame >= this.plan.refreshAfter) {
      this.refreshed = true;
      await this.session();
    }
    if (!this.closed && this.plan.closeAfter !== null && inGame >= this.plan.closeAfter) {
      this.closed = true;
      if (this.plan.reopenAfter === null) {
        this.activity = 'gone';
        this.goneAt = Date.now() - this.startedAt;
        return true;
      }
      this.activity = 'closed';
      await this.pause(this.plan.reopenAfter * 1000);
      this.activity = 'game';
      await this.session();
    }
    return false;
  }

  private async game(): Promise<void> {
    this.activity = 'game';
    this.gameStartedAt ??= Date.now();
    let planned: string | null = null;
    let actAt = 0;
    let fresh: GameReply | null = null;
    while (!this.stopped && this.status === 'playing') {
      if (fresh === null) {
        if (await this.interruptions()) return;
        if (this.status !== 'playing') return;
        const reply = await this.call<GameReply & ApiErrorBody>('state', 'POST', '/api/participant/state');
        if (reply.status !== 200) {
          this.problem(`state answered ${reply.status} ${reply.body?.code ?? ''}`);
          await this.pause(1500);
          continue;
        }
        fresh = reply.body;
      }
      const reply: GameReply = fresh;
      fresh = null;
      this.track(reply);
      const view = reply.view;
      if (view.status !== 'in_progress') {
        if (view.status === 'completed') {
          // The result screen moves on by itself after 10 seconds (Q21); most click sooner.
          this.activity = 'result';
          await this.pause(this.between([2, 10]) * 1000);
        }
        this.activity = this.status === 'playing' ? 'game' : this.status === 'waiting' ? 'lobby' : 'finished';
        if (this.status === 'playing') continue;
        return;
      }
      const decision = view.myDecision;
      if (decision === null || decision.deadline === null) {
        await this.pause(this.jitter(1500));
        continue;
      }
      const key = `${view.interactionId}:${view.version}:${decision.deadline}`;
      if (planned !== key) {
        planned = key;
        // A human think time, kept inside the decision's own time.
        const room = Math.max(1, view.decisionSeconds - 3);
        const [low, high] = this.plan.think;
        actAt = Date.now() + Math.min(this.between([low, high]), room) * 1000;
      }
      const wait = actAt - Date.now();
      if (wait > 5000) {
        // The page polls every 5 seconds while the player decides.
        await this.pause(this.jitter(5000));
        continue;
      }
      await this.pause(Math.max(0, wait));
      if (this.stopped) return;
      fresh = await this.decide(reply);
    }
  }

  private async decide(reply: GameReply): Promise<GameReply | null> {
    const view = reply.view;
    const decision = view.myDecision;
    if (decision === null) return null;
    const count = view.actions.mine.length;
    const base = { interactionId: view.interactionId };
    let body: ActionBody;
    if (decision.phase === 'initial') {
      body = { ...base, kind: 'initial', actionIndex: Math.floor(this.random() * count), chance: decision.secondChance ? 2 : 1 };
    } else if (this.random() < 0.55) {
      body = { ...base, kind: 'keep', version: view.version };
    } else {
      const current = view.myAction ?? 0;
      body = { ...base, kind: 'change', actionIndex: (current + 1 + Math.floor(this.random() * (count - 1))) % count, version: view.version };
    }
    const answer = await this.call<GameReply & ApiErrorBody & { state?: GameReply }>('action', 'POST', '/api/participant/action', body);
    if (answer.status === 200) return answer.body;
    if (answer.status !== 409) this.problem(`action answered ${answer.status} ${answer.body?.code ?? ''}`);
    return answer.body?.state ?? null;
  }
}
