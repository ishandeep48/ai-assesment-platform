import { test, expect } from '@playwright/test';
import fs from 'node:fs';

/**
 * AI assistant e2e (stub LLM provider): the pane is gated by the assessment
 * toggle, a syntax question gets a reply, and the finished report records the
 * assistant usage stats. The blocked path is covered by the integration suite
 * (the stub provider never trips the guard on its own).
 */
test('AI assistant: gated pane, chat reply, report usage stats', async ({ page, context }) => {
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();

  // --- create an Easy assessment WITH AI assistance enabled ---
  await page.getByRole('button', { name: 'New assessment' }).first().click();
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('switch', { name: 'Enable AI assistance' }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();

  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
  await page.getByRole('button', { name: 'Start assessment' }).click();

  // --- the assistant toggle + pane appear only because the toggle was on ---
  const toggle = page.getByRole('button', { name: 'AI assistant', exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(
    page.getByText(/cannot see hidden tests or the reference solution/),
  ).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // --- chat round-trip: the stub reply is deterministic ---
  await page.getByLabel('Message the AI assistant').fill('how do I declare an unordered_map?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(
    page.getByText(/Which part of your program would you like me to explain/),
  ).toBeVisible({ timeout: 30_000 });

  // --- finish the assessment so the report carries assistant stats ---
  await page.evaluate(() => {
    const ed = (window as unknown as { __dapEditor: { getValue(): string; setValue(v: string): void } })
      .__dapEditor;
    const fixed = ed.getValue().replace('if (x >= 0)', 'if (x > 0)');
    if (fixed === ed.getValue()) throw new Error('fix not applicable');
    ed.setValue(fixed);
  });
  await page.getByRole('button', { name: 'Run visible tests' }).click();
  await expect(page.getByText(/2\/2 visible tests passed/)).toBeVisible({ timeout: 60_000 });

  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('heading', { name: /Results —/ })).toBeVisible({ timeout: 90_000 });

  // --- the copy button puts the report markdown on the clipboard ---
  const origin = new URL(page.url()).origin;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const copyBtn = page.getByRole('button', { name: 'Copy Markdown' });
  await expect(copyBtn).toBeVisible();
  await copyBtn.click();
  await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible({ timeout: 10_000 });
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip.length).toBeGreaterThan(200);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download Markdown report' }).click(),
  ]);
  const p = await download.path();
  expect(p).toBeTruthy();
  const content = fs.readFileSync(p!, 'utf8');
  expect(content).toContain('**AI assistant:** enabled');
  expect(content).toContain('1 turn(s) used, 0 blocked by answer protection');
});