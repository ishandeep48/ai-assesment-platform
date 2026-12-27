import { test, expect } from '@playwright/test';

/**
 * Regression: typing used to rewind the editor to a stale server copy. The
 * debounced save captured a stale `code` closure, so it persisted an older
 * version (or skipped), cleared the dirty flag, and the 1.5s poll-sync then
 * clobbered the live buffer. These tests type faster than the debounce, outlast
 * the poll cycles, and assert the buffer keeps the text and the save lands.
 */

async function startAssessment(page: import('@playwright/test').Page) {
  await page.goto('/app/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
  await page.getByRole('button', { name: 'Start assessment' }).click();
  await expect(page.getByText('main.cpp')).toBeVisible();
}

const editorValue = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __dapEditor?: { getValue(): string } };
    return w.__dapEditor?.getValue() ?? '';
  });

test('fast typing survives the debounced-save + poll cycle without rewinding', async ({
  page,
}) => {
  await startAssessment(page);

  // Type a distinctive marker as fast as possible (outruns the 1s debounce).
  await page.locator('.editor-host').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n// DAP_REWIND_PROBE_77');

  // Outlast the 1s save debounce and two 1.5s poll cycles.
  await page.waitForTimeout(4000);

  // The marker must still be in the buffer (the editor did not rewind), and the
  // save must have persisted it (the "unsaved changes" dot clears).
  expect(await editorValue(page)).toContain('DAP_REWIND_PROBE_77');
  await expect(page.locator('.dirty-dot')).toHaveCount(0);
});

test('saved code reaches the server (survives a reload)', async ({ page }) => {
  await startAssessment(page);

  await page.locator('.editor-host').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n// DAP_PERSIST_PROBE_88');
  await page.waitForTimeout(2500); // let the debounced save land

  await page.reload();
  await expect(page.getByText('main.cpp')).toBeVisible();
  await page.waitForTimeout(500); // let the editor mount + load workingCode

  expect(await editorValue(page)).toContain('DAP_PERSIST_PROBE_88');
});