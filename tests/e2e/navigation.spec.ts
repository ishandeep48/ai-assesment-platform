import { test, expect } from '@playwright/test';

/**
 * Question History + Performance Analysis pages: sidebar navigation, rendering,
 * and (for the archive) that a generated question actually lands in the list.
 */

test('sidebar links open the Question History and Performance pages', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  await page.getByRole('link', { name: 'Question History' }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Question History' }),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Performance' }).click();
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Performance Analysis' }),
  ).toBeVisible();
});

test('Question History archives a generated question', async ({ page }) => {
  await page.goto('/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });

  await page.goto('/history');
  await page.waitForLoadState('networkidle');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Question History' }),
  ).toBeVisible();
  // The generated (Easy stub) question is archived with its title.
  await expect(page.locator('.table tbody tr').first()).toBeVisible();
  await expect(page.getByText('Counting the Positive Numbers').first()).toBeVisible();
});

test('Performance Analysis renders summary stats and the trend card', async ({ page }) => {
  await page.goto('/analytics');
  await page.waitForLoadState('networkidle');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Performance Analysis' }),
  ).toBeVisible();
  await expect(page.locator('.stat-row').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Score trend' })).toBeVisible();
});