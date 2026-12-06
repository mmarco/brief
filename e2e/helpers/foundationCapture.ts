import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Test-only baseline/current evidence. No flag or capture path reaches product code. */
export async function captureFoundationControls(
  page: Page,
  scope: Locator,
  focus: Locator,
  info: TestInfo,
  pilot: 'consolidate-ask-pilot' | 'consolidate-recipient-composer-pilot' | 'complete-component-consolidation',
  name: string,
): Promise<void> {
  const phase = process.env.BRIEF_PILOT_CAPTURE;
  if (phase && phase !== 'baseline' && phase !== 'current') throw Error('invalid-foundation-capture-phase');
  const output = phase ? resolve('.superpowers', 'sdd', pilot, `capture-${phase}`) : info.outputDir;
  mkdirSync(output, { recursive: true });
  const rows = [];
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 800 });
      for (const coarse of [false, true]) {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: coarse });
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(coarse);
        for (const state of ['rest', 'focus', 'hover'] as const) {
          await page.mouse.move(0, 0);
          await focus.evaluate((node: HTMLButtonElement) => node.blur());
          await focus.scrollIntoViewIfNeeded();
          if (state === 'focus') {
            await focus.focus();
            await expect(focus).toBeFocused();
          } else if (state === 'hover') await focus.hover();
          await expect(focus).toBeInViewport();
          // Read settled state values, not an intermediate frame of the owned button's color transition.
          await scope.evaluate(async (node) => {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            await Promise.all(
              node
                .getAnimations({ subtree: true })
                .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
                .map((animation) => animation.finished.catch(() => {})),
            );
          });
          const controls = await scope.locator('button').evaluateAll((buttons) =>
            buttons.map((button) => {
              const box = button.getBoundingClientRect();
              const style = getComputedStyle(button);
              return {
                label: button.getAttribute('aria-label') ?? button.textContent?.trim(),
                width: box.width,
                height: box.height,
                minWidth: style.minWidth,
                minHeight: style.minHeight,
                padding: style.padding,
                font: style.font,
                color: style.color,
                background: style.backgroundColor,
                border: style.border,
                radius: style.borderRadius,
                outline: style.outline,
                disabled: button.disabled,
                ariaDisabled: button.getAttribute('aria-disabled'),
                pressed: button.getAttribute('aria-pressed'),
              };
            }),
          );
          rows.push({ width, coarse, state, controls });
          await scope.screenshot({ path: join(output, `${name}-${width}-${coarse ? 'coarse' : 'fine'}-${state}.png`) });
        }
      }
    }
    writeFileSync(join(output, `${name}-geometry.json`), JSON.stringify(rows, null, 2));
    await page.screenshot({ path: join(output, `${name}-workspace.png`) });
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
}
