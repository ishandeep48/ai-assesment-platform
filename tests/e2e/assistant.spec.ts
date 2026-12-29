import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { EASY_SOLUTION } from './fixture-solution';

/**
 * AI assistant e2e (stub LLM provider): the pane is gated by the assessment
 * toggle, a syntax question gets a reply, the chat input stays reachable
 * without page-scrolling (layout regression), and the finished report records
 * the assistant usage stats. The blocked path is covered by the integration
 * suite (the stub provider never trips the guard on its own).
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

  // --- the remaining token budget is surfaced next to the timer ---
  await expect(page.getByTitle(/Remaining AI token budget and requests/)).toBeVisible();

  // --- grow the conversation, then assert the layout regression: the chat
  //     input must stay reachable and the workbench must never scroll the
  //     whole page (panes own their scrolling) ---
  for (let i = 0; i < 3; i++) {
    await page.getByLabel('Message the AI assistant').fill(`follow-up ${i + 1}`);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.waitForTimeout(350);
  }
  const layout = await page.evaluate(() => {
    const el = document.querySelector('.chat-input-row');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return {
      reachable: b.bottom <= window.innerHeight + 1 && b.top >= 0,
      pageScrollable:
        document.documentElement.scrollHeight > document.documentElement.clientHeight + 1,
    };
  });
  expect(layout, 'chat input row must exist').not.toBeNull();
  expect(layout!.reachable, 'chat input must be visible without scrolling').toBe(true);
  expect(layout!.pageScrollable, 'the workbench must not scroll the whole page').toBe(false);

  // --- copy-to-editor: the explicit insertion action puts the AI snippet
  //     into the editor (the assistant never writes to it on its own) ---
  const editorBefore = await page.evaluate(() => {
    const ed = (window as unknown as { __dapEditor: { getValue(): string } }).__dapEditor;
    return ed.getValue();
  });
  // Park the cursor MID-LINE on existing code: insertion must still start on a
  // fresh line, never glue onto the buffer (the old splice corrupted snapshots).
  await page.evaluate(() => {
    const ed = (
      window as unknown as {
        __dapEditor: { setValue(v: string): void; setPosition(p: { lineNumber: number; column: number }): void };
      }
    ).__dapEditor;
    ed.setValue('int main() {\n    int x = 1;');
    ed.setPosition({ lineNumber: 2, column: 15 }); // end of line 2 (mid-buffer)
  });
  await page.getByRole('button', { name: /Insert this code block/ }).first().click();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const ed = (window as unknown as { __dapEditor: { getValue(): string } }).__dapEditor;
        return ed.getValue();
      }),
    )
    .toContain('counts["apple"] = 3;');
  const inserted = await page.evaluate(() => {
    const ed = (window as unknown as { __dapEditor: { getValue(): string } }).__dapEditor;
    return ed.getValue();
  });
  expect(inserted).toContain('int x = 1;\n#include <unordered_map>');
  expect(inserted).not.toContain('1;#include');
  // restore the buffer so the later compile-and-run steps are unaffected
  // (the insertion itself is already recorded as an event)
  await page.evaluate((v) => {
    const ed = (window as unknown as { __dapEditor: { setValue(v: string): void } }).__dapEditor;
    ed.setValue(v);
  }, editorBefore);

  // --- finish the assessment so the report carries assistant stats ---
  // (the editor started empty — write the fixture solution, as the candidate would)
  await page.evaluate((sol) => {
    const ed = (window as unknown as { __dapEditor: { setValue(v: string): void } }).__dapEditor;
    ed.setValue(sol);
  }, EASY_SOLUTION);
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
  expect(content).toContain('4 turn(s) used, 0 blocked by answer protection');
  // AI-assisted report structure + the recorded conversation/usage sections
  expect(content).toContain('## 5. Complete AI Conversation');
  expect(content).toContain('## 6. Token Usage');
  expect(content).toContain('## 11. AI Collaboration Analysis Data');
  expect(content).toContain('counts["apple"] = 3;'); // conversation preserved verbatim
});

test('AI budget exhaustion blocks further requests and keeps the conversation', async ({ page }) => {
  // --- create an Easy assessment with AI assistance and a 1-request cap ---
  await page.goto('/app/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('switch', { name: 'Enable AI assistance' }).click();
  await page.getByLabel('Max AI requests').fill('1');
  await page.getByRole('button', { name: 'Generate question' }).click();

  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
  await page.getByRole('button', { name: 'Start assessment' }).click();

  await page.getByRole('button', { name: 'AI assistant', exact: true }).click();
  await page.getByLabel('Message the AI assistant').fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(
    page.getByText(/Which part of your program would you like me to explain/),
  ).toBeVisible({ timeout: 30_000 });

  // --- the request cap is reached: the UI warns and blocks further requests,
  //     while the conversation and the editor stay usable ---
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled({ timeout: 15_000 });
  await expect(page.getByText(/AI budget exhausted/)).toBeVisible();
  await expect(page.getByLabel('Message the AI assistant')).toBeDisabled();
  // the earlier reply is still on screen (conversation preserved)
  await expect(
    page.getByText(/Which part of your program would you like me to explain/),
  ).toBeVisible();
  // independent coding still works
  await expect(page.getByRole('button', { name: 'Run visible tests' })).toBeEnabled();
});