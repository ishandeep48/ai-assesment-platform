import { test, expect } from '@playwright/test';

/**
 * Assessment-type unification via the UI: the New-assessment form offers
 * Debugging | Coding (Coding is the default), a debugging assessment seeds the
 * editor with the buggy starter and shows its type, and the dashboard /
 * question-history tables carry a Type column.
 */
test('debugging type: selector seeds a buggy starter; dashboard + history show the Type column', async ({
  page,
}) => {
  await page.goto('/app/new');

  // Coding is the default selection.
  const typeGroup = page.getByRole('group', { name: 'Assessment type' });
  await expect(typeGroup.getByRole('button', { name: 'Coding' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Switch to Debugging, pick Easy, generate.
  await typeGroup.getByRole('button', { name: 'Debugging' }).click();
  await expect(typeGroup.getByRole('button', { name: 'Debugging' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();

  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({
    timeout: 90_000,
  });
  await page.getByRole('button', { name: 'Start assessment' }).click();

  // Workbench: the editor is seeded with the BUGGY starter (not empty) — the
  // Easy fixture's planted bug is `x >= 0` counting zeros as positive.
  await expect(page.getByText('main.cpp')).toBeVisible();
  const editorValue = await page.evaluate(() => {
    const w = window as unknown as { __dapEditor?: { getValue(): string } };
    return w.__dapEditor?.getValue() ?? '';
  });
  expect(editorValue).toContain('int main');
  expect(editorValue).toContain('x >= 0');

  // The problem pane carries the Debugging type badge.
  await expect(page.locator('.problem-meta').getByText('Debugging')).toBeVisible();

  // Dashboard: a Type column header + the Debugging badge for this assessment.
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Type' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Debugging' }).first()).toBeVisible();

  // Question History: same Type column, filterable.
  await page.goto('/app/history');
  await expect(page.getByRole('heading', { name: 'Question History' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Type' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Debugging' }).first()).toBeVisible();
});