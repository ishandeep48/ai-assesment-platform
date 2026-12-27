import { test, expect } from '@playwright/test';
import path from 'node:path';

/**
 * Rendered verification for the UI/motion audit (spec acceptance criterion 15):
 * every page in both themes at 1280px and 375px, plus the workbench and results
 * of a real stub assessment. Screenshots land in tests/e2e/screenshots/.
 */

const OUT = path.join('tests', 'e2e', 'screenshots');

async function setTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => localStorage.setItem('dap-theme', t), theme);
}

/**
 * Scroll the landing top-to-bottom so every scroll-reveal fires (Playwright's
 * full-page capture does not scroll, and unrevealed sections would be blank),
 * then return to the top and let the last transitions finish.
 */
async function settleLanding(page: import('@playwright/test').Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 360) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(800);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} @1280`, () => {
    test.use({ viewport: { width: 1280, height: 800 } });
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    for (const [name, route] of [
      ['landing', '/'],
      ['dashboard', '/app'],
      ['new-assessment', '/app/new'],
      ['settings', '/app/settings'],
    ] as const) {
      test(`screenshot ${name}`, async ({ page }) => {
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        if (route === '/') await settleLanding(page);
        await page.screenshot({ path: path.join(OUT, `${theme}-1280-${name}.png`), fullPage: true });
      });
    }

    test('workbench + results screenshots', async ({ page }) => {
      await page.goto('/app/new');
      await page.getByRole('button', { name: 'Easy', exact: true }).click();
      await page.getByRole('button', { name: 'Generate question' }).click();
      await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
        timeout: 90_000,
      });
      await page.screenshot({
        path: path.join(OUT, `${theme}-1280-ready.png`),
        fullPage: true,
      });
      await page.getByRole('button', { name: 'Start assessment' }).click();
      await expect(page.getByText('main.cpp')).toBeVisible();
      await page.getByRole('button', { name: 'Run visible tests' }).click();
      await expect(page.getByText(/visible tests passed/)).toBeVisible({ timeout: 60_000 });
      await page.screenshot({
        path: path.join(OUT, `${theme}-1280-workbench.png`),
        fullPage: true,
      });

      await page.evaluate(() => {
        const ed = (window as unknown as { __dapEditor: { getValue(): string; setValue(v: string): void } })
          .__dapEditor;
        ed.setValue(ed.getValue().replace('if (x >= 0)', 'if (x > 0)'));
      });
      await page.getByRole('button', { name: 'Run visible tests' }).click();
      await expect(page.getByText(/2\/2 visible tests passed/)).toBeVisible({ timeout: 60_000 });
      await page.getByRole('button', { name: 'Submit', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Submit' }).click();
      await expect(page.getByRole('heading', { name: /Results —/ })).toBeVisible({ timeout: 90_000 });
      await page.screenshot({
        path: path.join(OUT, `${theme}-1280-results.png`),
        fullPage: true,
      });
    });
  });

  test.describe(`${theme} @375`, () => {
    test.use({ viewport: { width: 375, height: 812 } });
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    for (const [name, route] of [
      ['landing', '/'],
      ['dashboard', '/app'],
      ['new-assessment', '/app/new'],
      ['settings', '/app/settings'],
    ] as const) {
      test(`screenshot ${name}`, async ({ page }) => {
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        if (route === '/') await settleLanding(page);
        // no sideways scrolling on small screens
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'horizontal overflow at 375px').toBeLessThanOrEqual(1);
        await page.screenshot({ path: path.join(OUT, `${theme}-375-${name}.png`), fullPage: true });
      });
    }

    test('workbench screenshot', async ({ page }) => {
      await page.goto('/app/new');
      await page.getByRole('button', { name: 'Easy', exact: true }).click();
      await page.getByRole('button', { name: 'Generate question' }).click();
      await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
        timeout: 90_000,
      });
      await page.getByRole('button', { name: 'Start assessment' }).click();
      await expect(page.getByText('main.cpp')).toBeVisible();
      await page.screenshot({
        path: path.join(OUT, `${theme}-375-workbench.png`),
        fullPage: true,
      });
    });
  });
}

test('reduced motion disables transitions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app');
  await page.waitForLoadState('networkidle');
  const durations = await page.evaluate(() => {
    const btn = document.querySelector('.btn');
    if (!btn) return null;
    return getComputedStyle(btn).transitionDuration;
  });
  expect(durations).not.toBeNull();
  // tokens.css zeroes all durations under prefers-reduced-motion
  expect(durations!.split(',').every((d) => d.trim() === '0s')).toBe(true);
});