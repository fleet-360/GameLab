// Live play in the browser, in the redesigned participant screens (docs/design/participant), between
// two browser contexts: a full reactive and a full one-shot experiment to the final screen and the
// payment (rules 1, 2, 11 and 13; Q8, Q16, Q19, Q21), a tab closed mid-game (rule 7, Q17) and a
// missed initial choice with its second chance (rule 6). The sample game is a prisoner's dilemma:
// whoever plays their first action against the other's second gets 0 points and the other 5,
// whatever their roles; the same action on both sides gives 3 each (first actions) or 1 each
// (second actions).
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
  await expect(page.getByRole('heading', { name: WAITING_HEADING }).or(page.getByTestId('game-screen'))).toBeVisible();
}

async function matchedPair(browser: Browser, baseURL: string | undefined, id: string, names: [string, string]): Promise<[Page, Page]> {
  const a = await newBrowserPage(browser, baseURL);
  const b = await newBrowserPage(browser, baseURL);
  await toLobby(a, id, names[0]);
  await toLobby(b, id, names[1]);
  for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 5000 });
  return [a, b];
}

const WAITING_HEADING = 'מחפשים לך שותף למשחק';
const banner = (page: Page) => page.getByTestId('turn-banner');
const choiceCards = (page: Page) => page.locator('.pt-choice');
const CHOOSE = 'התור שלך לבחור';
const SENT = 'הבחירה שלך נשלחה';
const YOUR_TURN = 'התור שלך!';
const THEIR_TURN = 'התור של השחקן השני';
const KEEP_PASSES = 'אם תשאיר/י, השחקן השני יקבל הזדמנות לשנות';
const KEEP_ENDS = 'אם תשאיר/י, האינטראקציה תסתיים';
const CHANGE_PASSES = 'אחרי שינוי, התור עובר לשחקן השני';

/** The first choice (rules 1 and 4): pick a card, then confirm it. */
async function chooseInitial(page: Page, index: number): Promise<string> {
  const card = choiceCards(page).nth(index);
  const label = (await card.innerText()).trim();
  await card.click();
  await page.getByRole('button', { name: 'זו הבחירה שלי' }).click();
  return label;
}

/** Both players' current choices and points (Q19), from the cards on a turn screen or the result. */
async function panel(page: Page, testId: 'current-state' | 'result'): Promise<{ actions: string[]; points: number[] }> {
  const box = page.getByTestId(testId);
  await expect(box.locator('.pt-player-points')).toHaveCount(2);
  const points = (await box.locator('.pt-player-points').allInnerTexts()).map((text) => Number.parseFloat(text));
  return { actions: await box.locator('.pt-player-action').allInnerTexts(), points };
}

async function expectInteraction(page: Page, number: number): Promise<void> {
  // The progress bar counts the participant's own interactions.
  await expect(page.getByTestId('game-interaction')).toHaveText(`${number} מתוך 2`);
}

/** Both players' initial choices: `a` plays its first action, `b` its second. */
async function chooseInitials(a: Page, b: Page, slowA = false): Promise<void> {
  for (const page of [a, b]) {
    await expect(banner(page)).toContainText(CHOOSE);
    await expect(page.getByTestId('countdown')).toHaveAttribute('aria-label', /^נותרו \d+ שניות$/);
    // Nothing to confirm before a card is picked.
    await expect(page.getByRole('button', { name: 'בחרו אפשרות' })).toBeDisabled();
  }
  if (slowA) {
    // Rule 13: the buttons lock and say the choice is on its way until the server answers.
    await a.route('**/api/participant/action', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
  }
  const mine = await chooseInitial(a, 0);
  if (slowA) {
    await expect(a.getByTestId('choice-note')).toHaveText('הבחירה נשלחת…');
    for (const card of await choiceCards(a).all()) await expect(card).toBeDisabled();
  }
  // Rule 13 and Q8: what the player chose, and that the other player decides; no buttons.
  await expect(a.getByTestId('choice-note')).toHaveText(`בחרת: ${mine} · ממתינים לשחקן השני`);
  await expect(banner(a)).toContainText(SENT);
  await expect(a.getByRole('button')).toHaveCount(0);
  // Q16: while waiting, the other player's remaining time.
  await expect(a.getByTestId('countdown')).toHaveAttribute('aria-label', /^לשחקן השני נותרו \d+ שניות$/);
  if (slowA) await a.unroute('**/api/participant/action');
  // Rule 1: the other player sees nothing of the first choice.
  await expect(b.getByTestId('current-state')).toHaveCount(0);
  await expect(banner(b)).toContainText(CHOOSE);
  await chooseInitial(b, 1);
}

/** Clicks the result screen's button on `page`; the other result screen moves on by itself after 10 s (Q21). */
async function leaveResults(click: Page, wait: Page, last: boolean, heading: string): Promise<void> {
  const button = last ? /^לסיכום הניסוי \(\d+\)$/ : /^לאינטראקציה הבאה \(\d+\)$/;
  for (const page of [click, wait]) {
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(page.getByRole('button', { name: button })).toBeVisible();
  }
  await click.getByRole('button', { name: button }).click();
  await expect(wait.getByRole('heading', { name: heading })).toBeVisible();
  await expect(wait.getByRole('heading', { name: heading })).toBeHidden({ timeout: 12_000 });
}

interface Payment {
  amount: string;
  interactionNumber: number;
  isTest: boolean;
  myAction: string;
  otherAction: string;
  points: string;
  conversion: string;
}

/** The final screen (rule 11): the amount, the paid interaction and how it was reached, as the session reports them. */
async function expectFinalScreen(page: Page, id: string, points: Record<number, number>): Promise<void> {
  await expect(page.getByRole('heading', { name: 'תודה על ההשתתפות!' })).toBeVisible({ timeout: 15_000 });
  const token = await page.evaluate((key) => sessionStorage.getItem(key) ?? localStorage.getItem(key), `lab_participant_${id}`);
  const session = await admin.get('/api/participant/session', { headers: { authorization: `Bearer ${token ?? ''}` } });
  const payment = ((await session.json()) as { payment: Payment }).payment;
  expect(Number(payment.amount)).toBeCloseTo((points[payment.interactionNumber] ?? NaN) * 0.2, 5);
  expect(payment).toMatchObject({ points: String(points[payment.interactionNumber]), conversion: '0.2' });
  await expect(page.getByTestId('payment-amount')).toContainText(Number(payment.amount).toFixed(2));
  await expect(page.getByTestId('paid-interaction')).toHaveText(
    `לפי אינטראקציה ${payment.interactionNumber} · ${payment.isTest ? 'אינטראקציית המבחן' : 'אינטראקציית למידה'}`,
  );
  await expect(page.getByText(`${payment.points} × 0.2 ₪ לנקודה`)).toBeVisible();
  await expect(page.locator('.pt-details strong').first()).toHaveText(payment.myAction);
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
    expect([...revealA.points, ...revealB.points]).toEqual([0, 5, 5, 0]);
    expect(revealA.actions).toEqual([...revealB.actions].reverse());
    await expect(a.locator('tr[aria-current="true"] td')).toHaveText([revealA.actions[0] ?? '', revealA.actions[1] ?? '', '0', '5']);

    // The first mover was drawn: one player's orange turn, the other's blue wait (rule 13).
    const turns = async () => [(await banner(a).innerText()).includes(YOUR_TURN), (await banner(b).innerText()).includes(YOUR_TURN)];
    await expect.poll(async () => (await turns()).filter(Boolean).length).toBe(1);
    const aFirst = (await turns())[0] === true;
    const [first, second] = aFirst ? [a, b] : [b, a];
    await expect(banner(first)).toContainText('הוגרלת לקבל ראשון/ה אפשרות לשנות');
    await expect(first.locator('.pt')).toHaveAttribute('data-tone', 'mine');
    await expect(banner(second)).toContainText(THEIR_TURN);
    await expect(second.locator('.pt')).toHaveAttribute('data-tone', 'theirs');
    // No click needed, and what the first mover's decision leads to, from the engine (afterKeep).
    await expect(second.getByTestId('no-click')).toHaveText('אין צורך ללחוץ. אם הוא ישאיר או ישנה, התור יעבור אליך.');
    await expect(second.getByRole('button')).toHaveCount(0);
    await expect(first.getByTestId('keep-next')).toHaveText(KEEP_PASSES);
    await expect(first.getByTestId('change-next')).toHaveText(CHANGE_PASSES);

    // First mover keeps; the other changes; the first mover keeps, which ends it (rule 1).
    const firstAction = (aFirst ? revealA : revealB).actions[0] ?? '';
    await expect(first.getByTestId('keep')).toHaveText(`להשאיר: ${firstAction}`);
    await first.getByTestId('keep').click();
    await expect(banner(second)).toContainText(YOUR_TURN);
    await expect(banner(second)).toContainText('השחקן השני השאיר את הבחירה שלו');
    await expect(banner(first)).toContainText(THEIR_TURN);
    await expect(first.getByTestId('no-click')).toHaveText('אין צורך ללחוץ. אם הוא ישנה, התור יחזור אליך.');
    await expect(second.getByTestId('keep-next')).toHaveText(KEEP_ENDS);
    // a moved first: b switches to a's action, 3 points each; else a switches to b's, 1 each.
    const each = aFirst ? 3 : 1;
    // With two actions the button names the other one, and the points it gives both players.
    const secondOwn = (aFirst ? revealB : revealA).actions[0] ?? '';
    const change = second.getByTestId('change');
    await expect(change).toHaveText(new RegExp(`^לשנות ל־(.+)את/ה תקבל/י ${each}, השחקן השני יקבל ${each}$`));
    const target = /^לשנות ל־(\S+)/.exec(await change.innerText())?.[1] ?? '';
    expect(target).not.toBe('');
    expect(target).not.toBe(secondOwn);
    await change.click();
    await expect(banner(first)).toContainText(YOUR_TURN);
    await expect(banner(first)).toContainText(`השחקן השני שינה ל־${target}`);
    await expect(banner(second)).toContainText(THEIR_TURN);
    await expect(second.getByText(`שינית ל־${target}. עכשיו הוא יכול להגיב.`)).toBeVisible();
    await expect(first.getByTestId('keep-next')).toHaveText(KEEP_ENDS);
    await first.getByTestId('keep').click();

    points[number] = each;
    for (const page of [a, b]) {
      await expect(page.getByTestId('result')).toBeVisible();
      expect((await panel(page, 'result')).points).toEqual([each, each]);
    }
    await expect(first.getByText('השארת את הבחירה שלך, ולכן זו התוצאה הסופית.')).toBeVisible();
    await expect(second.getByText('השחקן השני השאיר את הבחירה שלו, ולכן זו התוצאה הסופית.')).toBeVisible();
    await expect(a.getByText(number === 1 ? 'זו הייתה אינטראקציית למידה. נשארה עוד אינטראקציה אחת: אינטראקציית המבחן.' : 'זו הייתה אינטראקציית המבחן.')).toBeVisible();
    await leaveResults(number === 1 ? a : b, number === 1 ? b : a, number === 2, 'האינטראקציה הסתיימה');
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
    await expect(a.getByText('אחרי ששניכם תבחרו, תראו את התוצאה. אין שינויים אחרי הבחירה.')).toBeVisible();
    await chooseInitials(a, b);
    // No turns: the second choice ends it, and both see both actions and points.
    for (const page of [a, b]) await expect(page.getByTestId('result')).toBeVisible();
    for (const page of [a, b]) await expect(page.getByTestId('turn-banner')).toHaveCount(0);
    const resultA = await panel(a, 'result');
    const resultB = await panel(b, 'result');
    expect([...resultA.points, ...resultB.points]).toEqual([0, 5, 5, 0]);
    expect(resultA.actions).toEqual([...resultB.actions].reverse());
    await expect(a.getByText('שניכם בחרתם בו־זמנית, ושתי הבחירות נחשפו יחד. זו התוצאה.')).toBeVisible();
    await leaveResults(a, b, number === 2, 'הבחירות נחשפו');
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
  await expect(banner(leaves)).toContainText(CHOOSE);
  await leaves.close();
  await chooseInitial(stays, 0);
  await expect(stays.getByTestId('choice-note')).toBeVisible();
  // Their last call was when the decision showed: 40 seconds later they are dropped.
  await expect(stays.getByTestId('lobby-notice')).toHaveText('השחקן השני התנתק באמצע האינטראקציה, והיא לא תיספר. מחפשים לכם שחקן חדש.', {
    timeout: 50_000,
  });
  await expect(stays.getByRole('heading', { name: WAITING_HEADING })).toBeVisible();
  // The interaction was not counted: the next one is still the first.
  await expect(stays.getByTestId('game-interaction')).toHaveText('1 מתוך 2');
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
  await chooseInitial(quick, 0);
  await expect(late.getByTestId('second-chance')).toHaveText(SECOND_CHANCE, { timeout: 10_000 });
  await expect(late.getByTestId('countdown')).toHaveAttribute('aria-label', /^נותרו [1-5] שניות$/);
  await expect(quick.getByTestId('countdown')).toHaveAttribute('aria-label', /^לשחקן השני נותרו [1-5] שניות$/);
  await chooseInitial(late, 1);
  for (const page of [quick, late]) await expect(page.getByTestId('current-state')).toBeVisible();
  await expect(late.getByTestId('second-chance')).toHaveCount(0);
});

test('a second miss excludes the player; the partner who chose is told and waits again (rule 6, Q17)', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const id = await createExperiment('reactive', 5);
  const [quick, late] = await matchedPair(browser, baseURL, id, ['quick-2', 'late-2']);
  await chooseInitial(quick, 0);
  await expect(late.getByTestId('second-chance')).toBeVisible({ timeout: 10_000 });
  await expect(late.getByRole('heading', { name: 'ההשתתפות הסתיימה' })).toBeVisible({ timeout: 10_000 });
  await expect(late.getByText('לא נענו ההחלטות בזמן הנדרש')).toBeVisible();
  await expect(quick.getByTestId('lobby-notice')).toHaveText('השחקן השני לא בחר פעולה בזמן, והאינטראקציה לא תיספר. מחפשים לכם שחקן חדש.', {
    timeout: 10_000,
  });
});
