// Participant entry and matching in the browser (stage 3): the join page outside and inside the
// windows, the identifier form, the comprehension check (rule 10, Q18), the waiting screen and
// matching (rule 8), ?slot= (rule 14), the forget button (Q7) and a refresh at every step. Window
// times are placed around the current time; the browser runs in New York time, so the times shown
// prove they are Israel time.
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { routes } from '../server/routes.js';
import { apiClient, approvedGame, signIn } from './helpers.js';

test.describe.configure({ mode: 'parallel' });

const LABEL = 'מספר סטודנט';
const INSTRUCTIONS = 'שלב 2 מתוך 4 · הוראות המשחק';
const RETRY = 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.';
const FULL = 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות';
const QUIZ_FAILED = 'לא עברתם את בדיקת ההבנה בשני הניסיונות';
const FORGET = 'זה לא אני / משתתף חדש';

let admin: APIRequestContext;
let gameId: string;

test.beforeAll(async ({ playwright }, testInfo) => {
  admin = await apiClient(playwright, testInfo.project.use.baseURL, '203.0.113.30');
  await signIn(admin);
  gameId = await approvedGame(admin, 'Participant game');
});

test.afterAll(async () => {
  await admin.dispose();
});

interface WindowSpec {
  /** Minutes from now. */
  opens: number;
  closes: number;
}

/** An experiment on the approved game (one question, correct answer 'a'), with one window open now by default. */
async function createExperiment(options: { cap?: number; windows?: WindowSpec[] } = {}): Promise<{ id: string; opensAt: string[] }> {
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const windows = (options.windows ?? [{ opens: -1, closes: 14 }]).map((w) => ({
    join_opens_at: at(w.opens),
    join_closes_at: at(w.closes),
    session_ends_at: null,
  }));
  const reply = await admin.post('/api/admin/experiments', {
    data: {
      title: 'כיתה א',
      game_id: gameId,
      learning_interactions: 2,
      decision_seconds: 30,
      mode: 'reactive',
      conversion: '0.2',
      identifier_label: LABEL,
      participant_cap: options.cap ?? 60,
      windows,
    },
  });
  expect(reply.status()).toBe(201);
  const { experiment } = (await reply.json()) as { experiment: { id: string } };
  return { id: experiment.id, opensAt: windows.map((w) => w.join_opens_at) };
}

/** A join through the API, as another participant's browser would send it. */
async function joinByApi(experimentId: string, identifier: string): Promise<string> {
  const reply = await admin.post('/api/participant/join', { data: { experimentId, identifier } });
  expect(reply.status()).toBe(201);
  return ((await reply.json()) as { token: string }).token;
}

const joinUrl = (id: string, slot?: string) => `/join/${id}${slot === undefined ? '' : `?slot=${slot}`}`;
const tokenKey = (id: string, slot?: string) => `lab_participant_${id}${slot === undefined ? '' : `_${slot}`}`;

/** A page in a browser context of its own: another participant's browser. */
async function newBrowserPage(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'he-IL', timezoneId: 'America/New_York' });
  return context.newPage();
}

async function enterIdentifier(page: Page, identifier: string): Promise<void> {
  await page.getByLabel(LABEL).fill(identifier);
  await page.getByRole('button', { name: 'מעבר להוראות' }).click();
}

async function answerQuiz(page: Page, option: 'a' | 'b'): Promise<void> {
  await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  await page.getByRole('radio', { name: option, exact: true }).check();
  await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
}

const SOME_ID = '00000000-0000-4000-8000-000000000001';

test('every participant token route answers 401 without a token, and with a forged one (Q7)', async ({ playwright, baseURL }) => {
  const tokenRoutes = routes.filter((r) => r.auth === 'participant');
  expect(tokenRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
    'GET /api/participant/session',
    'POST /api/participant/action',
    'POST /api/participant/lobby',
    'POST /api/participant/quiz',
    'POST /api/participant/state',
  ]);
  const client = await playwright.request.newContext({ baseURL });
  const forged = `v1.${SOME_ID}.${SOME_ID}.4102444800000.AAAA`;
  for (const route of tokenRoutes) {
    const attempts: Record<string, string>[] = [{}, { authorization: `Bearer ${forged}` }];
    for (const headers of attempts) {
      const reply = await client.fetch(route.path, { method: route.method, headers, ...(route.method === 'GET' ? {} : { data: {} }) });
      expect(reply.status(), `${route.method} ${route.path}`).toBe(401);
      expect(await reply.json()).toMatchObject({ code: 'token_invalid' });
    }
  }
  await client.dispose();
});

const lobbyHeading = (page: Page) => page.getByRole('heading', { name: 'ממתינים לשידוך' });
// A matched participant is on the game screen (stage 4, e2e/play.spec.ts).
const matchedHeading = (page: Page) => page.getByTestId('game-screen');

/**
 * Joins in the page and passes the quiz on the first attempt. A participant whose first lobby
 * call finds a partner leaves the waiting screen at once, so either screen will do.
 */
async function toLobby(page: Page, id: string, identifier: string, slot?: string): Promise<void> {
  await page.goto(joinUrl(id, slot));
  await enterIdentifier(page, identifier);
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  await answerQuiz(page, 'a');
  await expect(lobbyHeading(page).or(matchedHeading(page))).toBeVisible();
}

test('before the first window: when the next one opens, in Israel time; after the last: that the experiment is closed', async ({ page }) => {
  const early = await createExperiment({ windows: [{ opens: 90, closes: 105 }] });
  await page.goto(joinUrl(early.id));
  await expect(page.getByRole('heading', { name: 'מחוץ לחלון ההשתתפות' })).toBeVisible();
  const israelTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  await expect(page.getByTestId('next-window')).toContainText(israelTime.format(new Date(early.opensAt[0] ?? '')));
  await expect(page.getByTestId('next-window')).toContainText('שעון ישראל');
  await expect(page.getByLabel(LABEL)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'מחוץ לחלון ההשתתפות' })).toBeVisible();

  const late = await createExperiment({ windows: [{ opens: -180, closes: -165 }] });
  await page.goto(joinUrl(late.id));
  await expect(page.getByRole('heading', { name: 'הניסוי סגור' })).toBeVisible();
  await expect(page.getByText('חלונות ההשתתפות בניסוי זה הסתיימו.')).toBeVisible();
  await expect(page.getByLabel(LABEL)).toHaveCount(0);
});

test('the identifier form appears by itself when the window opens', async ({ page }) => {
  const soon = await createExperiment({ windows: [{ opens: 0.1, closes: 15 }] });
  await page.goto(joinUrl(soon.id));
  await expect(page.getByRole('heading', { name: 'מחוץ לחלון ההשתתפות' })).toBeVisible();
  await expect(page.getByLabel(LABEL)).toBeVisible({ timeout: 15_000 });
});

test('a closed experiment says so, and the form returns when it reopens', async ({ page }) => {
  const { id } = await createExperiment();
  const setStatus = async (status: string) =>
    expect((await admin.patch(`/api/admin/experiments/${id}/status`, { data: { status } })).status()).toBe(200);
  await setStatus('closed');
  await page.goto(joinUrl(id));
  await expect(page.getByRole('heading', { name: 'הניסוי סגור' })).toBeVisible();
  await expect(page.getByText('ההשתתפות בניסוי זה אינה פתוחה כעת.')).toBeVisible();
  await setStatus('active');
  await expect(page.getByLabel(LABEL)).toBeVisible({ timeout: 10_000 });
});

test('a duplicate identifier is refused, whatever its letter case and spaces (rule 12)', async ({ page }) => {
  const { id } = await createExperiment();
  await joinByApi(id, 'dup-7');
  await page.goto(joinUrl(id));
  await enterIdentifier(page, '  DUP-7 ');
  await expect(page.getByRole('alert')).toHaveText('השתתפת כבר בניסוי זה. אין אפשרות להשתתף פעם נוספת.');
  await expect(page.getByLabel(LABEL)).toBeVisible();
});

test('the form strips direction marks before sending; other invisible characters are refused (Q24)', async ({ page, browser, baseURL }) => {
  const { id } = await createExperiment();
  await page.goto(joinUrl(id));
  await enterIdentifier(page, `${String.fromCodePoint(0x200f)}Marked-7${String.fromCodePoint(0x200e)}`);
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('resume-bar')).toContainText('ma…-7');

  const other = await newBrowserPage(browser, baseURL);
  await other.goto(joinUrl(id));
  await enterIdentifier(other, `abc${String.fromCodePoint(0x200b)}def`);
  await expect(other.getByRole('alert')).toContainText('הקלידו אותו ידנית');
  await other.context().close();
});

test("a full experiment shows rule 16's text, and the form returns when a place frees (Q23)", async ({ page }) => {
  const { id } = await createExperiment({ cap: 2 });
  await joinByApi(id, 'first');
  await joinByApi(id, 'second');
  await page.goto(joinUrl(id));
  await expect(page.getByText(FULL, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(FULL, { exact: true })).toBeVisible();
  const released = await admin.post(`/api/admin/experiments/${id}/participants/release`, { data: { identifier: 'second' } });
  expect(released.status()).toBe(200);
  await expect(page.getByLabel(LABEL)).toBeVisible({ timeout: 10_000 });
});

test('passes the quiz on the first attempt', async ({ page }) => {
  const { id } = await createExperiment();
  await page.goto(joinUrl(id));
  await expect(page.getByRole('heading', { name: 'כיתה א' })).toBeVisible();
  await enterIdentifier(page, 'first-try');
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  await expect(page.getByText('Instructions')).toBeVisible();
  // The payoff table is embedded in the instructions (spec section 3).
  await expect(page.getByRole('table')).toBeVisible();
  await answerQuiz(page, 'a');
  await expect(lobbyHeading(page)).toBeVisible();
});

test('passes the quiz on the second attempt, after the instructions again (Q18)', async ({ page }) => {
  const { id } = await createExperiment();
  await page.goto(joinUrl(id));
  await enterIdentifier(page, 'second-try');
  await answerQuiz(page, 'b');
  await expect(page.getByText(`${INSTRUCTIONS} · ניסיון שני`, { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(RETRY);
  await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  await expect(page.getByText('ניסיון 2 מתוך 2 · ענו על כל השאלות')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'b', exact: true })).not.toBeChecked();
  await page.getByRole('radio', { name: 'a', exact: true }).check();
  await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
  await expect(lobbyHeading(page)).toBeVisible();
});

test('a second failure excludes with quiz_failed (rule 10); the final screen keeps the session to this tab (Q7)', async ({ page, context }) => {
  const { id } = await createExperiment();
  await page.goto(joinUrl(id));
  await enterIdentifier(page, 'twice-wrong');
  await answerQuiz(page, 'b');
  await expect(page.getByRole('alert')).toHaveText(RETRY);
  await answerQuiz(page, 'b');
  await expect(page.getByRole('heading', { name: 'ההשתתפות הסתיימה' })).toBeVisible();
  await expect(page.getByText(QUIZ_FAILED)).toBeVisible();
  await expect(page.getByRole('button', { name: FORGET })).toBeVisible();
  expect(await page.evaluate((key) => [localStorage.getItem(key), sessionStorage.getItem(key) !== null], tokenKey(id))).toEqual([null, true]);
  await page.reload();
  await expect(page.getByText(QUIZ_FAILED)).toBeVisible();
  // A new tab cannot reopen the finished session.
  const tab = await context.newPage();
  await tab.goto(joinUrl(id));
  await expect(tab.getByLabel(LABEL)).toBeVisible();
});

test('two browser contexts are matched within 3 seconds (rule 8)', async ({ browser, baseURL }) => {
  const { id } = await createExperiment();
  const first = await newBrowserPage(browser, baseURL);
  const second = await newBrowserPage(browser, baseURL);
  await toLobby(first, id, 'pair-a');
  await toLobby(second, id, 'pair-b');
  const started = Date.now();
  await Promise.all([first, second].map((page) => expect(matchedHeading(page)).toBeVisible({ timeout: 3000 })));
  expect(Date.now() - started).toBeLessThan(3000);
  for (const page of [first, second]) {
    await expect(page.getByTestId('game-interaction')).toHaveText('אינטראקציה 1 מתוך 3 · למידה');
    await page.context().close();
  }
});

test('?slot= gives two participants in one browser (rule 14)', async ({ context }) => {
  const { id } = await createExperiment();
  const first = await context.newPage();
  const second = await context.newPage();
  await toLobby(first, id, 'slot-a', 'a');
  await toLobby(second, id, 'slot-b', 'b');
  await expect(matchedHeading(first)).toBeVisible({ timeout: 5000 });
  await expect(matchedHeading(second)).toBeVisible({ timeout: 5000 });
  const keys = await first.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lab_participant_')).sort());
  expect(keys).toEqual([tokenKey(id, 'a'), tokenKey(id, 'b')]);
  // Without the parameter nothing changes: the plain link holds no participant yet.
  const plain = await context.newPage();
  await plain.goto(joinUrl(id));
  await expect(plain.getByLabel(LABEL)).toBeVisible();
  // The same slot in another tab resumes the same participant.
  const again = await context.newPage();
  await again.goto(joinUrl(id, 'a'));
  await expect(matchedHeading(again)).toBeVisible();
  await expect(again.getByTestId('resume-bar')).toContainText('sl…-a');
});

test('a waiting participant with no heartbeat for over 30 seconds is never matched (rule 8)', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const { id } = await createExperiment();
  const silent = await newBrowserPage(browser, baseURL);
  await toLobby(silent, id, 'silent');
  const token = await silent.evaluate((key) => localStorage.getItem(key), tokenKey(id));
  // Closing the browser stops its lobby calls, which are its heartbeat.
  await silent.context().close();
  await new Promise((resolve) => setTimeout(resolve, 31_000));

  const waiting = await newBrowserPage(browser, baseURL);
  await toLobby(waiting, id, 'waiting');
  await expect(waiting.getByTestId('lobby-pooled')).toHaveText('1');
  await waiting.waitForTimeout(4000);
  await expect(lobbyHeading(waiting)).toBeVisible();

  const arriving = await newBrowserPage(browser, baseURL);
  await toLobby(arriving, id, 'arriving');
  await expect(matchedHeading(waiting)).toBeVisible({ timeout: 5000 });
  await expect(matchedHeading(arriving)).toBeVisible({ timeout: 5000 });

  const session = await admin.get('/api/participant/session', { headers: { authorization: `Bearer ${token ?? ''}` } });
  expect(((await session.json()) as { status: string }).status).toBe('waiting');
  await waiting.context().close();
  await arriving.context().close();
});

test('a resumed session shows the masked identifier, and the forget button starts over (Q7)', async ({ page }) => {
  const { id } = await createExperiment();
  await page.goto(joinUrl(id));
  await enterIdentifier(page, 'Forget-Me');
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  // A participant who has just joined sees no bar; a resumed session does.
  await expect(page.getByTestId('resume-bar')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('resume-bar')).toContainText('fo…me');
  await page.getByRole('button', { name: FORGET }).click();
  await expect(page.getByLabel(LABEL)).toBeVisible();
  await expect(page.getByTestId('resume-bar')).toHaveCount(0);
  expect(await page.evaluate((key) => [localStorage.getItem(key), sessionStorage.getItem(key)], tokenKey(id))).toEqual([null, null]);
  await page.reload();
  await expect(page.getByLabel(LABEL)).toBeVisible();
  // The next person joins with their own identifier.
  await enterIdentifier(page, 'next-person');
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
});

test('a refresh at every step returns to the same step', async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const { id } = await createExperiment();
  const page = await newBrowserPage(browser, baseURL);
  // The identifier form.
  await page.goto(joinUrl(id));
  await page.reload();
  await expect(page.getByLabel(LABEL)).toBeVisible();
  // The instructions.
  await enterIdentifier(page, 'refresher');
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(INSTRUCTIONS, { exact: true })).toBeVisible();
  // The quiz, with the answer chosen so far.
  await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  await page.getByRole('radio', { name: 'b', exact: true }).check();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'בדיקת הבנה' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'b', exact: true })).toBeChecked();
  // The instructions after a first failure.
  await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
  await expect(page.getByRole('alert')).toHaveText(RETRY);
  await page.reload();
  await expect(page.getByText(`${INSTRUCTIONS} · ניסיון שני`, { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(RETRY);
  // The waiting screen.
  await answerQuiz(page, 'a');
  await expect(lobbyHeading(page)).toBeVisible();
  await page.reload();
  await expect(lobbyHeading(page)).toBeVisible();
  // The game screen, once matched.
  const partner = await newBrowserPage(browser, baseURL);
  await toLobby(partner, id, 'partner');
  await expect(matchedHeading(page)).toBeVisible({ timeout: 5000 });
  await page.reload();
  await expect(matchedHeading(page)).toBeVisible();
  await partner.context().close();
  // A final screen.
  const excluded = await newBrowserPage(browser, baseURL);
  await excluded.goto(joinUrl(id));
  await enterIdentifier(excluded, 'excluded');
  await answerQuiz(excluded, 'b');
  await expect(excluded.getByRole('alert')).toHaveText(RETRY);
  await answerQuiz(excluded, 'b');
  await expect(excluded.getByText(QUIZ_FAILED)).toBeVisible();
  await excluded.reload();
  await expect(excluded.getByText(QUIZ_FAILED)).toBeVisible();
  await excluded.context().close();
  await page.context().close();
});
