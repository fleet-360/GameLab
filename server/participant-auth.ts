/**
 * The participant token (Q7, docs/port-map.md "Auth"): the participant id, the experiment id and
 * the issue time, signed with HMAC-SHA256 under a key derived from PARTICIPANT_TOKEN_SECRET. The
 * browser sends it as `Authorization: Bearer <token>` to the session, quiz and lobby routes (and
 * the game routes in stage 4). It is refused from 2 hours after the participant's window session
 * ends; until then the participant's status decides what it can still do.
 */
import { hmac, sameSignature, sign } from './auth.js';
import type { Queryable } from './db/index.js';

export const PARTICIPANT_ENV = ['PARTICIPANT_TOKEN_SECRET'] as const;
export type ParticipantEnvName = (typeof PARTICIPANT_ENV)[number];
export type ParticipantEnv = Readonly<Record<ParticipantEnvName, string>>;

/** Q7: a token works until this many hours after its participant's window session ends. */
export const TOKEN_HOURS_AFTER_SESSION = 2;

/** Whom a request speaks for, once the pipeline has checked the token and the participant row. */
export interface ParticipantAuth {
  readonly id: string;
  readonly experimentId: string;
}

/** A key of its own, so the secret signs nothing else. */
function tokenKey(env: ParticipantEnv): Buffer {
  return hmac(env.PARTICIPANT_TOKEN_SECRET, 'gamelab participant token');
}

export function participantToken(participant: ParticipantAuth, issuedAt: Date, env: ParticipantEnv): string {
  const payload = `v1.${participant.id}.${participant.experimentId}.${issuedAt.getTime()}`;
  return `${payload}.${sign(tokenKey(env), payload)}`;
}

const TOKEN =
  /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{1,15})\.([\w-]{43})$/;

/** The token of a request when its signature is valid; null when it is missing, malformed or forged. */
export function readToken(headers: Headers, env: ParticipantEnv): ParticipantAuth | null {
  const header = headers.get('authorization') ?? '';
  const bearer = /^Bearer +(\S+)$/i.exec(header.trim());
  const match = TOKEN.exec(bearer?.[1] ?? '');
  if (!match) return null;
  const [, id = '', experimentId = '', issued = '', signature = ''] = match;
  if (!sameSignature(signature, sign(tokenKey(env), `v1.${id}.${experimentId}.${issued}`))) return null;
  return { id, experimentId };
}

/**
 * The participant a request speaks for: a token with a valid signature whose participant still
 * exists in the token's experiment, checked against the database's clock. 'expired' from 2 hours
 * after their window's session end (401 token_expired); null for anything else (401 token_invalid).
 */
export async function readParticipantAuth(
  headers: Headers,
  db: Queryable,
  env: ParticipantEnv,
): Promise<ParticipantAuth | 'expired' | null> {
  const claims = readToken(headers, env);
  if (!claims) return null;
  const { rows } = await db.query<{ expired: boolean }>(
    `SELECT clock_timestamp() > w.session_ends_at + make_interval(hours => $3::int) AS expired
       FROM participants p
       JOIN participation_windows w ON w.id = p.window_id
      WHERE p.id = $1 AND p.experiment_id = $2`,
    [claims.id, claims.experimentId, TOKEN_HOURS_AFTER_SESSION],
  );
  const row = rows[0];
  if (!row) return null;
  return row.expired ? 'expired' : claims;
}
