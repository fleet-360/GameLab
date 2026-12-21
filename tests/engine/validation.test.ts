// Game validation with field-level errors, for a draft (save) and for approval (submit, with Q10).
import { describe, expect, it } from 'vitest';
import { validateConversion, validateGame, VALIDATION_TEXT, type FieldError } from '../../src/engine/index.js';

function game(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: '  דילמת האסיר ',
    description: 'תיאור',
    actions1: [' שיתוף', 'בגידה '],
    actions2: ['שיתוף', 'בגידה'],
    payoffs: [
      { a1: 1, a2: 1, p1: 1, p2: 1 },
      { a1: 0, a2: 0, p1: 3, p2: 3 },
      { a1: 1, a2: 0, p1: 5, p2: 0 },
      { a1: 0, a2: 1, p1: 0, p2: 5 },
    ],
    conversion: 0.1,
    instructions: '<p>בחרו פעולה.</p>',
    show_table: false,
    questions: [{ question: ' מה מקבל כל שחקן אם שניהם משתפים? ', options: [' 3 ', '5'], correct_index: 0 }],
    ...overrides,
  };
}

/** The errors of an invalid game, as [field, code] pairs. */
function errors(input: unknown, purpose: 'save' | 'submit' = 'save'): Array<[string, string]> {
  const result = validateGame(input, purpose);
  if (result.ok) return [];
  return result.errors.map((e: FieldError) => [e.field, e.code]);
}

describe('a valid game', () => {
  it('passes for approval, normalised: trimmed texts, payoffs in order, conversion as text', () => {
    const result = validateGame(game(), 'submit');
    expect(result).toEqual({
      ok: true,
      game: {
        title: 'דילמת האסיר',
        description: 'תיאור',
        actions1: ['שיתוף', 'בגידה'],
        actions2: ['שיתוף', 'בגידה'],
        payoffs: [
          { a1: 0, a2: 0, p1: 3, p2: 3 },
          { a1: 0, a2: 1, p1: 0, p2: 5 },
          { a1: 1, a2: 0, p1: 5, p2: 0 },
          { a1: 1, a2: 1, p1: 1, p2: 1 },
        ],
        conversion: '0.1',
        instructions: '<p>בחרו פעולה.</p>',
        show_table: false,
        questions: [{ question: 'מה מקבל כל שחקן אם שניהם משתפים?', options: ['3', '5'], correct_index: 0 }],
      },
    });
  });

  it('may leave out the optional fields', () => {
    const result = validateGame(game({ description: undefined, show_table: undefined, questions: undefined, instructions: undefined }), 'save');
    expect(result.ok && result.game).toMatchObject({ description: '', show_table: true, questions: [], instructions: '' });
  });

  it('accepts a 3x4 game with negative and fractional payoffs, and a conversion as text', () => {
    const payoffs = [0, 1, 2].flatMap((a1) => [0, 1, 2, 3].map((a2) => ({ a1, a2, p1: -a1 - 0.25, p2: a2 })));
    expect(errors(game({ actions1: ['א', 'ב', 'ג'], actions2: ['1', '2', '3', '4'], payoffs, conversion: ' 0.001234 ' }))).toEqual([]);
  });

  it('accepts the payoff bounds themselves', () => {
    const payoffs = [0, 1].flatMap((a1) => [0, 1].map((a2) => ({ a1, a2, p1: 100000, p2: -100000 })));
    expect(errors(game({ payoffs, conversion: 100 }))).toEqual([]);
  });

  it('turns -0 into 0', () => {
    const payoffs = [0, 1].flatMap((a1) => [0, 1].map((a2) => ({ a1, a2, p1: -0, p2: 0 })));
    const result = validateGame(game({ payoffs }), 'save');
    expect(result.ok && Object.is(result.game.payoffs[0]?.p1, 0)).toBe(true);
  });
});

describe('for approval (submit)', () => {
  it('needs instructions with visible text', () => {
    for (const instructions of ['', '<p><br></p>', '<p>&nbsp;</p>', '   ']) {
      expect(errors(game({ instructions }), 'submit')).toEqual([['instructions', 'required']]);
      expect(errors(game({ instructions }), 'save')).toEqual([]);
    }
  });

  it('needs at least one comprehension question (Q10)', () => {
    expect(errors(game({ questions: [] }), 'submit')).toEqual([['questions', 'too_few']]);
    expect(errors(game({ questions: undefined }), 'submit')).toEqual([['questions', 'too_few']]);
    expect(errors(game({ questions: [] }), 'save')).toEqual([]);
  });

  it('gives each error its Hebrew text', () => {
    const result = validateGame(game({ questions: [], instructions: '' }), 'submit');
    expect(result.ok ? [] : result.errors).toEqual([
      { field: 'instructions', code: 'required', message: VALIDATION_TEXT.instructions_required },
      { field: 'questions', code: 'too_few', message: VALIDATION_TEXT.questions_required },
    ]);
  });
});

describe('field errors', () => {
  it('refuses a body that is not an object', () => {
    for (const body of [null, [], 'x', 3]) expect(errors(body)).toEqual([['', 'invalid']]);
  });

  it('title', () => {
    expect(errors(game({ title: '   ' }))).toEqual([['title', 'required']]);
    expect(errors(game({ title: undefined }))).toEqual([['title', 'required']]);
    expect(errors(game({ title: 5 }))).toEqual([['title', 'invalid']]);
  });

  it('description, instructions and show_table types', () => {
    expect(errors(game({ description: 1, instructions: [], show_table: 'yes' }))).toEqual([
      ['description', 'invalid'],
      ['instructions', 'invalid'],
      ['show_table', 'invalid'],
    ]);
  });

  it('text the database cannot store: a NUL character or an unpaired surrogate, in any text field', () => {
    const nul = `א${String.fromCharCode(0)}ב`;
    const lone = `א${String.fromCharCode(0xd800)}`;
    const q = { question: 'ש', options: ['א', 'ב'], correct_index: 0 };
    expect(errors(game({ title: nul }))).toEqual([['title', 'invalid']]);
    expect(errors(game({ title: lone }))).toEqual([['title', 'invalid']]);
    expect(errors(game({ description: nul, instructions: lone }))).toEqual([
      ['description', 'invalid'],
      ['instructions', 'invalid'],
    ]);
    expect(errors(game({ actions1: [nul, 'ב'] }))).toEqual([['actions1.0', 'invalid']]);
    expect(errors(game({ questions: [{ ...q, question: nul, options: ['א', lone] }] }))).toEqual([
      ['questions.0.question', 'invalid'],
      ['questions.0.options.1', 'invalid'],
    ]);
    // A lone low surrogate, a pair in the wrong order and a lone high one at the start.
    const low = String.fromCharCode(0xdc00);
    const high = String.fromCharCode(0xd800);
    expect(errors(game({ title: `משחק${low}`, actions2: [`א${low}`, 'ב'] }))).toEqual([
      ['title', 'invalid'],
      ['actions2.0', 'invalid'],
    ]);
    expect(errors(game({ description: `${high}א`, questions: [{ ...q, options: ['א', `${low}${high}`] }] }))).toEqual([
      ['description', 'invalid'],
      ['questions.0.options.1', 'invalid'],
    ]);
    const result = validateGame(game({ title: nul }), 'save');
    expect(result.ok ? null : result.errors[0]?.message).toBe(VALIDATION_TEXT.text_unstorable);
    // A surrogate pair is one character, such as an emoji: stored as sent.
    expect(errors(game({ title: `משחק ${String.fromCodePoint(0x1f3b2)}` }))).toEqual([]);
  });

  it('actions: 2 to 4 per player, each named, distinct within the player', () => {
    expect(errors(game({ actions1: ['רק אחת'], payoffs: [] }))).toEqual([['actions1', 'too_few']]);
    expect(errors(game({ actions2: ['1', '2', '3', '4', '5'], payoffs: [] }))).toEqual([['actions2', 'too_many']]);
    expect(errors(game({ actions1: ['א', '  '] }))).toEqual([['actions1.1', 'required']]);
    expect(errors(game({ actions2: ['א', ' א '] }))).toEqual([['actions2.1', 'duplicate']]);
    expect(errors(game({ actions1: 'א,ב', payoffs: [] }))).toEqual([['actions1', 'invalid']]);
    expect(errors(game({ actions1: ['א', 7] }))).toEqual([['actions1.1', 'invalid']]);
  });

  it('payoffs: one cell per action pair', () => {
    const cells = (game().payoffs as unknown[]).slice(0, 3);
    expect(errors(game({ payoffs: cells }))).toEqual([['payoffs.0.1', 'missing']]);
    const twice = [...(game().payoffs as unknown[]), { a1: 0, a2: 0, p1: 9, p2: 9 }];
    expect(errors(game({ payoffs: twice }))).toEqual([['payoffs.0.0', 'duplicate']]);
    const outside = [...(game().payoffs as unknown[]), { a1: 2, a2: 0, p1: 1, p2: 1 }];
    expect(errors(game({ payoffs: outside }))).toEqual([['payoffs.4', 'out_of_range']]);
    expect(errors(game({ payoffs: [...cells, { a1: 0.5, a2: 1, p1: 1, p2: 1 }] }))).toEqual([
      ['payoffs.3', 'invalid'],
      ['payoffs.0.1', 'missing'],
    ]);
    expect(errors(game({ payoffs: [...cells, 'x'] }))).toEqual([
      ['payoffs.3', 'invalid'],
      ['payoffs.0.1', 'missing'],
    ]);
    expect(errors(game({ payoffs: {} }))).toEqual([['payoffs', 'invalid']]);
  });

  it('payoffs: numbers within 100,000 points with at most 2 decimals (Q28)', () => {
    const withCell = (p1: unknown, p2: unknown = 0): unknown[] => [
      { a1: 0, a2: 0, p1, p2 },
      ...(game().payoffs as Array<{ a1: number; a2: number }>).filter((c) => c.a1 !== 0 || c.a2 !== 0),
    ];
    expect(errors(game({ payoffs: withCell('3') }))).toEqual([['payoffs.0.0.p1', 'not_a_number']]);
    expect(errors(game({ payoffs: withCell(Number.NaN, Number.POSITIVE_INFINITY) }))).toEqual([
      ['payoffs.0.0.p1', 'not_a_number'],
      ['payoffs.0.0.p2', 'not_a_number'],
    ]);
    expect(errors(game({ payoffs: withCell(undefined) }))).toEqual([['payoffs.0.0.p1', 'not_a_number']]);
    expect(errors(game({ payoffs: withCell(100000.01) }))).toEqual([['payoffs.0.0.p1', 'out_of_range']]);
    expect(errors(game({ payoffs: withCell(0, -100001) }))).toEqual([['payoffs.0.0.p2', 'out_of_range']]);
    expect(errors(game({ payoffs: withCell(1.234) }))).toEqual([['payoffs.0.0.p1', 'too_precise']]);
    expect(errors(game({ payoffs: withCell(0.1 + 0.2) }))).toEqual([['payoffs.0.0.p1', 'too_precise']]);
    expect(errors(game({ payoffs: withCell(1e-7) }))).toEqual([['payoffs.0.0.p1', 'too_precise']]);
  });

  it('checks the cells it can even when an action list is unusable', () => {
    expect(errors(game({ actions1: 'x', payoffs: [{ a1: 0, a2: 0, p1: 'x', p2: 1 }] }))).toEqual([
      ['actions1', 'invalid'],
      ['payoffs.0.0.p1', 'not_a_number'],
    ]);
  });

  it('conversion: from 0.001 to 100 shekels per point, at most 6 decimals (Q28)', () => {
    expect(errors(game({ conversion: 0.001 }))).toEqual([]);
    expect(errors(game({ conversion: '0.001000' }))).toEqual([]);
    expect(errors(game({ conversion: 0.000999 }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: '0.0005' }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: 0 }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: -0.5 }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: '-0.5' }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: 100.5 }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: 0.0000001 }))).toEqual([['conversion', 'out_of_range']]);
    expect(errors(game({ conversion: '0.0012345' }))).toEqual([['conversion', 'too_precise']]);
    expect(errors(game({ conversion: '0.1234567' }))).toEqual([['conversion', 'too_precise']]);
    expect(errors(game({ conversion: 0.1 + 0.2 }))).toEqual([['conversion', 'too_precise']]);
    for (const conversion of ['abc', '1e2', '', undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(errors(game({ conversion }))).toEqual([['conversion', 'not_a_number']]);
    }
    const messages = (conversion: unknown): string[] => {
      const result = validateGame(game({ conversion }), 'save');
      return result.ok ? [] : result.errors.map((e) => e.message);
    };
    expect(messages('0.0009')).toEqual([VALIDATION_TEXT.conversion_too_low]);
    expect(messages('abc')).toEqual([VALIDATION_TEXT.conversion_not_a_number]);
  });

  it('questions: text, at least two answers, a correct answer among them', () => {
    expect(errors(game({ questions: [{ question: ' ', options: ['א', 'ב'], correct_index: 0 }] }))).toEqual([['questions.0.question', 'required']]);
    expect(errors(game({ questions: [{ question: 'ש', options: ['א'], correct_index: 0 }] }))).toEqual([['questions.0.options', 'too_few']]);
    expect(errors(game({ questions: [{ question: 'ש', options: ['א', ''], correct_index: 0 }] }))).toEqual([['questions.0.options.1', 'required']]);
    expect(errors(game({ questions: [{ question: 'ש', options: ['א', 'ב'], correct_index: 2 }] }))).toEqual([['questions.0.correct_index', 'out_of_range']]);
    expect(errors(game({ questions: [{ question: 'ש', options: ['א', 'ב'], correct_index: 0.5 }] }))).toEqual([['questions.0.correct_index', 'out_of_range']]);
    expect(errors(game({ questions: [{ question: 'ש', options: 'א', correct_index: 0 }] }))).toEqual([
      ['questions.0.options', 'invalid'],
      ['questions.0.correct_index', 'out_of_range'],
    ]);
    expect(errors(game({ questions: ['x'] }))).toEqual([['questions.0', 'invalid']]);
    expect(errors(game({ questions: 'x' }))).toEqual([['questions', 'invalid']]);
  });

  it('questions: at most 20 per game and at most 6 answers each, as in the editor', () => {
    const q = { question: 'ש', options: ['א', 'ב'], correct_index: 0 };
    expect(errors(game({ questions: Array.from({ length: 20 }, () => q) }))).toEqual([]);
    expect(errors(game({ questions: Array.from({ length: 21 }, () => q) }))).toEqual([['questions', 'too_many']]);
    expect(errors(game({ questions: [{ ...q, options: ['1', '2', '3', '4', '5', '6'] }] }))).toEqual([]);
    expect(errors(game({ questions: [{ ...q, options: ['1', '2', '3', '4', '5', '6', '7'] }] }))).toEqual([['questions.0.options', 'too_many']]);
  });

  it('reports every problem at once', () => {
    expect(errors(game({ title: '', actions2: ['א', 'א'], conversion: 0, payoffs: [] }), 'submit')).toEqual([
      ['title', 'required'],
      ['actions2.1', 'duplicate'],
      ['payoffs.0.0', 'missing'],
      ['payoffs.0.1', 'missing'],
      ['payoffs.1.0', 'missing'],
      ['payoffs.1.1', 'missing'],
      ['conversion', 'out_of_range'],
    ]);
  });
});

describe('validateConversion: the conversion rate of an experiment, with the game bounds (Q28)', () => {
  it('returns the trimmed text of a valid rate', () => {
    expect(validateConversion(' 0.25 ')).toEqual({ ok: true, conversion: '0.25' });
    expect(validateConversion(2)).toEqual({ ok: true, conversion: '2' });
  });

  it.each([
    ['abc', 'not_a_number'],
    [0.0001, 'out_of_range'],
    ['100.1', 'out_of_range'],
    ['0.1234567', 'too_precise'],
  ])('refuses %s (%s), on the field it is given', (value, code) => {
    expect(validateConversion(value, 'rate')).toEqual({
      ok: false,
      error: { field: 'rate', code, message: expect.any(String) as string },
    });
  });
});
