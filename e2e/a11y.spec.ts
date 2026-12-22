// Accessibility: an axe scan (WCAG 2.1 A and AA rules) of every participant screen, live and in the
// researcher's preview, on a phone (360 px) and a desktop (1280 px). A serious or critical
// violation fails the test, with each rule, its help text and the elements it found.
// Live: the join form, the instructions, the quiz and its retry, waiting, a reactive game from the
// first choice to the result and the final screen, a one-shot reveal, and the not-found, closed,
// outside-window, full and excluded screens. Preview: every tab of the game editor's participant
// view, for both roles.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { adminPassword, apiClient, approvedGame, signIn } from './helpers.js';

test.describe.configure({ mode: 'parallel' });

const LABEL = 'מספר סטודנט';
const WAITING = 'מחפשים לך שותף למשחק';
const RETRY = 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.';
const FULL = 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות';
const VIEWPORTS = [
  { name: 'phone', width: 360, height: 780 },
  { name: 'desktop', width: 1280, height: 900 },
] as const;

let admin: APIRequestContext;
let gameId: string;

test.beforeAll(async ({ playwright }, testInfo) => {
  admin = await apiClient(playwright, testInfo.project.use.baseURL, '203.0.113.70');
  await signIn(admin);
  gameId = await approvedGame(admin, 'A11y game');
});

test.afterAll(async () => {
  await admin.dispose();
});

/** Runs axe on the page (or one part of it) and fails on any serious or critical violation. */
async function scan(page: Page, screen: string, include?: string): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  if (include !== undefined) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const report = blocking.map((v) => `${v.id} (${v.impact}): ${v.help}\n${v.nodes.map((n) => `    ${n.target.join(' ')}: ${n.failureSummary ?? ''}`).join('\n')}`);
  expect(report, `axe on "${screen}"`).toEqual([]);
}

interface ExperimentOptions {
  mode?: 'reactive' | 'single';
  cap?: number;
  /** Minutes from now. */
  window?: [number, number];
}

async function createExperiment(options: ExperimentOptions = {}): Promise<string> {
  const now = Date.now();
  const [opens, closes] = options.window ?? [-1, 30];
  const reply = await admin.post('/api/admin/experiments', {
    data: {
      title: 'ניסוי נגישות',
      game_id: gameId,
      learning_interactions: 1,
      decision_seconds: 60,
      mode: options.mode ?? 'reactive',
      conversion: '0.2',
      identifier_label: LABEL,
      participant_cap: options.cap ?? 60,
      windows: [{ join_opens_at: new Date(now + opens * 60_000).toISOString(), join_closes_at: new Date(now + closes * 60_000).toISOString(), session_ends_at: null }],
    },
  });
  expect(reply.status()).toBe(201);
  return ((await reply.json()) as { experiment: { id: string } }).experiment.id;
}

async function newPage(browser: Browser, baseURL: string | undefined, viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'he-IL', viewport });
  return context.newPage();
}

/** The join form, the instructions and the quiz, scanned on the way when `scanning`, to the lobby or the game. */
async function enter(page: Page, id: string, identifier: string, scanning: boolean): Promise<void> {
  await page.goto(`/join/${id}`);
  await expect(page.getByLabel(LABEL)).toBeVisible();
  if (scanning) await scan(page, 'join form');
  await page.getByLabel(LABEL).fill(identifier);
  await page.getByRole('button', { name: 'מעבר להוראות' }).click();
  await expect(page.getByRole('button', { name: 'מעבר לבדיקת הבנה' })).toBeVisible();
  if (scanning) await scan(page, 'instructions');
  await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  await expect(page.getByRole('radio', { name: 'a', exact: true })).toBeVisible();
  if (scanning) {
    await scan(page, 'quiz');
    // A wrong answer: back to the instructions with the retry notice (Q18).
    await page.getByRole('radio', { name: 'b', exact: true }).check();
    await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
    await expect(page.getByRole('alert')).toHaveText(RETRY);
    await scan(page, 'instructions, second attempt');
    await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
  }
  await page.getByRole('radio', { name: 'a', exact: true }).check();
  await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
  await expect(page.getByRole('heading', { name: WAITING }).or(page.getByTestId('game-screen'))).toBeVisible();
}

async function chooseFirst(page: Page): Promise<void> {
  await page.locator('.pt-choice').first().click();
  await page.getByRole('button', { name: 'זו הבחירה שלי' }).click();
}

const banner = (page: Page) => page.getByTestId('turn-banner');

for (const viewport of VIEWPORTS) {
  test(`axe: a live reactive game, from the join form to the final screen (${viewport.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const id = await createExperiment();
    const a = await newPage(browser, baseURL, viewport);
    const b = await newPage(browser, baseURL, viewport);
    await enter(a, id, `axe-a-${viewport.name}`, true);
    await expect(a.getByRole('heading', { name: WAITING })).toBeVisible();
    await scan(a, 'waiting for a partner');
    await enter(b, id, `axe-b-${viewport.name}`, false);
    for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 10_000 });

    for (const [number, last] of [[1, false], [2, true]] as const) {
      await expect(banner(a)).toContainText('התור שלך לבחור');
      if (number === 1) await scan(a, 'first choice');
      await chooseFirst(a);
      await expect(a.getByTestId('choice-note')).toContainText('ממתינים לשחקן השני');
      if (number === 1) await scan(a, 'choice sent');
      await chooseFirst(b);

      // The reveal: the first mover holds the turn, the other waits; each keeps when its turn comes.
      // Wait for a's screen to show the draw (it polls); after the first keep the turn passes.
      await expect(a.getByTestId('keep').or(a.getByTestId('no-click'))).toBeVisible();
      let mover = (await a.getByTestId('keep').count()) > 0 ? a : b;
      for (let step = 0; step < 2; step++) {
        const other = mover === a ? b : a;
        await expect(mover.getByTestId('keep')).toBeVisible();
        await expect(other.getByTestId('no-click')).toBeVisible();
        if (number === 1) {
          await scan(mover, step === 0 ? 'reveal, your turn' : 'your turn, last chance');
          await scan(other, 'their turn');
        }
        await mover.getByTestId('keep').click();
        if (step === 0) await expect(mover.getByTestId('no-click')).toBeVisible();
        mover = other;
      }

      await expect(a.getByTestId('result')).toBeVisible();
      await scan(a, last ? 'last result' : 'result');
      const next = last ? /^לסיכום הניסוי \(\d+\)$/ : /^לאינטראקציה הבאה \(\d+\)$/;
      for (const page of [a, b]) await page.getByRole('button', { name: next }).click();
    }
    await expect(a.getByRole('heading', { name: 'תודה על ההשתתפות!' })).toBeVisible({ timeout: 15_000 });
    await scan(a, 'final screen');
    for (const page of [a, b]) await page.context().close();
  });

  test(`axe: a live one-shot reveal (${viewport.name})`, async ({ browser, baseURL }) => {
    const id = await createExperiment({ mode: 'single' });
    const a = await newPage(browser, baseURL, viewport);
    const b = await newPage(browser, baseURL, viewport);
    await enter(a, id, `axe-one-a-${viewport.name}`, false);
    await enter(b, id, `axe-one-b-${viewport.name}`, false);
    for (const page of [a, b]) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 10_000 });
    await scan(a, 'one-shot choice');
    await chooseFirst(a);
    await chooseFirst(b);
    await expect(a.getByRole('heading', { name: 'הבחירות נחשפו' })).toBeVisible();
    await scan(a, 'one-shot reveal');
    for (const page of [a, b]) await page.context().close();
  });

  test(`axe: the not-found, closed, outside-window, full and excluded screens (${viewport.name})`, async ({ browser, baseURL }) => {
    const page = await newPage(browser, baseURL, viewport);
    await page.goto('/join/00000000-0000-4000-8000-000000000009');
    await expect(page.getByRole('heading', { name: 'הניסוי לא נמצא' })).toBeVisible();
    await scan(page, 'not found');

    const later = await createExperiment({ window: [90, 105] });
    await page.goto(`/join/${later}`);
    await expect(page.getByRole('heading', { name: 'מחוץ לחלון ההשתתפות' })).toBeVisible();
    await scan(page, 'outside the window');

    const over = await createExperiment({ window: [-180, -165] });
    await page.goto(`/join/${over}`);
    await expect(page.getByRole('heading', { name: 'הניסוי סגור' })).toBeVisible();
    await scan(page, 'closed');

    const full = await createExperiment({ cap: 2 });
    for (const identifier of ['first-in', 'second-in']) {
      expect((await admin.post('/api/participant/join', { data: { experimentId: full, identifier } })).status()).toBe(201);
    }
    await page.goto(`/join/${full}`);
    await expect(page.getByText(FULL, { exact: true })).toBeVisible();
    await scan(page, 'full');

    const id = await createExperiment();
    await page.goto(`/join/${id}`);
    await page.getByLabel(LABEL).fill(`axe-out-${viewport.name}`);
    await page.getByRole('button', { name: 'מעבר להוראות' }).click();
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
      await page.getByRole('radio', { name: 'b', exact: true }).check();
      await page.getByRole('button', { name: 'בדיקת התשובות' }).click();
    }
    await expect(page.getByRole('heading', { name: 'ההשתתפות הסתיימה' })).toBeVisible();
    await scan(page, 'excluded');
    await page.context().close();
  });

  test(`axe: every tab of the researcher's participant preview, both roles (${viewport.name})`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const page = await newPage(browser, baseURL, viewport);
    await page.goto('/games');
    await expect(page).toHaveURL(/\/admin-login$/);
    await page.getByLabel('סיסמה').fill(adminPassword());
    await page.getByRole('button', { name: 'כניסה' }).click();
    await expect(page.getByRole('heading', { name: /המשחקים האחרונים/ })).toBeVisible();
    await page.goto(`/games/${gameId}`);
    await page.getByRole('button', { name: 'תצוגת משתתף' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('לא נשמרים נתונים');
    const tabs = dialog.getByRole('tab');
    const labels = await tabs.allInnerTexts();
    expect(labels.length).toBeGreaterThanOrEqual(16);
    for (const role of [1, 2] as const) {
      await dialog.getByRole('button', { name: `שחקן ${role}`, exact: true }).click();
      for (const label of labels) {
        const tab = dialog.getByRole('tab', { name: label.trim(), exact: true });
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await scan(page, `preview, player ${role}: ${label.trim()}`, '[role="dialog"]');
      }
    }
    await page.context().close();
  });
}
