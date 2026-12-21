import { expect, test, type Page } from '@playwright/test';
import { toJerusalemInput } from '../src/lib/jerusalem-time.js';
import { adminPassword, apiClient, approvedGame, signIn } from './helpers.js';

async function logIn(page: Page): Promise<void> {
  await page.goto('/games');
  // Not signed in: the gate sends the browser to the sign-in page.
  await expect(page).toHaveURL(/\/admin-login$/);
  await page.getByLabel('סיסמה').fill(adminPassword());
  await page.getByRole('button', { name: 'כניסה' }).click();
  await expect(page.getByRole('heading', { name: /המשחקים האחרונים/ })).toBeVisible();
}

interface GameSpec {
  title: string;
  actions1: string[];
  actions2: string[];
}

/** Fills the four editor steps and submits the game for review. */
async function createGame(page: Page, spec: GameSpec): Promise<void> {
  await page.goto('/games/new');
  await page.getByPlaceholder('למשל, דילמת האסיר').fill(spec.title);
  for (const [p, actions] of [spec.actions1, spec.actions2].entries()) {
    const panel = page.locator('section.player-actions-panel').nth(p);
    for (let i = 2; i < actions.length; i++) await panel.getByRole('button', { name: 'הוספת פעולה' }).click();
    for (const [i, label] of actions.entries()) await page.getByLabel(`פעולה ${i + 1} לשחקן ${p + 1}`, { exact: true }).fill(label);
  }
  await page.getByRole('button', { name: 'השלב הבא' }).click();
  const cells = spec.actions1.length * spec.actions2.length;
  for (let i = 1; i <= cells; i++) {
    await page.getByLabel(`נקודות שחקן 1 בשילוב ${i}`, { exact: true }).fill(String(i));
    await page.getByLabel(`נקודות שחקן 2 בשילוב ${i}`, { exact: true }).fill(String(cells - i));
  }
  // The engine's maximum payouts (Q29): the largest cell is `cells` points at 0.1 per point.
  await expect(page.locator('.payoff-summary')).toContainText((cells * 0.1).toFixed(2));
  await page.getByRole('button', { name: 'השלב הבא' }).click();
  await page.locator('.ql-editor').fill('הוראות המשחק לבדיקה.');
  await page.getByRole('button', { name: 'השלב הבא' }).click();
  await page.getByRole('button', { name: 'הוספת שאלה' }).click();
  await page.getByLabel('נוסח שאלה 1').fill('מה בוחרים?');
  for (const [j, option] of ['כן', 'לא', 'אולי'].entries()) await page.getByLabel(`תשובה ${j + 1} לשאלה 1`).fill(option);
  await page.getByLabel('אפשרות 2 היא התשובה הנכונה').check();
  await page.getByRole('button', { name: 'הגשה לבדיקה' }).click();
  await expect(page).toHaveURL(/\/games$/);
  await expect(page.getByRole('row', { name: new RegExp(spec.title) })).toContainText('ממתין לאישור');
}

async function approveGame(page: Page, title: string): Promise<void> {
  await page.getByRole('link', { name: title, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'בדיקת המשחק' })).toBeVisible();
  await page.getByRole('button', { name: 'אישור המשחק' }).click();
  await expect(page).toHaveURL(/\/games$/);
  await expect(page.getByRole('row', { name: new RegExp(title) })).toContainText('מאושר');
}

test('signs in, builds a 2x2 and a 3x4 game, approves both, and opens an experiment with three windows', async ({ page, playwright, baseURL }) => {
  await logIn(page);

  await createGame(page, { title: 'משחק 2x2 לבדיקה', actions1: ['למעלה', 'למטה'], actions2: ['שמאל', 'ימין'] });
  await createGame(page, {
    title: 'משחק 3x4 לבדיקה',
    actions1: ['א', 'ב', 'ג'],
    actions2: ['1', '2', '3', '4'],
  });
  await approveGame(page, 'משחק 2x2 לבדיקה');
  await approveGame(page, 'משחק 3x4 לבדיקה');

  // An approved game is read-only: the editor offers a copy instead of saving.
  await page.getByRole('link', { name: 'משחק 3x4 לבדיקה', exact: true }).click();
  await expect(page.getByRole('button', { name: 'שכפול לעריכה' })).toBeVisible();
  await expect(page.getByPlaceholder('למשל, דילמת האסיר')).toBeDisabled();

  await page.goto('/experiments/new');
  await page.getByLabel('שם הניסוי').fill('ניסוי עם שלושה חלונות');
  await page.getByLabel('המשחק בניסוי').selectOption({ label: 'משחק 3x4 לבדיקה' });
  await page.getByRole('button', { name: 'הוספת חלון השתתפות' }).click();
  await page.getByRole('button', { name: 'הוספת חלון השתתפות' }).click();
  const opens = page.getByLabel('פתיחת הצטרפות');
  await expect(opens).toHaveCount(3);
  const shown: string[] = [];
  for (let i = 0; i < 3; i++) shown.push(await opens.nth(i).inputValue());
  await page.getByRole('button', { name: 'שמירת הניסוי' }).click();
  await expect(page).toHaveURL(/\/experiments$/);
  await expect(page.locator('.experiment-card', { hasText: 'ניסוי עם שלושה חלונות' })).toContainText('3 חלונות');

  // Stored in UTC, entered in Israel time even though this browser runs in New York.
  const api = await apiClient(playwright, baseURL, '203.0.113.40');
  await signIn(api);
  const { experiments } = (await (await api.get('/api/admin/experiments')).json()) as {
    experiments: { title: string; game_title: string; windows: { window_index: number; join_opens_at: string; join_closes_at: string; session_ends_at: string }[] }[];
  };
  const saved = experiments.find((e) => e.title === 'ניסוי עם שלושה חלונות');
  expect(saved?.game_title).toBe('משחק 3x4 לבדיקה');
  expect(saved?.windows.map((w) => toJerusalemInput(w.join_opens_at))).toEqual(shown);
  for (const w of saved?.windows ?? []) {
    expect(Date.parse(w.join_closes_at) - Date.parse(w.join_opens_at)).toBe(15 * 60_000);
    expect(Date.parse(w.session_ends_at) - Date.parse(w.join_closes_at)).toBe(60 * 60_000);
  }
  await api.dispose();
});

test('the editor marks each failing field before anything is sent (Q10, Q28)', async ({ page }) => {
  await logIn(page);
  await page.goto('/games/new');
  await page.getByLabel('פעולה 2 לשחקן 1', { exact: true }).fill('פעולה א׳');
  await page.getByRole('button', { name: 'הגשה לבדיקה' }).click();
  await expect(page.locator('.error-summary')).toContainText('לפני הגשה לאישור');
  await expect(page.getByPlaceholder('למשל, דילמת האסיר')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('פעולה 2 לשחקן 1', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  // Fixing a field clears its mark at once.
  await page.getByPlaceholder('למשל, דילמת האסיר').fill('משחק עם שגיאות');
  await expect(page.getByPlaceholder('למשל, דילמת האסיר')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page).toHaveURL(/\/games\/new$/);
});

test('the experiment form locks the frozen settings once a participant has joined (Q6)', async ({ page, playwright, baseURL }) => {
  const api = await apiClient(playwright, baseURL, '203.0.113.50');
  await signIn(api);
  const gameId = await approvedGame(api, 'משחק לניסוי נעול');
  const opens = Date.parse('2031-05-06T07:00:00.000Z');
  const created = await api.post('/api/admin/experiments', {
    data: {
      title: 'ניסוי נעול',
      game_id: gameId,
      learning_interactions: 2,
      decision_seconds: 20,
      mode: 'single',
      conversion: '0.5',
      identifier_label: 'קוד משתתף',
      participant_cap: 30,
      windows: [
        { join_opens_at: new Date(opens).toISOString(), join_closes_at: new Date(opens + 15 * 60_000).toISOString() },
        { join_opens_at: new Date(opens + 86_400_000).toISOString(), join_closes_at: new Date(opens + 86_400_000 + 15 * 60_000).toISOString() },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const { experiment } = (await created.json()) as { experiment: { id: string } };
  const hook = await playwright.request.newContext();
  expect((await hook.post(`${process.env.E2E_API_URL}/__e2e/participant`, { data: { experiment_id: experiment.id, identifier: 'p-ui' } })).status()).toBe(201);
  await Promise.all([hook.dispose(), api.dispose()]);

  await logIn(page);
  await page.goto(`/experiments/${experiment.id}`);
  await expect(page.getByText('משתתפים כבר הצטרפו לניסוי')).toBeVisible();
  await expect(page.getByLabel('זמן לכל החלטה (בשניות)')).toBeDisabled();
  await expect(page.getByLabel('המשחק בניסוי')).toBeDisabled();
  await expect(page.getByLabel('שקלים לנקודה')).toBeDisabled();
  await expect(page.getByLabel('שם הניסוי')).toBeEnabled();
  // The joined window stays; the empty one can go.
  const remove = page.getByRole('button', { name: 'מחיקת חלון' });
  await expect(remove.nth(0)).toBeDisabled();
  await expect(remove.nth(1)).toBeEnabled();
  await page.getByLabel('שם הניסוי').fill('ניסוי נעול, בשם חדש');
  await page.getByRole('button', { name: 'שמירת הניסוי' }).click();
  await expect(page).toHaveURL(/\/experiments$/);
  await expect(page.locator('.experiment-card', { hasText: 'ניסוי נעול, בשם חדש' })).toContainText('משתתף אחד');
});
