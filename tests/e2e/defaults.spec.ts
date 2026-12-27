import { test, expect } from '@playwright/test';

/**
 * New-assessment defaults: toggles configured in Settings pre-select the
 * AI-assistance and educational-reveal switches on the New assessment page,
 * while remaining editable there per assessment.
 */
test('settings defaults pre-select the new-assessment toggles', async ({ page }) => {
  // --- turn both defaults on in Settings ---
  await page.goto('/app/settings');
  const aiDefault = page.getByRole('switch', { name: 'Default AI assistance' });
  const revealDefault = page.getByRole('switch', { name: 'Default educational reveal' });
  await expect(aiDefault).toBeVisible();
  await expect(revealDefault).toBeVisible();
  await aiDefault.click();
  await revealDefault.click();
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible({ timeout: 10_000 });

  // --- the New assessment page picks the defaults up ---
  await page.goto('/app/new');
  const aiToggle = page.getByRole('switch', { name: 'Enable AI assistance' });
  const revealToggle = page.getByRole('switch', { name: 'Enable educational reveal' });
  await expect(aiToggle).toHaveAttribute('aria-checked', 'true');
  await expect(revealToggle).toHaveAttribute('aria-checked', 'true');

  // --- they stay editable per assessment ---
  await aiToggle.click();
  await expect(aiToggle).toHaveAttribute('aria-checked', 'false');

  // --- cleanup: restore the defaults to off so other tests are unaffected ---
  await page.goto('/app/settings');
  await aiDefault.click();
  await revealDefault.click();
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible({ timeout: 10_000 });
});