import { expect, type Page } from '@playwright/test';

type Box = { name: string; left: number; right: number; top: number; bottom: number };

/**
 * The top bar's lead (add-collapsible-left-navigation D6): the navigation toggle at compact widths, then Back, then
 * Forward, then the search field when the page shows it. Each control is in that order, they do not overlap, and none
 * goes out of the top bar or makes it scroll.
 */
export async function expectTopBarLead(page: Page, options: { compact: boolean; search: boolean }): Promise<void> {
  const facts = await page.locator('header.top-bar').evaluate((bar) => {
    const box = (name: string, element: Element | null | undefined): Box | null => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
    };
    const history = bar.querySelector('[data-testid="navigation-history"]');
    const buttons = history ? [...history.querySelectorAll('button')] : [];
    const r = bar.getBoundingClientRect();
    return {
      bar: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      barScrolls: bar.scrollWidth > bar.clientWidth,
      pageScrolls: document.documentElement.scrollWidth > innerWidth,
      toggle: box('toggle', bar.querySelector('[data-testid="shell-nav-toggle"]')),
      back: box('back', buttons[0]),
      forward: box('forward', buttons[1]),
      search: box('search', bar.querySelector('.search-bar__control')),
    };
  });
  const detail = JSON.stringify(facts);
  expect(facts.back, detail).not.toBeNull();
  expect(facts.forward, detail).not.toBeNull();
  expect(facts.toggle !== null, detail).toBe(options.compact);
  expect(facts.search !== null, detail).toBe(options.search);
  expect(facts.barScrolls, detail).toBe(false);
  expect(facts.pageScrolls, detail).toBe(false);
  const parts = [facts.toggle, facts.back, facts.forward, facts.search].filter((part): part is Box => part !== null);
  for (const part of parts) {
    expect(part.left, `${part.name} starts inside the top bar: ${detail}`).toBeGreaterThanOrEqual(facts.bar.left - 0.5);
    expect(part.right, `${part.name} ends inside the top bar: ${detail}`).toBeLessThanOrEqual(facts.bar.right + 0.5);
    expect(part.top, `${part.name} is inside the top bar: ${detail}`).toBeGreaterThanOrEqual(facts.bar.top - 0.5);
    expect(part.bottom, `${part.name} is inside the top bar: ${detail}`).toBeLessThanOrEqual(facts.bar.bottom + 0.5);
  }
  for (let index = 1; index < parts.length; index++)
    expect(
      parts[index - 1]!.right,
      `${parts[index - 1]!.name} ends before ${parts[index]!.name}: ${detail}`,
    ).toBeLessThanOrEqual(parts[index]!.left + 0.5);
}
