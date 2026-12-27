import { test, expect } from '@playwright/test';

/**
 * Full UI lifecycle against the stub LLM provider and the real sandbox:
 * create → generate → validate → start → run (fail) → fix → run (pass)
 * → submit → hidden evaluation → results → report download.
 */
test('full assessment lifecycle via the UI', async ({ page }) => {
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();

  // --- create an Easy assessment (fixture has a known one-line fix) ---
  await page.getByRole('button', { name: 'New assessment' }).first().click();
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();

  // --- generation + sandbox validation ---
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
  await expect(page.getByText('Counting the Positive Numbers')).toBeVisible();
  await page.getByRole('button', { name: 'Start assessment' }).click();

  // --- workbench ---
  await expect(page.getByText('main.cpp')).toBeVisible();
  await expect(page.locator('.timer')).toBeVisible();
  await expect(page.getByText(/6 hidden/)).toBeVisible();

  // --- run the buggy starter: must fail at least one visible test ---
  await page.getByRole('button', { name: 'Run visible tests' }).click();
  await expect(page.getByText(/visible tests passed/)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.test-chip.fail').first()).toBeVisible();

  // --- fix the bug through the editor model (exposed for e2e) ---
  await page.evaluate(() => {
    const ed = (window as unknown as { __dapEditor: { getValue(): string; setValue(v: string): void } })
      .__dapEditor;
    const fixed = ed.getValue().replace('if (x >= 0)', 'if (x > 0)');
    if (fixed === ed.getValue()) throw new Error('fix not applicable');
    ed.setValue(fixed);
  });

  await page.getByRole('button', { name: 'Run visible tests' }).click();
  await expect(page.getByText(/2\/2 visible tests passed/)).toBeVisible({ timeout: 60_000 });

  // --- submit with confirmation dialog ---
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('freezes your current code');
  await dialog.getByRole('button', { name: 'Submit' }).click();

  // --- results ---
  await expect(page.getByRole('heading', { name: /Results —/ })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('/ 100')).toBeVisible();
  await expect(page.getByText('6/6 passed')).toBeVisible();
  await expect(page.getByText('No failures — every hidden test passed.')).toBeVisible();

  // --- report download ---
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download Markdown report' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    /^debugging_assessment_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.md$/,
  );

  // --- history shows the completed assessment with its report link ---
  await page.goto('/app');
  await expect(page.getByRole('link', { name: 'Report' }).first()).toBeVisible();
});