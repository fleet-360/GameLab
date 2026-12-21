/**
 * Checks for the three export files, shared by the export tests and the simulation harness:
 * parse a file with a CSV parser (csv-parse), check its BOM, CRLF line ends and header against
 * the column lists in CLAUDE.md (copied here on purpose, so the server is checked against the
 * document and not against itself), then check every item of spec section 13 against the columns
 * that record it. Section 13 is referred to by item number only; this repository is public.
 */
import type { Options } from 'csv-parse';
import { parse } from 'csv-parse/sync';
import { paymentAmount } from '../../src/engine/index.js';

/** CLAUDE.md, "Export columns", in order. */
export const EXPECTED_COLUMNS = {
  'participants.csv': [
    'participant_id', 'experiment_id', 'experiment_title', 'identifier', 'window_index', 'quiz_attempts',
    'quiz_passed', 'status', 'completed_interactions', 'payment_interaction_id', 'payment_amount',
    'excluded_reason', 'reason', 'last_seen_at', 'created_date', 'game_id', 'game_title',
  ],
  'interactions.csv': [
    'interaction_id', 'experiment_id', 'interaction_number', 'is_test', 'status', 'mode', 'window_index',
    'participant1_id', 'participant1_identifier', 'participant2_id', 'participant2_identifier', 'pair_id',
    'first_mover', 'initial_action1_index', 'initial_action1', 'initial_action2_index', 'initial_action2',
    'final_action1_index', 'final_action1', 'final_action2_index', 'final_action2', 'final_payoff1',
    'final_payoff2', 'change_count', 'started_at', 'ended_at', 'end_reason', 'participant1_interaction_number',
    'participant1_is_test', 'participant2_interaction_number', 'participant2_is_test', 'game_id', 'game_title',
  ],
  'events.csv': [
    'event_id', 'interaction_id', 'interaction_number', 'experiment_id', 'participant_id',
    'participant_identifier', 'event_type', 'action_index', 'action_label', 'is_timeout', 'seen_at',
    'decision_ms', 'sequence', 'timestamp', 'participant_interaction_number', 'participant_is_test', 'game_id',
    'game_title',
  ],
} as const;

export type ExportFileName = keyof typeof EXPECTED_COLUMNS;
export type CsvRow = Record<string, string>;
export interface ExportFiles {
  participants: CsvRow[];
  interactions: CsvRow[];
  events: CsvRow[];
}

const BOM = String.fromCharCode(0xfeff);
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DECISION_EVENTS = new Set(['initial_choice', 'change', 'keep', 'timeout', 'timeout_second_chance', 'timeout_excluded']);
const TIMEOUT_EVENTS = new Set(['timeout', 'timeout_second_chance', 'timeout_excluded']);
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Parses one file and checks its form: the BOM once at the start, CRLF after every row (the last
 * included) and no bare LF, and exactly the CLAUDE.md header. Throws with what is wrong.
 */
export function parseExportFile(file: ExportFileName, text: string): CsvRow[] {
  if (!text.startsWith(BOM)) throw new Error(`${file}: no BOM at the start`);
  const body = text.slice(BOM.length);
  if (body.includes(BOM)) throw new Error(`${file}: a second BOM`);
  if (!body.endsWith('\r\n')) throw new Error(`${file}: the last row has no CRLF`);
  if (/(^|[^\r])\n/.test(body)) throw new Error(`${file}: a line ends in a bare LF`);
  const options: Options = { record_delimiter: '\r\n', relax_quotes: false };
  const records = parse(body, options);
  const [header, ...rows] = records;
  const expected = EXPECTED_COLUMNS[file];
  if (JSON.stringify(header) !== JSON.stringify(expected)) {
    throw new Error(`${file}: header ${JSON.stringify(header)} is not ${JSON.stringify(expected)}`);
  }
  return rows.map((cells) => Object.fromEntries(expected.map((name, i) => [name, cells[i] as string])));
}

/** Undoes the formula guard on a text cell, to compare it with the stored value. */
export function unguard(cell: string): string {
  return cell.startsWith("'") && FORMULA_START.test(cell.slice(1)) ? cell.slice(1) : cell;
}

/** The formula guard as the files apply it, for expected values. */
export function guarded(text: string): string {
  return FORMULA_START.test(text) ? `'${text}` : text;
}

export interface Spec13Item {
  /** The item's number in spec section 13. */
  readonly item: number;
  /** The file columns that record it. */
  readonly columns: readonly string[];
  /** What the check found wrong. */
  problems: string[];
  /** How many rows the check looked at: 0 means the item had nothing to check in this data. */
  checked: number;
}

export interface Spec13Context {
  experimentId: string;
  experimentTitle: string;
  /** The experiment's game: every row of every file names it (spec section 13, Q42). */
  gameId: string;
  gameTitle: string;
  /** Shekels per point, as stored. */
  conversion: string;
  /**
   * Files downloaded while play goes on. The three files are separate downloads, so an interaction
   * in progress may have moved on between them: its row is not compared with its events, and a
   * participant who passed the check between two downloads is not taken to have played unpassed.
   */
  live?: boolean;
}

/**
 * Every item of spec section 13, each with the columns that record it and a check over the files.
 * Returns all 16 items; a test fails on any problem, and may require `checked` above 0.
 */
export function checkSpec13(files: ExportFiles, context: Spec13Context): Spec13Item[] {
  const { participants, interactions, events } = files;
  const items: Spec13Item[] = [];
  const item = (n: number, columns: string[], check: (fail: (text: string) => void) => number) => {
    const problems: string[] = [];
    const checked = check((text) => problems.push(text));
    items.push({ item: n, columns, problems, checked });
  };
  const byInteraction = new Map<string, CsvRow[]>();
  for (const e of events) byInteraction.set(e.interaction_id ?? '', [...(byInteraction.get(e.interaction_id ?? '') ?? []), e]);
  const participantById = new Map(participants.map((p) => [p.participant_id, p]));
  const interactionById = new Map(interactions.map((i) => [i.interaction_id, i]));
  const isFlag = (v: string | undefined) => v === 'test' || v === 'learning';
  /** Whether an interaction's row can be compared with its events (see Spec13Context.live). */
  const settled = (i: CsvRow) => context.live !== true || i.status !== 'in_progress';

  // 1: the identifier, which also prevents a second participation.
  item(1, ['participants.identifier', 'interactions.participant1_identifier', 'interactions.participant2_identifier', 'events.participant_identifier'], (fail) => {
    const seen = new Set<string>();
    for (const p of participants) {
      if (!p.identifier) fail(`participant ${p.participant_id} has no identifier`);
      if (seen.has(p.identifier ?? '')) fail(`identifier ${p.identifier} appears twice`);
      seen.add(p.identifier ?? '');
    }
    for (const i of interactions) {
      for (const side of ['1', '2']) {
        const p = participantById.get(i[`participant${side}_id`]);
        if (!p || p.identifier !== i[`participant${side}_identifier`]) fail(`interaction ${i.interaction_id} side ${side}: identifier does not match participants.csv`);
      }
    }
    for (const e of events) {
      if (e.participant_id && participantById.get(e.participant_id)?.identifier !== e.participant_identifier) fail(`event ${e.event_id}: identifier does not match`);
    }
    return participants.length;
  });

  // 2: the game and experiment ids, on every row of every file (Q42).
  item(2, [
    'participants.experiment_id', 'participants.experiment_title', 'interactions.experiment_id', 'events.experiment_id',
    'participants.game_id', 'participants.game_title', 'interactions.game_id', 'interactions.game_title', 'events.game_id', 'events.game_title',
  ], (fail) => {
    for (const row of [...participants, ...interactions, ...events]) {
      if (row.experiment_id !== context.experimentId) fail(`a row has experiment_id ${row.experiment_id}`);
      if (row.game_id !== context.gameId) fail(`a row has game_id ${row.game_id}`);
      if (unguard(row.game_title ?? '') !== context.gameTitle) fail(`a row has game_title ${row.game_title}`);
    }
    for (const p of participants) if (unguard(p.experiment_title ?? '') !== context.experimentTitle) fail(`participant ${p.participant_id}: experiment_title ${p.experiment_title}`);
    return participants.length + interactions.length + events.length;
  });

  // 3: the participation window the participant joined in.
  item(3, ['participants.window_index', 'interactions.window_index'], (fail) => {
    for (const p of participants) if (!/^\d+$/.test(p.window_index ?? '')) fail(`participant ${p.participant_id}: window_index ${p.window_index}`);
    for (const i of interactions) {
      if (i.window_index !== participantById.get(i.participant1_id)?.window_index) fail(`interaction ${i.interaction_id}: window_index is not participant 1's`);
    }
    return participants.length;
  });

  // 4: the interaction number and whether it is learning or the test.
  item(4, ['interactions.interaction_number', 'interactions.is_test', 'interactions.participantN_interaction_number', 'interactions.participantN_is_test', 'events.participant_interaction_number', 'events.participant_is_test'], (fail) => {
    for (const i of interactions) {
      const n1 = Number(i.participant1_interaction_number), n2 = Number(i.participant2_interaction_number);
      if (!(n1 >= 1 && n2 >= 1)) fail(`interaction ${i.interaction_id}: participant numbers ${n1}, ${n2}`);
      if (Number(i.interaction_number) !== Math.min(n1, n2)) fail(`interaction ${i.interaction_id}: interaction_number is not the lower number`);
      if (![i.is_test, i.participant1_is_test, i.participant2_is_test].every(isFlag)) fail(`interaction ${i.interaction_id}: a flag is not test or learning`);
      const bothTest = i.participant1_is_test === 'test' && i.participant2_is_test === 'test';
      if ((i.is_test === 'test') !== bothTest) fail(`interaction ${i.interaction_id}: is_test is not both sides' test`);
    }
    for (const e of events) {
      const i = interactionById.get(e.interaction_id);
      if (!i) continue;
      const side = e.participant_id === i.participant1_id ? '1' : e.participant_id === i.participant2_id ? '2' : null;
      const number = side ? i[`participant${side}_interaction_number`] : '';
      const flag = side ? i[`participant${side}_is_test`] : '';
      if (e.participant_interaction_number !== number || e.participant_is_test !== flag) fail(`event ${e.event_id}: own number or flag does not match its side`);
      if (e.interaction_number !== i.interaction_number) fail(`event ${e.event_id}: interaction_number differs from the interaction's`);
    }
    return interactions.length;
  });

  // 5: the pair id in every interaction, stable for the same two participants.
  item(5, ['interactions.pair_id'], (fail) => {
    const pairs = new Map<string, string>();
    for (const i of interactions) {
      const key = [i.participant1_id, i.participant2_id].sort().join('|');
      if (!i.pair_id) fail(`interaction ${i.interaction_id}: no pair_id`);
      const known = pairs.get(key);
      if (known !== undefined && known !== i.pair_id) fail(`pair ${key} has two pair ids`);
      pairs.set(key, i.pair_id ?? '');
    }
    if (new Set(pairs.values()).size !== pairs.size) fail('two pairs share a pair_id');
    return interactions.length;
  });

  // 6: both players' initial actions, the same as their initial_choice events.
  item(6, ['interactions.initial_action1_index', 'interactions.initial_action1', 'interactions.initial_action2_index', 'interactions.initial_action2', 'events.action_label'], (fail) => {
    let checked = 0;
    for (const i of interactions) {
      if (!settled(i)) continue;
      for (const side of ['1', '2']) {
        const choice = (byInteraction.get(i.interaction_id ?? '') ?? []).find((e) => e.event_type === 'initial_choice' && e.participant_id === i[`participant${side}_id`]);
        const index = i[`initial_action${side}_index`], label = i[`initial_action${side}`];
        if (!choice) {
          if (index !== '' || label !== '') fail(`interaction ${i.interaction_id}: an initial action ${side} with no choice event`);
          continue;
        }
        checked += 1;
        if (index !== choice.action_index || label !== choice.action_label || label === '') fail(`interaction ${i.interaction_id}: initial action ${side} differs from its event`);
      }
      if (i.status === 'completed' && (i.initial_action1 === '' || i.initial_action2 === '')) fail(`completed interaction ${i.interaction_id} lacks an initial action`);
    }
    return checked;
  });

  // 7: who was drawn to change first.
  item(7, ['interactions.first_mover'], (fail) => {
    let checked = 0;
    for (const i of interactions) {
      if (!settled(i)) continue;
      const phase = (byInteraction.get(i.interaction_id ?? '') ?? []).some((e) => e.event_type === 'phase');
      if (i.mode === 'single' && i.first_mover !== '') fail(`one-shot interaction ${i.interaction_id} has a first mover`);
      if (i.mode === 'reactive' && phase) {
        checked += 1;
        if (i.first_mover !== '1' && i.first_mover !== '2') fail(`reactive interaction ${i.interaction_id} past the reveal has first_mover ${i.first_mover}`);
      }
      if (i.mode === 'reactive' && !phase && i.first_mover !== '') fail(`interaction ${i.interaction_id} has a first mover before any reveal`);
    }
    return checked;
  });

  // 8: every change of action, in order.
  item(8, ['events.event_type = change', 'events.sequence', 'events.action_index', 'events.action_label'], (fail) => {
    let checked = 0;
    for (const [id, list] of byInteraction) {
      const sequences = list.map((e) => Number(e.sequence));
      if (sequences.some((s, k) => s !== k + 1)) fail(`interaction ${id}: sequences are not 1..n in file order`);
      for (const e of list.filter((x) => x.event_type === 'change')) {
        checked += 1;
        if (e.action_index === '' || e.action_label === '' || e.is_timeout !== 'false') fail(`change ${e.event_id} lacks its action`);
      }
    }
    return checked;
  });

  // 9: every decision to keep the action unchanged.
  item(9, ['events.event_type = keep', 'events.is_timeout'], (fail) => {
    const keeps = events.filter((e) => e.event_type === 'keep');
    for (const e of keeps) if (e.is_timeout !== 'false' || !e.participant_id) fail(`keep ${e.event_id} is not an active keep of a participant`);
    return keeps.length;
  });

  // 10: a timestamp for every event, and the decision time.
  item(10, ['events.timestamp', 'events.seen_at', 'events.decision_ms'], (fail) => {
    let checked = 0;
    for (const e of events) {
      if (!ISO_UTC.test(e.timestamp ?? '')) fail(`event ${e.event_id}: timestamp ${e.timestamp}`);
      if (!DECISION_EVENTS.has(e.event_type ?? '')) continue;
      checked += 1;
      if (!ISO_UTC.test(e.seen_at ?? '') || !/^\d+$/.test(e.decision_ms ?? '')) {
        fail(`decision event ${e.event_id}: seen_at ${e.seen_at}, decision_ms ${e.decision_ms}`);
        continue;
      }
      if (Date.parse(e.timestamp ?? '') - Date.parse(e.seen_at ?? '') !== Number(e.decision_ms)) fail(`decision event ${e.event_id}: decision_ms is not timestamp minus seen_at`);
    }
    return checked;
  });

  // 11: every timeout, told apart from an active choice not to change.
  item(11, ['events.event_type = timeout, timeout_second_chance, timeout_excluded', 'events.is_timeout'], (fail) => {
    let checked = 0;
    for (const e of events) {
      if (!['true', 'false'].includes(e.is_timeout ?? '')) fail(`event ${e.event_id}: is_timeout ${e.is_timeout}`);
      if ((e.is_timeout === 'true') !== TIMEOUT_EVENTS.has(e.event_type ?? '')) fail(`event ${e.event_id}: is_timeout ${e.is_timeout} for ${e.event_type}`);
      if (TIMEOUT_EVENTS.has(e.event_type ?? '')) checked += 1;
    }
    return checked;
  });

  // 12: the final state and the final payoffs.
  item(12, ['interactions.final_actionN_index', 'interactions.final_actionN', 'interactions.final_payoffN'], (fail) => {
    let checked = 0;
    for (const i of interactions) {
      const values = ['final_action1_index', 'final_action1', 'final_action2_index', 'final_action2', 'final_payoff1', 'final_payoff2'].map((c) => i[c] ?? '');
      if (i.status === 'completed') {
        checked += 1;
        if (values.some((v) => v === '')) fail(`completed interaction ${i.interaction_id} lacks a final value`);
        if (!values.slice(4).every((v) => /^-?\d+(\.\d+)?$/.test(v))) fail(`interaction ${i.interaction_id}: payoffs ${values.slice(4).join(", ")}`);
      } else if (i.final_payoff1 !== '' || i.final_payoff2 !== '') {
        fail(`interaction ${i.interaction_id} (${i.status}) has final payoffs`);
      }
    }
    return checked;
  });

  // 13: the number of changes until the end.
  item(13, ['interactions.change_count'], (fail) => {
    for (const i of interactions) {
      if (!settled(i)) continue;
      const changes = (byInteraction.get(i.interaction_id ?? '') ?? []).filter((e) => e.event_type === 'change').length;
      if (Number(i.change_count) !== changes) fail(`interaction ${i.interaction_id}: change_count ${i.change_count}, ${changes} change events`);
    }
    return interactions.length;
  });

  // 14: dropouts and interactions not completed.
  item(14, ['interactions.status', 'interactions.end_reason', 'interactions.ended_at', 'events.event_type = disconnect', 'participants.status', 'participants.reason'], (fail) => {
    let checked = 0;
    for (const i of interactions) {
      if (i.status === 'in_progress') {
        if (i.ended_at !== '' || i.end_reason !== '') fail(`interaction ${i.interaction_id} in progress has an end`);
        continue;
      }
      if (!ISO_UTC.test(i.ended_at ?? '')) fail(`interaction ${i.interaction_id}: ended_at ${i.ended_at}`);
      if (i.status === 'completed') {
        if (i.end_reason !== '') fail(`completed interaction ${i.interaction_id} has end_reason ${i.end_reason}`);
        continue;
      }
      checked += 1;
      const list = byInteraction.get(i.interaction_id ?? '') ?? [];
      const marker = i.end_reason === 'missed_both_chances' ? 'timeout_excluded' : 'disconnect';
      if (!['missed_both_chances', 'no_heartbeat', 'turn_not_seen'].includes(i.end_reason ?? '')) fail(`incomplete interaction ${i.interaction_id}: end_reason ${i.end_reason}`);
      if (!list.some((e) => e.event_type === marker)) fail(`incomplete interaction ${i.interaction_id} (${i.end_reason}) has no ${marker} event`);
    }
    for (const p of participants) {
      const ended = p.status === 'dropped' || p.status === 'excluded';
      if (ended !== (p.reason !== '')) fail(`participant ${p.participant_id}: status ${p.status} with reason ${p.reason}`);
      if (p.status === 'excluded' && p.excluded_reason !== p.reason) fail(`participant ${p.participant_id}: excluded_reason ${p.excluded_reason}, reason ${p.reason}`);
      if (p.status === 'dropped' && p.excluded_reason !== '') fail(`dropped participant ${p.participant_id} has excluded_reason`);
      if (ended) checked += 1;
    }
    return checked;
  });

  // 15: the comprehension check's result and the attempt on which the participant passed.
  item(15, ['participants.quiz_attempts', 'participants.quiz_passed'], (fail) => {
    for (const p of participants) {
      const attempts = Number(p.quiz_attempts);
      if (!['true', 'false'].includes(p.quiz_passed ?? '') || !(attempts >= 0 && attempts <= 2)) fail(`participant ${p.participant_id}: quiz ${p.quiz_attempts}, ${p.quiz_passed}`);
      // Passing ends the check, so a pass is always the last attempt: quiz_attempts is its number.
      if (p.quiz_passed === 'true' && attempts < 1) fail(`participant ${p.participant_id} passed with no attempt`);
      if (p.reason === 'quiz_failed' && (attempts !== 2 || p.quiz_passed !== 'false')) fail(`participant ${p.participant_id} failed the check with ${attempts} attempts`);
      const inPool = p.status === 'waiting' || p.status === 'playing' || p.status === 'done';
      const matched = context.live !== true && interactions.some((i) => i.participant1_id === p.participant_id || i.participant2_id === p.participant_id);
      const played = inPool || Number(p.completed_interactions) > 0 || matched;
      if (played && p.quiz_passed !== 'true') fail(`participant ${p.participant_id} played without passing`);
    }
    return participants.length;
  });

  // 16: the interaction drawn for payment and the amount.
  item(16, ['participants.payment_interaction_id', 'participants.payment_amount'], (fail) => {
    let checked = 0;
    for (const p of participants) {
      if (p.status !== 'done') {
        if (p.payment_interaction_id !== '' || p.payment_amount !== '') fail(`participant ${p.participant_id} (${p.status}) has a payment`);
        continue;
      }
      checked += 1;
      const paid = interactionById.get(p.payment_interaction_id ?? '');
      if (!paid || paid.status !== 'completed') {
        fail(`participant ${p.participant_id}: payment interaction ${p.payment_interaction_id} is not a completed interaction`);
        continue;
      }
      const side = paid.participant1_id === p.participant_id ? '1' : paid.participant2_id === p.participant_id ? '2' : null;
      if (!side) {
        fail(`participant ${p.participant_id} is paid for an interaction they did not play`);
        continue;
      }
      const expected = paymentAmount(paid[`final_payoff${side}`] ?? '', context.conversion);
      if (Number(p.payment_amount) !== Number(expected)) fail(`participant ${p.participant_id}: payment ${p.payment_amount}, expected ${expected}`);
    }
    return checked;
  });

  return items;
}

/** Every problem of a spec 13 check, prefixed by its item number. */
export function spec13Problems(items: readonly Spec13Item[]): string[] {
  return items.flatMap((entry) => entry.problems.map((problem) => `spec 13 item ${entry.item}: ${problem}`));
}
