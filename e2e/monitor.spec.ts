// The experiment's status page during a game (stage 5): the monitor refreshing every 5 seconds
// while two browser contexts play, the release button for a participant still entering (Q23),
// and downloading the three CSV files through the page's links, checked byte for byte: the BOM,
// the CLAUDE.md columns, CRLF, the Hebrew and the formula guard (tests/helpers/export-check.ts).
import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { guarded, parseExportFile, type ExportFileName } from '../tests/helpers/export-check.js';
import { adminPassword, apiClient, approvedGame, signIn } from './helpers.js';

const LABEL = 'מספר סטודנט';
const TITLE = 'ניסוי מעקב';
const GAME_TITLE = 'Monitor game';
const PLAYERS = ['נועם', '-7'] as const;
const ENTERING = 'ממתין-לשחרור';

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
  await expect(page.getByRole('heading', { name: 'מחפשים לך שותף למשחק' }).or(page.getByTestId('game-screen'))).toBeVisible();
}

async function adminPage(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const page = await newBrowserPage(browser, baseURL);
  await page.goto('/games');
  await expect(page).toHaveURL(/\/admin-login$/);
  await page.getByLabel('סיסמה').fill(adminPassword());
  await page.getByRole('button', { name: 'כניסה' }).click();
  await expect(page.getByRole('heading', { name: /המשחקים האחרונים/ })).toBeVisible();
  return page;
}

/** A statistic tile's value on the status page. */
const stat = (page: Page, group: string, label: string) =>
  page.getByTestId(group).locator('.status-stat').filter({ hasText: label }).locator('strong');

test('the status page follows a live game, releases an entering participant and downloads the three files', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const api = await apiClient(playwright, baseURL, '203.0.113.50');
  await signIn(api);
  const gameId = await approvedGame(api, GAME_TITLE);
  const now = Date.now();
  const created = await api.post('/api/admin/experiments', {
    data: {
      title: TITLE,
      game_id: gameId,
      learning_interactions: 1,
      decision_seconds: 120,
      mode: 'reactive',
      conversion: '0.2',
      identifier_label: LABEL,
      participant_cap: 10,
      windows: [{ join_opens_at: new Date(now - 60_000).toISOString(), join_closes_at: new Date(now + 30 * 60_000).toISOString(), session_ends_at: null }],
    },
  });
  expect(created.status()).toBe(201);
  const id = ((await created.json()) as { experiment: { id: string } }).experiment.id;
  expect((await api.patch(`/api/admin/experiments/${id}/status`, { data: { status: 'active' } })).status()).toBe(200);

  // A participant who joined and never answered the check: the one the researcher can release.
  const hook = await playwright.request.newContext();
  const insert = () => hook.post(`${process.env.E2E_API_URL}/__e2e/participant`, { data: { experiment_id: id, identifier: ENTERING } });
  expect((await insert()).status()).toBe(201);

  // Two players, matched into a game.
  const players = [await newBrowserPage(browser, baseURL), await newBrowserPage(browser, baseURL)];
  for (const [i, page] of players.entries()) await toLobby(page, id, PLAYERS[i] ?? '');
  for (const page of players) await expect(page.getByTestId('game-screen')).toBeVisible({ timeout: 10_000 });

  // The status page during the game.
  const admin = await adminPage(browser, baseURL);
  await admin.goto(`/experiments/${id}/status`);
  await expect(admin.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(admin.getByTestId('monitor-windows')).toContainText('ההצטרפות פתוחה');
  await expect(admin.getByTestId('monitor-windows')).toContainText('3 משתתפים');
  await expect(stat(admin, 'monitor-participants', 'סך הכול הצטרפו')).toHaveText('3');
  await expect(stat(admin, 'monitor-participants', 'משחקים כעת')).toHaveText('2');
  await expect(stat(admin, 'monitor-participants', 'בהוראות ובבדיקת ההבנה')).toHaveText('1');
  await expect(stat(admin, 'monitor-participants', 'תפוסה מתוך המכסה')).toHaveText('3 / 10');
  await expect(stat(admin, 'monitor-interactions', 'בעיצומן')).toHaveText('1');
  const active = admin.getByTestId('monitor-active');
  for (const name of PLAYERS) await expect(active).toContainText(name);
  await expect(active).toContainText('בחירה ראשונית');
  await expect(admin.getByText(/מתעדכן כל 5 שניות · עודכן/)).toBeVisible();

  // Both choose; the page shows the turn without a reload, on its 5 s refresh.
  for (const page of players) {
    await page.locator('.pt-choice').first().click();
    await page.getByRole('button', { name: 'זו הבחירה שלי' }).click();
  }
  await expect(active).toContainText(/תור שחקן [12]/, { timeout: 12_000 });

  // The release button, after the confirmation (Q23).
  const entering = admin.getByTestId('monitor-entering');
  await expect(entering).toContainText(ENTERING);
  admin.once('dialog', (dialog) => {
    expect(dialog.message()).toContain(ENTERING);
    void dialog.accept();
  });
  await entering.getByRole('button', { name: 'שחרור המזהה' }).click();
  await expect(admin.getByText(`המזהה ${ENTERING} שוחרר ויכול להצטרף שוב.`)).toBeVisible();
  await expect(entering).toContainText('אין משתתפים בשלב הזה.');
  await expect(stat(admin, 'monitor-participants', 'סך הכול הצטרפו')).toHaveText('2', { timeout: 12_000 });
  // The identifier can join again.
  expect((await insert()).status()).toBe(201);

  // The three downloads, during the game, through the page's links.
  const files: Partial<Record<ExportFileName, Record<string, string>[]>> = {};
  for (const [file, label] of [
    ['participants.csv', 'משתתפים'],
    ['interactions.csv', 'סיכום אינטראקציות'],
    ['events.csv', 'אירועים מפורטים'],
  ] as const) {
    const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('link', { name: new RegExp(label) }).click()]);
    expect(download.suggestedFilename()).toBe(`${TITLE}_${file}`);
    const bytes = await readFile(await download.path());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    files[file] = parseExportFile(file, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  }
  const participants = files['participants.csv'] ?? [];
  expect(participants.map((p) => p.identifier).sort()).toEqual([guarded(PLAYERS[1]), PLAYERS[0], ENTERING].sort());
  expect(participants.every((p) => p.experiment_title === TITLE)).toBe(true);
  // Every row of every file names the experiment's game (Q42).
  for (const rows of Object.values(files)) expect(rows.every((row) => row.game_id === gameId && row.game_title === GAME_TITLE)).toBe(true);
  expect(participants.filter((p) => p.status === 'playing')).toHaveLength(2);
  const [interaction] = files['interactions.csv'] ?? [];
  expect(files['interactions.csv']).toHaveLength(1);
  expect(interaction?.status).toBe('in_progress');
  expect(interaction?.is_test).toBe('learning');
  expect([interaction?.participant1_identifier, interaction?.participant2_identifier].sort()).toEqual([guarded(PLAYERS[1]), PLAYERS[0]].sort());
  expect(interaction?.initial_action1).toBe('A');
  expect(interaction?.initial_action2).toBe('C');
  const events = (files['events.csv'] ?? []).map((e) => e.event_type);
  expect(events.slice(0, 4)).toEqual(['start', 'initial_choice', 'initial_choice', 'phase']);

  await hook.dispose();
  await api.dispose();
  for (const page of [...players, admin]) await page.context().close();
});
