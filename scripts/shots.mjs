// Regenerate docs/screenshots/*.png for the AI-assisted (de-debugged) UI.
// Usage: node scripts/shots.mjs  (expects stub server on :5199)
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'docs', 'screenshots');
const BASE = 'http://localhost:5199';
mkdirSync(OUT, { recursive: true });

const EASY_SOLUTION = `#include <iostream>
#include <string>
#include <vector>
using namespace std;

int main() {
    int n;
    if (!(cin >> n)) return 0;
    int positives = 0;
    for (int i = 0; i < n; i++) {
        int x;
        cin >> x;
        if (x > 0) positives++;
    }
    cout << positives << endl;
    return 0;
}
`;

async function api(p, opts = {}) {
  const r = await fetch(BASE + '/api' + p, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error(p + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

// Landing (dark default, then light).
//
// prefers-reduced-motion neutralises every scroll-reveal (.lp-reveal -> opacity 1)
// and the hero entrance ([data-rise] -> animation: none, base opacity 1) in CSS,
// so the page sits fully visible on load and the full-page capture can never
// catch a section hidden (opacity 0) or mid-transition — the glitch in the old
// scroll-then-shoot shots. No scrolling, so the sticky nav stays put too.
await page.emulateMedia({ reducedMotion: 'reduce' });
await page.goto(BASE + '/');
await page.waitForLoadState('networkidle');
await sleep(400); // fonts + layout settle
const revealCheck = await page.evaluate(() => {
  const reveals = Array.from(document.querySelectorAll('.lp-reveal'));
  return {
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    reveals: reveals.length,
    hidden: reveals.filter((el) => getComputedStyle(el).opacity !== '1').length,
  };
});
console.log('landing reveal check:', JSON.stringify(revealCheck));
await page.screenshot({ path: path.join(OUT, 'landing-dark.png'), fullPage: true });
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
await sleep(300);
await page.screenshot({ path: path.join(OUT, 'landing-light.png'), fullPage: true });
await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
await page.emulateMedia({ reducedMotion: 'no-preference' });

// dashboard
await page.goto(BASE + '/app');
await page.waitForLoadState('networkidle');
await page.screenshot({ path: path.join(OUT, 'dashboard-dark.png') });

// create + start an Easy assessment (stub)
const { id } = await api('/assessments', {
  method: 'POST',
  body: JSON.stringify({ difficulty: 'Easy', visibleCount: 2, hiddenCount: 6, durationMin: 20, aiAssistanceEnabled: true }),
});
for (let i = 0; i < 100; i++) {
  const v = await api('/assessments/' + id);
  if (v.status === 'READY') break;
  await sleep(300);
}
await api('/assessments/' + id + '/start', { method: 'POST' });
await page.goto(BASE + '/app/assessment/' + id);
await page.getByText('main.cpp').waitFor({ timeout: 15000 });
await sleep(800); // let Monaco paint
await page.screenshot({ path: path.join(OUT, 'workbench-dark.png') });

// assistant open with a turn
await page.getByRole('button', { name: 'AI assistant', exact: true }).click();
await page.getByLabel('Message the AI assistant').fill('How do I declare an unordered_map in C++17?');
await page.getByRole('button', { name: 'Send' }).click();
await page.getByText(/Which part of your program/).first().waitFor({ timeout: 15000 });
await sleep(400);
await page.screenshot({ path: path.join(OUT, 'workbench-assistant-dark.png') });

// solve + submit -> results
await page.evaluate((src) => window.__dapEditor.setValue(src), EASY_SOLUTION);
await page.getByRole('button', { name: 'Run visible tests' }).click();
await page.getByText(/visible tests passed/).first().waitFor({ timeout: 20000 });
await page.getByRole('button', { name: 'Submit', exact: true }).click();
const dialog = page.getByRole('alertdialog');
await dialog.waitFor({ timeout: 5000 });
await dialog.getByRole('button', { name: 'Submit' }).click();
await page.getByRole('heading', { name: /Results —/ }).waitFor({ timeout: 60000 });
await sleep(1500); // report + animations settle
await page.screenshot({ path: path.join(OUT, 'results-dark.png') });

await browser.close();
console.log('screenshots written to', OUT);