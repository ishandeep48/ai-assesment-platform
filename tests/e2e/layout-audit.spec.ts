import { test, expect } from '@playwright/test';

/**
 * Programmatic rendered verification (complements the screenshots in
 * screenshots.spec.ts): WCAG-style contrast on key text, keyboard focus rings,
 * and one-h1-per-page heading structure — checked in both themes.
 */

const evaluateAudit = () => {
  const parseRgb = (s: string): number[] => (s.match(/[\d.]+/g) ?? []).map(Number);
  const lum = (rgb: number[]) => {
    const f = (c: number) => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  };
  const bgOf = (el: Element): string => {
    // Walk up collecting backgrounds, then alpha-composite them (bottom-up).
    const stack: number[][] = [];
    let cur: Element | null = el;
    while (cur) {
      const bg = getComputedStyle(cur).backgroundColor;
      const m = (bg || '').match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
      if (m) {
        const a = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (a > 0) stack.push([+m[1], +m[2], +m[3], a]);
        if (a === 1) break;
      }
      cur = cur.parentElement;
    }
    let base = [255, 255, 255];
    for (let i = stack.length - 1; i >= 0; i--) {
      const [r, g, b, a] = stack[i];
      base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
    }
    return `rgb(${base.map((c) => Math.round(c)).join(', ')})`;
  };
  const contrastOf = (el: Element): number => {
    const l1 = lum(parseRgb(getComputedStyle(el).color));
    const l2 = lum(parseRgb(bgOf(el)));
    const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
    return (hi + 0.05) / (lo + 0.05);
  };

  const contrast: { sel: string; ratio: number }[] = [];
  for (const sel of ['.page-title', '.page-sub', '.field label', '.hint', '.btn-primary', '.btn-secondary', '.input', '.nav-pill', '.lp-lede', '.lp-section-body', '.lp-step h3']) {
    const el = document.querySelector(sel);
    if (el) contrast.push({ sel, ratio: contrastOf(el) });
  }
  return {
    contrast,
    h1Count: document.querySelectorAll('h1').length,
  };
};

test('contrast and heading structure in both themes', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    await page.addInitScript((t) => localStorage.setItem('dap-theme', t), theme);

    for (const route of ['/', '/app', '/app/new', '/app/history', '/app/analytics', '/app/settings']) {
      await page.goto(route);
      await page.waitForLoadState('networkidle');
      const audit = await page.evaluate(evaluateAudit);
      for (const c of audit.contrast) {
        expect(c.ratio, `${theme} ${route} ${c.sel} contrast ratio`).toBeGreaterThanOrEqual(4.5);
      }
      expect(audit.h1Count, `${theme} ${route} h1 count`).toBe(1);
    }
  }
});

test('keyboard focus produces a visible ring', async ({ page }) => {
  await page.goto('/app');
  await page.waitForLoadState('networkidle');
  // Tab through the navbar chrome; whatever gains focus must show a visible ring.
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  const info = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.textContent ?? '').trim().slice(0, 30),
      boxShadow: cs.boxShadow,
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
    };
  });
  expect(info).not.toBeNull();
  const visible =
    (info!.boxShadow && info!.boxShadow !== 'none') ||
    (info!.outlineStyle !== 'none' && parseFloat(info!.outlineWidth) > 0);
  expect(visible, `focus ring on ${info!.tag} "${info!.text}"`).toBe(true);
});

test('skip link becomes visible on keyboard focus', async ({ page }) => {
  await page.goto('/app');
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Tab'); // first focusable: skip link
  const box = await page.locator('.skip-link').boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
});

test('workbench panes render without overlap, clipping, or sideways scroll', async ({ page }) => {
  await page.goto('/app/new');
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await page.getByRole('button', { name: 'Generate question' }).click();
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Start assessment' }).click();
  await expect(page.getByText('main.cpp')).toBeVisible();

  const geo = await page.evaluate(() => {
    const rects = [...document.querySelectorAll('.pane')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    const overlaps: number[][] = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ow > 2 && oh > 2) overlaps.push([i, j, Math.round(ow), Math.round(oh)]);
      }
    }
    const editor = document.querySelector('.editor-host');
    const scrolls = [...document.querySelectorAll('.pane-scroll')].map((el) => ({
      sw: el.scrollWidth,
      cw: el.clientWidth,
    }));
    return {
      paneCount: rects.length,
      overlaps,
      editorHeight: editor ? Math.round(editor.getBoundingClientRect().height) : 0,
      sidewaysScroll: scrolls.some((s) => s.sw > s.cw + 1),
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });

  expect(geo.paneCount).toBe(3);
  expect(geo.overlaps, `pane overlaps: ${JSON.stringify(geo.overlaps)}`).toEqual([]);
  expect(geo.editorHeight, 'editor must have real height').toBeGreaterThan(200);
  expect(geo.sidewaysScroll, 'panes must not scroll sideways').toBe(false);
  expect(geo.docOverflow, 'no document-level horizontal overflow').toBeLessThanOrEqual(1);
});