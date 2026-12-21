/**
 * The typed API client: the only way the browser talks to the server (CLAUDE.md). Same-origin
 * fetch to /api, never cached. Every failure is an ApiError whose message is the Hebrew text the
 * server sent (or a generic one), with the error code and, for invalid input, the failing fields;
 * a refused game action's error also carries the current state. The CSV exports are plain links
 * (exportUrl): the browser downloads them with the admin cookie, page by page as they stream.
 */
import type {
  ActionBody,
  AdminSessionInfo,
  ApiErrorBody,
  Experiment,
  ExperimentInput,
  ExperimentMonitor,
  ExperimentStatus,
  FieldProblem,
  Game,
  GameInput,
  GameReply,
  JoinReply,
  LobbyReply,
  ParticipantSession,
  PublicExperiment,
  QuizReply,
  ReleaseReply,
} from './api-types';

export type * from './api-types';

export class ApiError extends Error {
  constructor(
    message: string,
    /** The HTTP status; 0 when no answer arrived or the route is not built yet. */
    readonly status: number,
    readonly code: string,
    readonly fields: readonly FieldProblem[] = [],
    /** A refused game action's current state (rule 4): the game screen shows it at once. */
    readonly state: GameReply | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const SERVER_ERROR = 'שגיאת שרת';
const NO_CONNECTION = 'אין חיבור לשרת. בדקו את החיבור לאינטרנט ונסו שוב.';

/** The three export files (CLAUDE.md, "Export columns"). */
export const EXPORT_FILES = ['participants.csv', 'interactions.csv', 'events.csv'] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];

function isErrorBody(value: unknown): value is ApiErrorBody {
  return typeof value === 'object' && value !== null && typeof (value as { error?: unknown }).error === 'string';
}

interface RequestOptions {
  /** An admin route answering 401 sends the browser to the admin sign-in (not for login and session). */
  readonly signInOn401?: boolean;
  /** A participant route's token (Q7), sent as a bearer token. */
  readonly token?: string;
}

async function request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const init: RequestInit = { method, cache: 'no-store', credentials: 'same-origin', headers };
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  if (method !== 'GET' && method !== 'DELETE') {
    // Every write declares JSON, even with no body (server/http.ts).
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(NO_CONNECTION, 0, 'no_connection');
  }
  // A body that is not JSON, such as a proxy's error page, counts as no body.
  const payload: unknown = await response.json().catch(() => null);
  if (response.ok) return payload as T;
  if (response.status === 401 && options.signInOn401 && window.location.pathname !== '/admin-login') {
    window.location.assign('/admin-login');
  }
  if (isErrorBody(payload)) {
    throw new ApiError(payload.error, response.status, payload.code, payload.fields ?? [], payload.state ?? null);
  }
  throw new ApiError(SERVER_ERROR, response.status, 'internal');
}

const admin = <T>(method: string, path: string, body?: unknown) =>
  request<T>(method, `/admin${path}`, body, { signInOn401: true });

const game = (id: string, action = '') => `/games/${encodeURIComponent(id)}${action}`;
const experiment = (id: string, action = '') => `/experiments/${encodeURIComponent(id)}${action}`;

export const api = {
  admin: {
    login: (password: string) => request<AdminSessionInfo>('POST', '/admin/login', { password }),
    logout: () => request<{ ok: true }>('POST', '/admin/logout'),
    /** 200 while signed in; an ApiError with status 401 otherwise. Never redirects. */
    session: () => request<AdminSessionInfo>('GET', '/admin/session'),

    listGames: async () => (await admin<{ games: Game[] }>('GET', '/games')).games,
    getGame: async (id: string) => (await admin<{ game: Game }>('GET', game(id))).game,
    createGame: async (input: GameInput) => (await admin<{ game: Game }>('POST', '/games', input)).game,
    updateGame: async (id: string, input: GameInput) => (await admin<{ game: Game }>('PUT', game(id), input)).game,
    deleteGame: (id: string) => admin<{ ok: true }>('DELETE', game(id)),
    submitGame: async (id: string) => (await admin<{ game: Game }>('POST', game(id, '/submit'))).game,
    approveGame: async (id: string) => (await admin<{ game: Game }>('POST', game(id, '/approve'))).game,
    returnGame: async (id: string, note: string) => (await admin<{ game: Game }>('POST', game(id, '/return'), { note })).game,
    duplicateGame: async (id: string) => (await admin<{ game: Game }>('POST', game(id, '/duplicate'))).game,

    listExperiments: async () => (await admin<{ experiments: Experiment[] }>('GET', '/experiments')).experiments,
    getExperiment: async (id: string) => (await admin<{ experiment: Experiment }>('GET', experiment(id))).experiment,
    createExperiment: async (input: ExperimentInput) =>
      (await admin<{ experiment: Experiment }>('POST', '/experiments', input)).experiment,
    updateExperiment: async (id: string, input: ExperimentInput) =>
      (await admin<{ experiment: Experiment }>('PUT', experiment(id), input)).experiment,
    setExperimentStatus: async (id: string, status: ExperimentStatus) =>
      (await admin<{ experiment: Experiment }>('PATCH', experiment(id, '/status'), { status })).experiment,

    /** Q23: frees the identifier of a participant who joined but never answered the quiz. */
    releaseParticipant: async (id: string, identifier: string) =>
      (await admin<ReleaseReply>('POST', experiment(id, '/participants/release'), { identifier })).released,

    /** The live monitor; the server runs the lazy sweep first. */
    experimentMonitor: (id: string) => admin<ExperimentMonitor>('GET', experiment(id, '/status')),
    /** A same-origin link the browser downloads with the admin cookie; the server streams the file. */
    exportUrl: (id: string, file: ExportFile) => `/api/admin${experiment(id, `/export/${file}`)}`,
  },

  // The join page, joining, the comprehension check and the lobby (stage 3), and live play
  // (stage 4). The join page keeps the token in browser storage per experiment and ?slot= (Q7,
  // rule 14) and passes it here.
  participant: {
    getExperiment: (id: string) => request<PublicExperiment>('GET', `/participant${experiment(id)}`),
    join: (experimentId: string, identifier: string) =>
      request<JoinReply>('POST', '/participant/join', { experimentId, identifier }),
    session: (token: string) => request<ParticipantSession>('GET', '/participant/session', undefined, { token }),
    submitQuiz: (token: string, answers: number[]) =>
      request<QuizReply>('POST', '/participant/quiz', { answers }, { token }),
    lobby: (token: string) => request<LobbyReply>('POST', '/participant/lobby', undefined, { token }),
    /** The current or last interaction: the heartbeat while it lasts (rule 7), nothing once it ended (Q21). */
    state: (token: string) => request<GameReply>('POST', '/participant/state', undefined, { token }),
    /** A decision; the reply is the new state. A refusal is an ApiError whose `state` is the current one. */
    action: (token: string, body: ActionBody) => request<GameReply>('POST', '/participant/action', body, { token }),
  },
};
