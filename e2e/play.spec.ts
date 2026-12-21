// Live play in the browser (stage 4), between two browser contexts: a full reactive and a full
// one-shot experiment to the final screen and the payment (rules 1, 2, 11 and 13; Q8, Q16, Q19,
// Q21), a tab closed mid-game (rule 7, Q17) and a missed initial choice with its second chance
// (rule 6). The sample game is a prisoner's dilemma: whoever plays their first action against the
// other's second gets 0 points and the other 5, whatever their roles; the same action on both
// sides gives 3 each (first actions) or 1 each (second actions).
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { apiClient, approvedGame, signIn } from './helpers.js';

test.describe.configure({ mode: 'parallel' });

const LABEL = 'מספר סטודנט';
const SECOND_CHANCE = 'הזמן נגמר לפני שבחרתם פעולה. זוהי הזדמנות נוספת ואחרונה.';

let admin: APIRequestContext;
let gameId: string;

test.beforeAll(async ({ playwright }, testInfo) => {
  admin = await apiClient(playwright, testInfo.project.use.baseURL, '203.0.113.40');
  await signIn(admin);
  gameId = await approvedGame(admin, 'Play game');
});

test.afterAll(async () => {
  await admin.dispose();
});

async function createExperiment(mode: 'reactive' | 'single', decisionSeconds = 30): Promise<string> {
  const now = Date.now();
  const reply = await admin.post('/api/admin/experiments', {
    data: {
      title: 'משחק חי',
      game_id: gameId,
      learning_interactions: 1,
      decision_seconds: decisionSeconds,
      mode,
      conversion: '0.2',
      identifier_label: LABEL,
      participant_cap: 60,
      windows: [{ join_opens_at: new Date(now - 60_000).toISOString(), join_closes_at: new Date(now + 30 * 60_000).toISOString(), session_ends_at: null }],
    },
  });
  expect(reply.status()).toBe(201);
  return ((await reply.json()) as { experiment: { id: string } }).experiment.id;
}

async function newBrowserPage(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'he-IL', timezoneId: 'America/New_York' });
  return context.newPage();
}

/** Joins, passes the quiz and reaches the waiting screen or, if already matched, the game. */
async function toLobby(page: Page, id: string, identifier: string): Promise<void> {
  await page.goto(`/join/${id}`);
  await page.getByLabel(LABEL).fill(identifier);
  await page.getByRole('button', { name: 'מעבר להוראות' }).click();
  await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  await page.getByRole('radio', { name: 'a', exact: true }).check();
  await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
  await expect(page.getByRole('heading', { name: 'ממתינים לשידוך' }).or(page.getByTestId('game-screen'))).toBeVisible();
}

async function matchedPair(browser: Browser, baseURL: string | undefined, id: string, names: [string, string]): Promise<[Page, Page]> {
  const a = await newBrowserPage(browser, baseURL);
  const b = await newBrowserPage(browser, baseURL);
  await toLobby(a, id, names[0]);
  await toLobby(b, id, names[1]);
  for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 5000 });
  return [a, b];
}

const banner = (page: Page) => page.getByTestId('turn-banner');
const actionButtons = (page: Page) => page.locator('.game-action-btn');
const YOUR_INITIAL = 'בחרו את הפעולה הראשונית שלכם';
const YOUR_TURN = 'תורכם להחליט — בחרו פעולה אחרת או השאירו את הנוכחית';
const WAITING = 'המערכת ממתינה להחלטת השחקן האחר';

/** The four values of the current-state panel or the result screen, once shown: actions, then points. */
async function panel(page: Page, testId: 'current-state' | 'result'): Promise<string[]> {
  const values = page.getByTestId(testId).locator('strong');
  await expect(values).toHaveCount(4);
  return values.allInnerTexts();
}

async function expectInteraction(page: Page, number: number): Promise<void> {
  await expect(page.getByTestId('game-interaction')).toHaveText(`אינטראקציה ${number} מתוך 2 · ${number === 2 ? 'מבחן' : 'למידה'}`);
}

/** Both players' initial choices: `a` plays its first action, `b` its second. */
async function chooseInitials(a: Page, b: Page, slowA = false): Promise<void> {
  for (const page of [a, b]) {
    await expect(banner(page)).toHaveText(YOUR_INITIAL);
    await expect(page.getByTestId('countdown')).toContainText(/^ ?נותרו \d+ שניות$/);
  }
  if (slowA) {
    // Rule 13: the buttons lock and say the choice is on its way until the server answers.
    await a.route('**/api/participant/action', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
  }
  const mine = await actionButtons(a).first().innerText();
  await actionButtons(a).first().click();
  if (slowA) {
    await expect(a.getByText('הבחירה נשלחת…')).toBeVisible();
    for (const button of await actionButtons(a).all()) await expect(button).toBeDisabled();
  }
  // Rule 13 and Q8: what the player chose, and that the other player decides.
  await expect(a.getByTestId('choice-note')).toHaveText(`בחרת: ${mine} · ממתינים לשחקן השני`);
  await expect(banner(a)).toHaveText(WAITING);
  // Q16: while waiting, the other player's remaining time.
  await expect(a.getByTestId('countdown')).toContainText(/לשחקן השני נותרו \d+ שניות/);
  if (slowA) await a.unroute('**/api/participant/action');
  // Rule 1: the other player sees nothing of the first choice.
  await expect(b.getByTestId('current-state')).toHaveCount(0);
  await expect(banner(b)).toHaveText(YOUR_INITIAL);
  await actionButtons(b).nth(1).click();
}

/** Clicks the result screen's button on `page`; the other result screen moves on by itself after 10 s (Q21). */
async function leaveResults(click: Page, wait: Page, last: boolean): Promise<void> {
  const button = last ? /^מעבר לסיכום הניסוי \(\d+\)$/ : /^מעבר לאינטראקציה הבאה \(\d+\)$/;
  for (const page of [click, wait]) {
    await expect(page.getByRole('heading', { name: 'האינטראקציה הסתיימה' })).toBeVisible();
    await expect(page.getByRole('button', { name: button })).toBeVisible();
  }
  await click.getByRole('button', { name: button }).click();
  await expect(wait.getByRole('heading', { name: 'האינטראקציה הסתיימה' })).toBeVisible();
  await expect(wait.getByRole('heading', { name: 'האינטראקציה הסתיימה' })).toBeHidden({ timeout: 12_000 });
}

interface Payment {
  amount: string;
  interactionNumber: number;
  isTest: boolean;
}

/** The final screen (rule 11): the amount and the paid interaction, as the session reports them. */
async function expectFinalScreen(page: Page, id: string, points: Record<number, number>): Promise<void> {
  await expect(page.getByRole('heading', { name: 'הניסוי הסתיים' })).toBeVisible({ timeout: 15_000 });
  const token = await page.evaluate((key) => sessionStorage.getItem(key) ?? localStorage.getItem(key), `lab_participant_${id}`);
  const session = await admin.get('/api/participant/session', { headers: { authorization: `Bearer ${token ?? ''}` } });
  const payment = ((await session.json()) as { payment: Payment }).payment;
  expect(Number(payment.amount)).toBeCloseTo((points[payment.interactionNumber] ?? NaN) * 0.2, 5);
  await expect(page.getByTestId('payment-amount')).toContainText(Number(payment.amount).toFixed(2));
  await expect(page.getByTestId('paid-interaction')).toHaveText(
    `לפי אינטראקציה ${payment.interactionNumber} · ${payment.isTest ? 'אינטראקציית מבחן' : 'אינטראקציית למידה'}`,
  );
}

test('a full reactive experiment: hidden choices, the reveal, turns, results and the payment (rule 1)', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const id = await createExperiment('reactive');
  const [a, b] = await matchedPair(browser, baseURL, id, ['react-a', 'react-b']);
  const points: Record<number, number> = {};
  for (const number of [1, 2]) {
    for (const page of [a, b]) await expectInteraction(page, number);
    await chooseInitials(a, b, number === 1);

    // The reveal (Q19): both actions and both players' points; the table marks the pair.
    const revealA = await panel(a, 'current-state');
    const revealB = await panel(b, 'current-state');
    expect([revealA[2], revealA[3], revealB[2], revealB[3]]).toEqual(['0', '5', '5', '0']);
    expect([revealA[0], revealA[1]]).toEqual([revealB[1], revealB[0]]);
    await expect(a.locator('tr[aria-current="true"] td')).toHaveText([revealA[0] ?? '', revealA[1] ?? '', '0', '5']);

    // The first mover was drawn: one player's turn, the other waits (rule 13).
    const banners = async () => [await banner(a).innerText(), await banner(b).innerText()].sort();
    await expect.poll(banners).toEqual([YOUR_TURN, WAITING].sort());
    const aFirst = (await banner(a).innerText()) === YOUR_TURN;
    const [first, second] = aFirst ? [a, b] : [b, a];
    await expect(banner(second)).toHaveText(WAITING);
    await expect(second.getByTestId('choice-note')).toContainText('ממתינים לשחקן השני');

    // First mover keeps; the other changes; the first mover keeps, which ends it (rule 1).
    await first.getByRole('button', { name: /^השארת הפעולה הנוכחית/ }).click();
    await expect(banner(second)).toHaveText(YOUR_TURN);
    await expect(banner(first)).toHaveText(WAITING);
    await actionButtons(second).filter({ hasNot: second.locator('svg') }).click();
    await expect(banner(first)).toHaveText(YOUR_TURN);
    await first.getByRole('button', { name: /^השארת הפעולה הנוכחית/ }).click();

    // a moved first: b switched to a's action, 3 points each; else a switched to b's, 1 each.
    const each = aFirst ? '3' : '1';
    points[number] = Number(each);
    for (const page of [a, b]) {
      await expect(page.getByTestId('result')).toBeVisible();
      const result = await panel(page, 'result');
      expect([result[2], result[3]]).toEqual([each, each]);
    }
    await leaveResults(number === 1 ? a : b, number === 1 ? b : a, number === 2);
    if (number === 1) for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 8000 });
  }
  for (const page of [a, b]) await expectFinalScreen(page, id, points);
});

test('a full one-shot experiment: one simultaneous choice, the reveal and the end, then the payment (rule 2)', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const id = await createExperiment('single');
  const [a, b] = await matchedPair(browser, baseURL, id, ['shot-a', 'shot-b']);
  for (const number of [1, 2]) {
    for (const page of [a, b]) await expectInteraction(page, number);
    await chooseInitials(a, b);
    // No turns: the second choice ends it, and both see both actions and points.
    for (const page of [a, b]) await expect(page.getByTestId('result')).toBeVisible();
    const resultA = await panel(a, 'result');
    const resultB = await panel(b, 'result');
    expect([resultA[2], resultA[3], resultB[2], resultB[3]]).toEqual(['0', '5', '5', '0']);
    expect([resultA[0], resultA[1]]).toEqual([resultB[1], resultB[0]]);
    await leaveResults(a, b, number === 2);
    if (number === 1) for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 8000 });
  }
  await expectFinalScreen(a, id, { 1: 0, 2: 0 });
  await expectFinalScreen(b, id, { 1: 5, 2: 5 });
});

test('a tab closed mid-game: the player is dropped after 40 seconds, the partner is told and waits again (rule 7, Q17)', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const id = await createExperiment('reactive');
  const [stays, leaves] = await matchedPair(browser, baseURL, id, ['stays', 'leaves']);
  const context = leaves.context();
  await expect(banner(leaves)).toHaveText(YOUR_INITIAL);
  await leaves.close();
  await actionButtons(stays).first().click();
  await expect(stays.getByTestId('choice-note')).toBeVisible();
  // Their last call was when the decision showed: 40 seconds later they are dropped.
  await expect(stays.getByTestId('lobby-notice')).toHaveText('השחקן השני התנתק באמצע האינטראקציה, והיא לא תיספר. מחפשים לכם שחקן חדש.', {
    timeout: 50_000,
  });
  await expect(stays.getByRole('heading', { name: 'ממתינים לשידוך' })).toBeVisible();
  await expect(stays.getByText('0 / 2')).toBeVisible();
  // The dropped player's tab, reopened, shows why they cannot go on.
  const back = await context.newPage();
  await back.goto(`/join/${id}`);
  await expect(back.getByRole('heading', { name: 'ההשתתפות הסתיימה' })).toBeVisible();
  await expect(back.getByText('החיבור שלכם לא היה פעיל כשהגיע תורכם להחליט')).toBeVisible();
});

test('a missed initial choice gets a second chance with a fresh countdown; the game then goes on (rule 6, Q16)', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const id = await createExperiment('reactive', 5);
  const [quick, late] = await matchedPair(browser, baseURL, id, ['quick', 'late']);
  await actionButtons(quick).first().click();
  await expect(late.getByTestId('second-chance')).toHaveText(SECOND_CHANCE, { timeout: 10_000 });
  await expect(late.getByTestId('countdown')).toContainText(/^ ?נותרו [1-5] שניות$/);
  await expect(quick.getByTestId('countdown')).toContainText(/לשחקן השני נותרו [1-5] שניות/);
  await actionButtons(late).nth(1).click();
  for (const page of [quick, late]) await expect(page.getByTestId('current-state')).toBeVisible();
  await expect(late.getByTestId('second-chance')).toHaveCount(0);
});

test('a second miss excludes the player; the partner who chose is told and waits again (rule 6, Q17)', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const id = await createExperiment('reactive', 5);
  const [quick, late] = await matchedPair(browser, baseURL, id, ['quick-2', 'late-2']);
  await actionButtons(quick).first().click();
  await expect(late.getByTestId('second-chance')).toBeVisible({ timeout: 10_000 });
  await expect(late.getByRole('heading', { name: 'ההשתתפות הסתיימה' })).toBeVisible({ timeout: 10_000 });
  await expect(late.getByText('לא נענו ההחלטות בזמן הנדרש')).toBeVisible();
  await expect(quick.getByTestId('lobby-notice')).toHaveText('השחקן השני לא בחר פעולה בזמן, והאינטראקציה לא תיספר. מחפשים לכם שחקן חדש.', {
    timeout: 10_000,
  });
});
