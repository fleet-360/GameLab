// Entry and waiting rules: identifiers (rule 12, Q24), the quiz (rule 10), windows (Q33), the cap
// (rule 16, Q14) and the waiting drop (rule 9, Q21), each limit pinned on both sides (Q25).
import { describe, expect, it } from 'vitest';
import {
  countsTowardCap,
  DIRECTION_MARKS,
  ENTERING_ACTIVE_MS,
  gradeQuiz,
  IDENTIFIER_FORBIDDEN,
  IDENTIFIER_MAX_LENGTH,
  isFull,
  leftWhileWaiting,
  normalizeIdentifier,
  quizOutcome,
  stripDirectionMarks,
  WAITING_SILENCE_MS,
  windowsAt,
  type CapParticipant,
  type WaitingParticipant,
} from '../../src/engine/index.js';
import { at, sec } from '../helpers/engine.js';

const char = (codePoint: number): string => String.fromCodePoint(codePoint);

describe('identifiers (rule 12, Q24)', () => {
  it('trims and lowercases', () => {
    expect(normalizeIdentifier('  Student-7 ')).toBe('student-7');
    expect(normalizeIdentifier('ABC')).toBe(normalizeIdentifier('abc'));
    expect(normalizeIdentifier('ישראל ישראלי')).toBe('ישראל ישראלי');
    expect(normalizeIdentifier("o'brien, dana@example.com")).toBe("o'brien, dana@example.com");
  });

  it('removes any outer white space, the no-break space included, before checking', () => {
    expect(normalizeIdentifier(`${char(0xa0)}a1${char(0x3000)}\n`)).toBe('a1');
  });

  it('refuses an empty identifier and one over 64 characters', () => {
    expect(normalizeIdentifier('')).toBeNull();
    expect(normalizeIdentifier('   ')).toBeNull();
    expect(normalizeIdentifier('x'.repeat(IDENTIFIER_MAX_LENGTH))).toBe('x'.repeat(64));
    expect(normalizeIdentifier('x'.repeat(IDENTIFIER_MAX_LENGTH + 1))).toBeNull();
  });

  it('counts characters, not UTF-16 units', () => {
    const emoji = char(0x1f600);
    expect(normalizeIdentifier(emoji.repeat(64))).toBe(emoji.repeat(64));
    expect(normalizeIdentifier(emoji.repeat(65))).toBeNull();
  });

  it('refuses every forbidden character inside the identifier, and accepts the neighbours outside the set', () => {
    for (const [from, to] of IDENTIFIER_FORBIDDEN) {
      for (const point of [from, to]) expect(normalizeIdentifier(`a${char(point)}b`), point.toString(16)).toBeNull();
      for (const point of [from - 1, to + 1]) {
        const inside = IDENTIFIER_FORBIDDEN.some(([f, t]) => point >= f && point <= t);
        if (!inside && point > 0x20) expect(normalizeIdentifier(`a${char(point)}b`), point.toString(16)).not.toBeNull();
      }
    }
  });

  it('accepts an inner U+0020 and refuses ;, NUL and lone surrogates', () => {
    expect(normalizeIdentifier('a b')).toBe('a b');
    expect(normalizeIdentifier('a;b')).toBeNull();
    expect(normalizeIdentifier(`a${char(0)}b`)).toBeNull();
    expect(normalizeIdentifier(`a${String.fromCharCode(0xd800)}b`)).toBeNull();
    expect(normalizeIdentifier(`a${String.fromCharCode(0xdfff)}b`)).toBeNull();
  });

  it('refuses direction marks, which the form strips before sending', () => {
    for (const [from, to] of DIRECTION_MARKS) {
      for (let point = from; point <= to; point += 1) {
        expect(normalizeIdentifier(`${char(point)}123`)).toBeNull();
        expect(normalizeIdentifier(stripDirectionMarks(`${char(point)}123${char(point)}`))).toBe('123');
      }
    }
  });

  it('strips only direction marks', () => {
    const text = `a${char(0x200e)}b${char(0x200b)}c${char(0x2069)}`;
    expect(stripDirectionMarks(text)).toBe(`ab${char(0x200b)}c`);
    expect(stripDirectionMarks('ישראל')).toBe('ישראל');
  });
});

describe('the comprehension check (rule 10)', () => {
  const keys = [
    { option_count: 2, correct_index: 1 },
    { option_count: 3, correct_index: 0 },
  ];

  it('passes only when every answer is correct', () => {
    expect(gradeQuiz(keys, [1, 0])).toEqual({ correct: [true, true], correct_count: 2, question_count: 2, passed: true });
    expect(gradeQuiz(keys, [0, 0])).toEqual({ correct: [false, true], correct_count: 1, question_count: 2, passed: false });
    expect(gradeQuiz(keys, [0, 2])).toEqual({ correct: [false, false], correct_count: 0, question_count: 2, passed: false });
  });

  it('refuses answers that are not one option index per question', () => {
    expect(gradeQuiz(keys, [1])).toBeNull();
    expect(gradeQuiz(keys, [1, 0, 0])).toBeNull();
    expect(gradeQuiz(keys, [2, 0])).toBeNull();
    expect(gradeQuiz(keys, [1, -1])).toBeNull();
    expect(gradeQuiz(keys, [1, 0.5])).toBeNull();
  });

  it('passes an empty quiz (Q10 keeps such games from approval)', () => {
    expect(gradeQuiz([], [])).toEqual({ correct: [], correct_count: 0, question_count: 0, passed: true });
  });

  it('sends a first failure back to the instructions and excludes after the second (Q18)', () => {
    expect(quizOutcome(1, true)).toBe('waiting');
    expect(quizOutcome(2, true)).toBe('waiting');
    expect(quizOutcome(1, false)).toBe('retry');
    expect(quizOutcome(2, false)).toBe('excluded');
  });
});

describe('participation windows (spec section 10, Q33)', () => {
  const window = (index: number, opens: number) => ({
    index,
    join_opens_at: at(sec(opens)),
    join_closes_at: at(sec(opens + 900)),
    session_ends_at: at(sec(opens + 900 + 3600)),
  });
  const windows = [window(1, 10_000), window(0, 0), window(2, 20_000)];

  it('finds the open window, both ends included (Q25), and the next one', () => {
    expect(windowsAt(windows, at(sec(-1)))).toEqual({ open: null, next: windows[1] });
    expect(windowsAt(windows, at(0)).open?.index).toBe(0);
    expect(windowsAt(windows, at(sec(900))).open?.index).toBe(0);
    expect(windowsAt(windows, at(sec(900) + 1))).toEqual({ open: null, next: windows[0] });
    const second = windowsAt(windows, at(sec(10_500)));
    expect([second.open?.index, second.next?.index]).toEqual([1, 2]);
    expect(windowsAt(windows, at(sec(30_000)))).toEqual({ open: null, next: null });
    expect(windowsAt([], at(0))).toEqual({ open: null, next: null });
  });
});

describe('the cap (rule 16, Q14)', () => {
  const NOW = at(sec(1000));
  const ENDS = at(sec(2000));
  const person = (status: CapParticipant['status'], seenAgo: number | null, options: { createdAgo?: number; ends?: Date } = {}): CapParticipant => ({
    status,
    last_seen_at: seenAgo === null ? null : new Date(NOW.getTime() - seenAgo),
    last_ended_at: null,
    created_at: new Date(NOW.getTime() - (options.createdAgo ?? sec(600))),
    session_ends_at: options.ends ?? ENDS,
  });

  it('counts playing participants whatever their heartbeat', () => {
    expect(countsTowardCap(person('playing', null), NOW)).toBe(true);
    expect(countsTowardCap(person('playing', sec(900)), NOW)).toBe(true);
  });

  it('counts waiting participants until rule 9 ends their wait, before the sweep records it', () => {
    expect(countsTowardCap(person('waiting', WAITING_SILENCE_MS), NOW)).toBe(true);
    expect(countsTowardCap(person('waiting', WAITING_SILENCE_MS + 1), NOW)).toBe(false);
  });

  it('counts entering participants while their last call is at most 5 minutes old', () => {
    expect(countsTowardCap(person('entering', ENTERING_ACTIVE_MS), NOW)).toBe(true);
    expect(countsTowardCap(person('entering', ENTERING_ACTIVE_MS + 1), NOW)).toBe(false);
    expect(countsTowardCap(person('entering', null, { createdAgo: ENTERING_ACTIVE_MS }), NOW)).toBe(true);
    expect(countsTowardCap(person('entering', null, { createdAgo: ENTERING_ACTIVE_MS + 1 }), NOW)).toBe(false);
  });

  it('never counts finished, excluded or dropped participants', () => {
    for (const status of ['done', 'excluded', 'dropped'] as const) expect(countsTowardCap(person(status, 0), NOW)).toBe(false);
  });

  it("counts each only until their own window's session ends", () => {
    expect(countsTowardCap(person('waiting', 0, { ends: NOW }), NOW)).toBe(true);
    expect(countsTowardCap(person('waiting', 0, { ends: new Date(NOW.getTime() - 1) }), NOW)).toBe(false);
  });

  it('is full when the counted participants reach the cap', () => {
    const list = [person('waiting', 0), person('playing', 0), person('entering', sec(400)), person('done', 0)];
    expect(isFull(list, 2, NOW)).toBe(true);
    expect(isFull(list, 3, NOW)).toBe(false);
    expect(isFull([], 2, NOW)).toBe(false);
  });
});

describe('the waiting drop (rule 9, Q21)', () => {
  const NOW = at(sec(5000));
  const waiting = (options: Partial<WaitingParticipant>): WaitingParticipant => ({
    last_seen_at: null,
    last_ended_at: null,
    created_at: at(0),
    session_ends_at: at(sec(9000)),
    ...options,
  });
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  it('drops after 5 minutes without a heartbeat, not at exactly 5 minutes (Q25)', () => {
    expect(leftWhileWaiting(waiting({ last_seen_at: ago(WAITING_SILENCE_MS) }), NOW)).toBe(false);
    expect(leftWhileWaiting(waiting({ last_seen_at: ago(WAITING_SILENCE_MS + 1) }), NOW)).toBe(true);
  });

  it('counts from the end of the last interaction while the heartbeat is cleared (Q21)', () => {
    expect(leftWhileWaiting(waiting({ last_ended_at: ago(WAITING_SILENCE_MS) }), NOW)).toBe(false);
    expect(leftWhileWaiting(waiting({ last_ended_at: ago(WAITING_SILENCE_MS + 1) }), NOW)).toBe(true);
    expect(leftWhileWaiting(waiting({ last_seen_at: ago(0), last_ended_at: ago(WAITING_SILENCE_MS * 2) }), NOW)).toBe(false);
  });

  it('falls back to the join time when there is neither', () => {
    expect(leftWhileWaiting(waiting({ created_at: ago(WAITING_SILENCE_MS) }), NOW)).toBe(false);
    expect(leftWhileWaiting(waiting({ created_at: ago(WAITING_SILENCE_MS + 1) }), NOW)).toBe(true);
  });

  it("drops once the participant's own window's session has ended (Q9)", () => {
    expect(leftWhileWaiting(waiting({ last_seen_at: NOW, session_ends_at: NOW }), NOW)).toBe(false);
    expect(leftWhileWaiting(waiting({ last_seen_at: NOW, session_ends_at: ago(1) }), NOW)).toBe(true);
  });
});
