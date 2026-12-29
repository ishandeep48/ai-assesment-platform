import { test, expect } from '@playwright/test';

/**
 * System-wide error pages: unknown client routes render the 404 page (exactly
 * one h1), unknown API paths answer JSON 404 instead of the SPA html, and the
 * 404 page offers a way back.
 */
test('unknown client routes render the system-wide 404 page', async ({ page }) => {
  await page.goto('/app/definitely-not-a-page');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
  expect(await page.locator('h1').count()).toBe(1);
  await expect(page.getByRole('link', { name: /Go to dashboard/ })).toBeVisible();

  // Same page for unauthenticated/bad root-level paths.
  await page.goto('/definitely-not-a-page');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
});

test('unknown API paths answer JSON 404, not the SPA html', async ({ page }) => {
  const res = await page.request.get('/api/definitely-not-an-endpoint');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type']).toContain('application/json');
  expect((await res.json()).error).toBe('Not found');
});