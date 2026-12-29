import { test, expect } from '@playwright/test';

/**
 * The ideation reasoning dropdown must be a real, working select: presets
 * round-trip through Settings, and "Custom…" exposes a free-form input for any
 * reasoning_effort level the server supports. Stage-2 generation ignores this
 * value server-side (always reasoning off) — asserted in unit tests.
 */
test('ideation reasoning dropdown round-trips and custom levels stick', async ({ page }) => {
  await page.goto('/app/settings');
  await page.waitForLoadState('networkidle');
  const sel = page.locator('#reasoning');
  await expect(sel).toBeVisible();

  // Preset level survives a save + reload.
  await sel.selectOption('xhigh');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(sel).toHaveValue('xhigh');

  // "Custom…" exposes the free-form input and the typed level sticks.
  // NB: the value must NOT be a preset, or the control (correctly) collapses
  // it back into the preset option — 'auto' stands in for a server-specific
  // level this platform doesn't preset.
  await sel.selectOption('custom');
  const custom = page.getByPlaceholder('any reasoning_effort your server accepts');
  await expect(custom).toBeVisible();
  await custom.fill('auto');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(sel).toHaveValue('custom');
  await expect(page.getByPlaceholder('any reasoning_effort your server accepts')).toHaveValue(
    'auto',
  );

  // Leave the shared e2e DB back at defaults for later specs/screenshots.
  await sel.selectOption('none');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
});