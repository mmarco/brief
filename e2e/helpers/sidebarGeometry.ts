import { expect, type Locator } from '@playwright/test';
/** Border and every content box fit inside the sidebar, including the top edge. */
export async function expectContextGeometry(sidebar: Locator): Promise<void> {
  const context = sidebar.locator('.sidebar__context');
  await expect(context).toBeVisible();
  const bounds = await context.evaluate((el) => {
    const r = el.getBoundingClientRect(),
      s = el.closest('.sidebar')!.getBoundingClientRect();
    return {
      top: r.top - s.top,
      left: r.left - s.left,
      right: s.right - r.right,
      height: r.height,
      children: [...el.children].map((c) => {
        const b = c.getBoundingClientRect();
        return { top: b.top - r.top, bottom: r.bottom - b.bottom, left: b.left - r.left, right: r.right - b.right };
      }),
      // The footer row is the sidebar's flex item; the trigger inside it takes the width the gear leaves (#287).
      shrink: getComputedStyle(el.closest('.chat-rail-footer') ?? el).flexShrink,
    };
  });
  expect(bounds.top).toBeGreaterThan(0);
  expect(bounds.left).toBeGreaterThanOrEqual(15);
  // Settings' gear is between the row and the sidebar's end.
  expect(bounds.right).toBeGreaterThanOrEqual(15);
  expect(bounds.height).toBeGreaterThanOrEqual(36);
  expect(bounds.shrink).toBe('0');
  for (const child of bounds.children) {
    expect(child.top).toBeGreaterThanOrEqual(1);
    expect(child.bottom).toBeGreaterThanOrEqual(1);
    expect(child.left).toBeGreaterThanOrEqual(1);
    expect(child.right).toBeGreaterThanOrEqual(1);
  }
  await expect(context.locator('.sidebar__context-name')).toHaveText('All accounts');
}
/** The first saved-session heading uses the same 24px separation as later date groups. */
export async function expectBriefHeadingGeometry(sidebar: Locator): Promise<void> {
  const rail = sidebar.locator('.chat-rail-body');
  await rail.evaluate((el) => {
    el.scrollTop = 0;
  });
  const first = sidebar.locator('.brief-history-links .chat-rail-heading--first');
  await expect(first).toBeVisible();
  const history = sidebar.locator('.brief-history-links'),
    button = sidebar.getByRole('link', { name: 'New brief', exact: true });
  expect(await history.evaluate((el) => getComputedStyle(el).marginTop)).toBe('0px');
  expect(await button.evaluate((el) => getComputedStyle(el).marginBottom)).toBe('0px');
  expect(await first.evaluate((el) => getComputedStyle(el).marginTop)).toBe('24px');
  await expect
    .poll(async () => {
      const b = await button.boundingBox(),
        h = await first.boundingBox();
      return b && h ? Math.abs(h.y - b.y - b.height - 24) : Infinity;
    })
    .toBeLessThanOrEqual(1);
}
