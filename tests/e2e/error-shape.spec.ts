import { test, expect } from '@playwright/test';

/**
 * A config rejection must come back with `details` as an ARRAY (the client
 * renders it as a list); a string here used to crash the error banner and
 * blank the whole page (black screen on Generate Question).
 */
test('400 config errors carry details as an array', async ({ page }) => {
  const res = await page.request.post('/api/assessments', {
    data: { type: 'coding', aiReasoningLevel: 'not-a-reasoning-level' },
  });
  expect(res.status()).toBe(400);
  const body = (await res.json()) as { error?: string; details?: unknown };
  expect(Array.isArray(body.details)).toBe(true);
  expect((body.details as unknown[]).length).toBeGreaterThan(0);
});