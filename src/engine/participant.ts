/**
 * The rules of entry and waiting: identifiers (rule 12, Q24), the comprehension check (rule 10),
 * participation windows (spec section 10, Q9, Q33), the concurrent cap (rule 16, Q14) and the
 * waiting drop (rule 9, Q21). Pure functions: the handlers read the rows and `now` from the
 * database and apply what these return. Every time limit passes only once it is exceeded (Q25).
 */
import { WAITING_SILENCE_MS } from './constants.js';

// Identifiers (rule 12, Q24)

/** At most this many characters (code points), as participants_identifier_normalized allows. */
export const IDENTIFIER_MAX_LENGTH = 64;

/**
 * Code points an identifier may not hold (Q24): control and invisible characters, every space
 * but U+0020, and ';'. The same set as participants_identifier_normalized in
 * db/migrations/0003_participants.sql, written as ranges so that no invisible character appears
 * in this file.
 */
export const IDENTIFIER_FORBIDDEN: ReadonlyArray<readonly [number, number]> = [
  [0x01, 0x1f],
  [0x3b, 0x3b],
  [0x7f, 0xa0],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x1680, 0x1680],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x2000, 0x200f],
  [0x2028, 0x202f],
  [0x205f, 0x206f],
  [0x3000, 0x3000],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

/**
 * Direction marks that phones and copied Hebrew text add without showing them: U+061C, U+200E,
 * U+200F, U+202A to U+202E and U+2066 to U+2069. The join form removes them before sending. The
 * server does not: it refuses them like any other invisible character (Q24).
 */
export const DIRECTION_MARKS: ReadonlyArray<readonly [number, number]> = [
  [0x61c, 0x61c],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

function inRanges(codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  return ranges.some(([from, to]) => codePoint >= from && codePoint <= to);
}

function codePoints(text: string): number[] {
  return Array.from(text, (character) => character.codePointAt(0) ?? 0);
}

/**
 * Rule 12, Q24: the identifier trimmed and lowercased, or null when the result is empty, longer
 * than 64 characters, or holds a forbidden character. U+0000 and lone surrogates are refused too:
 * Postgres text cannot store them.
 */
export function normalizeIdentifier(raw: string): string | null {
  const identifier = raw.trim().toLowerCase();
  const points = codePoints(identifier);
  if (points.length === 0 || points.length > IDENTIFIER_MAX_LENGTH) return null;
  const refused = points.some(
    (point) => point === 0 || (point >= 0xd800 && point <= 0xdfff) || inRanges(point, IDENTIFIER_FORBIDDEN),
  );
  return refused ? null : identifier;
}

/** The text without direction marks, for the join form to send. */
export function stripDirectionMarks(text: string): string {
  return Array.from(text)
    .filter((character) => !inRanges(character.codePointAt(0) ?? 0, DIRECTION_MARKS))
    .join('');
}

// The comprehension check (rule 10, Q18)

/** Rule 10: a second failed attempt excludes the participant. */
export const MAX_QUIZ_ATTEMPTS = 2;

/** What grading needs from one question; the correct index never leaves the server. */
export interface QuizKey {
  option_count: number;
  correct_index: number;
}

export interface QuizGrade {
  /** Per question, in order: whether its answer is correct. Stored, never sent to the participant. */
  correct: boolean[];
  correct_count: number;
  question_count: number;
  /** Every answer is correct; a game with no questions passes (Q10 keeps that from approval). */
  passed: boolean;
}

/** The grade of one attempt, or null when the answers are not one option index per question. */
export function gradeQuiz(keys: readonly QuizKey[], answers: readonly number[]): QuizGrade | null {
  if (answers.length !== keys.length) return null;
  const correct: boolean[] = [];
  for (const [index, key] of keys.entries()) {
    const answer = answers[index] as number;
    if (!Number.isInteger(answer) || answer < 0 || answer >= key.option_count) return null;
    correct.push(answer === key.correct_index);
  }
  const count = correct.filter(Boolean).length;
  return { correct, correct_count: count, question_count: keys.length, passed: count === keys.length };
}

/**
 * Where a graded attempt leaves the participant: the matching pool after a pass, back to the
 * instructions after a first failure (Q18), excluded with quiz_failed after a second (rule 10).
 */
export function quizOutcome(attempt: number, passed: boolean): 'waiting' | 'retry' | 'excluded' {
  if (passed) return 'waiting';
  return attempt >= MAX_QUIZ_ATTEMPTS ? 'excluded' : 'retry';
}

// Participation windows (spec section 10, Q9, Q33)

/** The participation_windows columns these rules read. */
export interface WindowTimes {
  join_opens_at: Date;
  join_closes_at: Date;
  session_ends_at: Date;
}

/**
 * The window open for joining at `now`, from its opening to its closing with both ends included
 * (Q25), and the next window to open after `now`. Windows never overlap (Q33), so at most one is
 * open.
 */
export function windowsAt<W extends WindowTimes>(windows: readonly W[], now: Date): { open: W | null; next: W | null } {
  const at = now.getTime();
  const sorted = [...windows].sort((a, b) => a.join_opens_at.getTime() - b.join_opens_at.getTime());
  const open = sorted.find((w) => w.join_opens_at.getTime() <= at && at <= w.join_closes_at.getTime()) ?? null;
  const next = sorted.find((w) => w.join_opens_at.getTime() > at) ?? null;
  return { open, next };
}

// The waiting drop (rule 9, Q9, Q21)

/** What rule 9 reads about a waiting participant. */
export interface WaitingParticipant {
  last_seen_at: Date | null;
  /** When their last interaction ended; the heartbeat is cleared then (Q21). */
  last_ended_at: Date | null;
  created_at: Date;
  /** Their own window's session end (Q9). */
  session_ends_at: Date;
}

/**
 * Rule 9: a waiting participant leaves as left_while_waiting once their own window's session has
 * ended, or once their heartbeat is over 5 minutes old. While the heartbeat is cleared after an
 * interaction (Q21), the 5 minutes count from that interaction's end.
 */
export function leftWhileWaiting(participant: WaitingParticipant, now: Date): boolean {
  const at = now.getTime();
  if (at > participant.session_ends_at.getTime()) return true;
  const since = participant.last_seen_at ?? participant.last_ended_at ?? participant.created_at;
  return at - since.getTime() > WAITING_SILENCE_MS;
}

// The concurrent cap (rule 16, Q14)

export type ParticipantStatus = 'entering' | 'waiting' | 'playing' | 'done' | 'excluded' | 'dropped';

/** Q14: an entering participant counts while their last call is at most 5 minutes old. */
export const ENTERING_ACTIVE_MS = 300_000;

/** What the cap reads about one participant, with their own window's session end. */
export interface CapParticipant extends WaitingParticipant {
  status: ParticipantStatus;
}

/**
 * Q14: participants who are waiting or playing count, and those still entering whose last call
 * (join, session or quiz) is at most 5 minutes old, by coalesce(last_seen_at, created_at). Each
 * counts only until their own window's session ends. A waiting participant whom rule 9 has
 * already ended does not count, even before the sweep records it.
 */
export function countsTowardCap(participant: CapParticipant, now: Date): boolean {
  const at = now.getTime();
  if (at > participant.session_ends_at.getTime()) return false;
  if (participant.status === 'playing') return true;
  if (participant.status === 'waiting') return !leftWhileWaiting(participant, now);
  if (participant.status !== 'entering') return false;
  return at - (participant.last_seen_at ?? participant.created_at).getTime() <= ENTERING_ACTIVE_MS;
}

/** Rule 16: whether one more participant would pass the cap. */
export function isFull(participants: readonly CapParticipant[], cap: number, now: Date): boolean {
  return participants.filter((participant) => countsTowardCap(participant, now)).length >= cap;
}
