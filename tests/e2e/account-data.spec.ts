import { test, expect } from '@playwright/test';

/**
 * Clear Account Data: a generated assessment disappears from every surface
 * after confirming in Settings, and the app keeps working afterwards.
 */
test('clear account data wipes the assessment and keeps the app usable', async ({ page }) => {
  // --- generate one assessment through the UI ---
  await page.goto('/app/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });

  // --- clear it from Settings, behind a confirmation step ---
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Clear account data' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete everything' }).click();
  await expect(page.getByText(/Account data cleared/)).toBeVisible({ timeout: 10_000 });

  // --- every surface is empty afterwards ---
  await page.goto('/app');
  await expect(page.getByText('No assessments yet')).toBeVisible();
  await page.goto('/app/history');
  await expect(page.getByRole('heading', { level: 1, name: 'Question History' })).toBeVisible();
  await expect(page.locator('.table tbody tr')).toHaveCount(0);

  // --- and the app still works: a fresh generation succeeds ---
  await page.goto('/app/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
});