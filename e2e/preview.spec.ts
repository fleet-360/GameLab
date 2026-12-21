// The researcher's participant preview (spec sections 3, 5 and 15): from the game editor, every
// participant screen for both roles, drawn by the live participant components with sample states
// from the engine. Nothing is sent to the participant API. The sample game is the helpers'
// prisoner's dilemma: A/B for player 1, C/D for player 2, 0.2 shekels a point.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminPassword, apiClient, approvedGame, signIn } from './helpers.js';

const RETRY = 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.';

async function logIn(page: Page): Promise<void> {
  await page.goto('/games');
  await expect(page).toHaveURL(/\/admin-login$/);
  await page.getByLabel('סיסמה').fill(adminPassword());
  await page.getByRole('button', { name: 'כניסה' }).click();
  await expect(page.getByRole('heading', { name: /המשחקים האחרונים/ })).toBeVisible();
}

/** Opens one preview screen by its tab and returns the phone frame. */
async function show(page: Page, label: string): Promise<Locator> {
  await page.getByRole('tab', { name: label, exact: true }).click();
  await expect(page.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
  return page.getByTestId('preview-phone');
}

test('the game editor previews every participant screen, for both roles, and saves nothing', async ({ page, playwright, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  const admin = await apiClient(playwright, baseURL, '203.0.113.60');
  await signIn(admin);
  const gameId = await approvedGame(admin, 'Preview game');
  await admin.dispose();

  const participantCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/participant')) participantCalls.push(request.url());
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await logIn(page);
  await page.goto(`/games/${gameId}`);
  await page.getByRole('button', { name: 'תצוגת משתתף' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('לא נשמרים נתונים');

  const shots = process.env.PREVIEW_SHOTS === '1';
  for (const role of [1, 2] as const) {
    await dialog.getByRole('button', { name: `שחקן ${role}`, exact: true }).click();
    const sides: [readonly [string, string], readonly [string, string]] = [['A', 'B'], ['C', 'D']];
    const [mine, theirs] = role === 1 ? sides : [sides[1], sides[0]];
    const capture = async (name: string, phone: Locator) => {
      if (shots) await phone.screenshot({ path: testInfo.outputPath(`role${role}-${name}.png`) });
    };

    // The entry: join, instructions, a failed quiz back to the instructions (Q18), then a pass.
    let phone = await show(page, 'הזדהות');
    await expect(phone.getByRole('heading', { name: 'ניסוי לדוגמה' })).toBeVisible();
    await capture('join', phone);
    await phone.getByLabel('קוד משתתף').fill('demo');
    await phone.getByRole('button', { name: 'מעבר להוראות' }).click();
    await expect(phone.getByText('Instructions')).toBeVisible();
    await expect(phone.getByRole('table')).toBeVisible();
    await capture('instructions', phone);
    await phone.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
    await expect(phone.getByText('ניסיון 1 מתוך 2 · ענו על כל השאלות')).toBeVisible();
    await capture('quiz', phone);
    await phone.getByRole('radio', { name: 'b', exact: true }).check();
    await phone.getByRole('button', { name: 'בדיקת התשובות' }).click();
    await expect(phone.getByRole('alert')).toHaveText(RETRY);
    await phone.getByRole('button', { name: 'מעבר לבדיקת הבנה' }).click();
    await phone.getByRole('radio', { name: 'a', exact: true }).check();
    await phone.getByRole('button', { name: 'בדיקת התשובות' }).click();
    await expect(phone.getByRole('heading', { name: 'מחפשים לך שותף למשחק' })).toBeVisible();
    await capture('waiting', phone);

    // The game, as this role sees it.
    phone = await show(page, 'בחירה ראשונה');
    await expect(phone.getByTestId('turn-banner')).toContainText('התור שלך לבחור');
    await expect(phone.locator('.pt-choice')).toHaveText(mine);
    await expect(phone.getByTestId('countdown')).toHaveAttribute('aria-label', 'נותרו 24 שניות');
    await capture('choose', phone);

    phone = await show(page, 'הזדמנות שנייה');
    await expect(phone.getByTestId('second-chance')).toBeVisible();
    await capture('second-chance', phone);

    phone = await show(page, 'הבחירה נשלחה');
    await expect(phone.getByTestId('choice-note')).toHaveText(`בחרת: ${mine[0]} · ממתינים לשחקן השני`);
    await expect(phone.getByRole('button')).toHaveCount(0);
    await capture('sent', phone);

    phone = await show(page, 'חשיפה והגרלה');
    await expect(phone.getByTestId('turn-banner')).toContainText('הוגרלת לקבל ראשון/ה אפשרות לשנות');
    await expect(phone.getByTestId('change')).toHaveText(`לשנות ל־${mine[1]}את/ה תקבל/י 5, השחקן השני יקבל 0`);
    await expect(phone.getByTestId('keep-next')).toHaveText('אם תשאיר/י, השחקן השני יקבל הזדמנות לשנות');
    await expect(phone.locator('tr[aria-current="true"] td')).toHaveText([mine[0], theirs[0], '3', '3']);
    await capture('reveal', phone);

    phone = await show(page, 'התור של השחקן השני');
    await expect(phone.getByTestId('turn-banner')).toContainText('התור של השחקן השני');
    await expect(phone.getByTestId('no-click')).toHaveText('אין צורך ללחוץ. אם הוא ישנה, התור יחזור אליך.');
    await expect(phone.getByRole('button')).toHaveCount(0);
    await capture('their-turn', phone);

    phone = await show(page, 'התור שלך');
    await expect(phone.getByTestId('turn-banner')).toContainText(`השחקן השני שינה ל־${theirs[1]}`);
    await expect(phone.getByTestId('keep-next')).toHaveText('אם תשאיר/י, האינטראקציה תסתיים');
    await capture('your-turn', phone);

    phone = await show(page, 'תוצאה');
    await expect(phone.getByText('השחקן השני השאיר את הבחירה שלו, ולכן זו התוצאה הסופית.')).toBeVisible();
    await expect(phone.getByTestId('result').locator('.pt-player-action')).toHaveText([mine[0], theirs[1]]);
    await capture('result', phone);

    phone = await show(page, 'חד־פעמי: בחירה');
    await expect(phone.getByText('אחרי ששניכם תבחרו, תראו את התוצאה. אין שינויים אחרי הבחירה.')).toBeVisible();
    phone = await show(page, 'חד־פעמי: חשיפה');
    await expect(phone.getByRole('heading', { name: 'הבחירות נחשפו' })).toBeVisible();
    await capture('one-shot-reveal', phone);

    phone = await show(page, 'השחקן השני עזב');
    await expect(phone.getByTestId('lobby-notice')).toContainText('השחקן השני התנתק');
    await capture('partner-left', phone);

    phone = await show(page, 'סיום ותשלום');
    await expect(phone.getByRole('heading', { name: 'תודה על ההשתתפות!' })).toBeVisible();
    await expect(phone.getByTestId('payment-amount')).toHaveText('₪ 0.00');
    await expect(phone.getByText('0 × 0.2 ₪ לנקודה')).toBeVisible();
    await capture('final', phone);

    phone = await show(page, 'לא עבר את הבדיקה');
    await expect(phone.getByText('לא עברתם את בדיקת ההבנה בשני הניסיונות')).toBeVisible();
  }
  expect(participantCalls).toEqual([]);
});
