/**
 * add-inbox-priorities task 5.7: the Priorities page end to end, on an owned temporary profile.
 *
 * Specs "The user moves and ranks priorities", "The user marks priorities for today", "The home destination is the
 * Priorities page" and "The Priorities page follows the Manuscript design system" (scenarios "Reference width" and
 * "Compact width and keyboard"). Priorities are written through the page itself; moves use a real pointer drag from the
 * `Move <text>` handle or the keyboard (Space, arrow keys, Space).
 *
 * The matcher runs on the priority match fixture gate (BRIEF_PRIORITY_MATCH_FIXTURE, an empty answer list, D13). Main
 * honors the file only inside the profile it runs on, so the file is in the owned profile directory. Each launch reads
 * main's own environment and checks that the variable reached main with this file and that the dev launcher started
 * it (BRIEF_DEV_PROJECT_DIR).
 *
 * Provider keys: the spec sets LLMAPI_API_KEY and ANTHROPIC_API_KEY to empty, which takes effect for a stock Electron
 * launch. On macOS the launch helpers start the shared Brief-Dev.app through `open`, which forwards only the dev
 * launcher's allowlist; no provider key is on it, so main loads the keys of the main checkout's `.env`. No request can
 * still reach a provider: under the gate the matcher's `decide` is the scripted list and never calls llmapi.ai, without
 * the gate matching counts only a key saved in Settings and this profile has none, and the Priorities page starts no
 * other model request (no Ask question is sent).
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';

type App = Awaited<ReturnType<typeof launchBriefForTest>>;
type Profile = ReturnType<typeof createTestProfile>;

const Q1 = 'Urgent and important';
const Q2 = 'Important and not urgent';
const Q3 = 'Urgent and not important';
const Q4 = 'Neither';
const QUADRANTS = [Q1, Q2, Q3, Q4] as const;
type Quadrant = (typeof QUADRANTS)[number];

/** A compact width below the `max-width: 900px` breakpoint of `styles/priorities.css`, not on its edge. */
const COMPACT = { width: 720, height: 900 };
const REFERENCE = { width: 1440, height: 900 };

function environment(profile: Profile): Record<string, string> {
  const fixture = join(profile.profileDir, 'priority-match-fixture.json');
  writeFileSync(fixture, '[]');
  return {
    BRIEF_PRIORITY_MATCH_FIXTURE: fixture,
    LLMAPI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  };
}

async function launch(
  profile: Profile,
  env: Record<string, string>,
  viewport = REFERENCE,
): Promise<{ app: App; page: Page }> {
  const app = await launchBriefForTest({ profileDir: profile.profileDir, fixtureEnv: env });
  try {
    // The fixture gate reached main, from the dev launcher: main's own environment holds this profile's file.
    expect(await app.evaluate(() => process.env.BRIEF_PRIORITY_MATCH_FIXTURE)).toBe(env.BRIEF_PRIORITY_MATCH_FIXTURE);
    expect(await app.evaluate(() => process.env.BRIEF_DEV_PROJECT_DIR)).toBeTruthy();
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize(viewport);
    // No hash is set here: Brief opens on its home page, Priorities.
    await expect(page.getByRole('heading', { level: 1, name: 'Priorities' })).toBeVisible();
    return { app, page };
  } catch (error) {
    // The caller never gets this app, so close it here: the profile is removed after the test.
    await app.close().catch(() => {});
    throw error;
  }
}

const quadrant = (page: Page, title: Quadrant): Locator => page.getByRole('region', { name: title, exact: true });
/** The text fields of the quadrant's lines, in display order (the new line's field is "New priority in …"). */
const lineFields = (page: Page, title: Quadrant): Locator =>
  quadrant(page, title).getByRole('textbox', { name: `Priority in ${title}`, exact: true });
const textsIn = (page: Page, title: Quadrant): Promise<string[]> =>
  lineFields(page, title).evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value));
async function layout(page: Page): Promise<Record<Quadrant, string[]>> {
  const [a, b, c, d] = await Promise.all(QUADRANTS.map((title) => textsIn(page, title)));
  return { [Q1]: a!, [Q2]: b!, [Q3]: c!, [Q4]: d! };
}
const handle = (page: Page, text: string): Locator => page.getByRole('button', { name: `Move ${text}`, exact: true });
const todayMark = (page: Page, text: string): Locator =>
  page.getByRole('checkbox', { name: `Today: ${text}`, exact: true });
const lineOf = (page: Page, text: string): Locator => page.getByRole('listitem').filter({ has: handle(page, text) });
/** dnd-kit's live region (it has no name): the sentence that names the moved line's place. */
const moveAnnouncement = (page: Page): Locator =>
  page.getByRole('status').filter({ hasText: /, position \d+ of \d+ in / });

async function write(page: Page, title: Quadrant, text: string): Promise<void> {
  const field = quadrant(page, title).getByRole('textbox', { name: `New priority in ${title}`, exact: true });
  await field.fill(text);
  await field.press('Enter');
  await expect(field).toHaveValue('');
  await expect.poll(() => textsIn(page, title)).toContain(text);
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await locator.boundingBox();
  if (!found) throw Error('The element has no box');
  return found;
}

/**
 * A real pointer drag: press on the handle, pass dnd-kit's 4px activation distance, move in steps to the target point,
 * wait until the live region names the target place (`said`), and release.
 */
async function dragTo(page: Page, from: Locator, target: { x: number; y: number }, said: string): Promise<void> {
  const start = await box(from);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 6, y + 6, { steps: 3 });
  await page.mouse.move(target.x, target.y, { steps: 25 });
  await page.mouse.move(target.x + 1, target.y, { steps: 2 });
  await expect(moveAnnouncement(page)).toHaveText(said);
  await page.mouse.up();
}
const upperPart = async (locator: Locator): Promise<{ x: number; y: number }> => {
  const target = await box(locator);
  return { x: target.x + target.width / 2, y: target.y + Math.min(10, target.height / 4) };
};

/**
 * A keyboard move: focus the line's handle, pick the line up with Space, press `key` once, and drop with Space. Each
 * step waits for its announcement. dnd-kit's keyboard sensor announces the pick-up at once but listens for the arrow
 * keys only from its next task (a `setTimeout(…, 0)` in `KeyboardSensor.attach`), so the test yields one task in the
 * page before the arrow key. After the drop the focus is on the line's handle, also when the line remounts in another
 * quadrant.
 */
async function keyMove(
  page: Page,
  text: string,
  key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  from: string,
  to: string,
): Promise<void> {
  await handle(page, text).focus();
  await page.keyboard.press('Space');
  await expect(moveAnnouncement(page)).toHaveText(`Picked up ${text}, ${from}`);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.keyboard.press(key);
  await expect(moveAnnouncement(page)).toHaveText(`${text}, ${to}`);
  await page.keyboard.press('Space');
  await expect(moveAnnouncement(page)).toHaveText(`Dropped ${text}, ${to}`);
  await expect(handle(page, text)).toBeFocused();
}

/** One test on its own owned profile, removed at the end. */
function run(name: string, body: (profile: Profile, env: Record<string, string>) => Promise<void>): void {
  test(name, async () => {
    test.setTimeout(180_000);
    const profile = createTestProfile();
    try {
      await body(profile, environment(profile));
    } finally {
      profile.cleanup();
    }
  });
}

run('written, dragged and marked priorities are the same after a restart', async (profile, env) => {
  let app: App | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));

    await test.step('home: a fresh launch opens on Priorities, selected in the navigation, with 4 quadrants', async () => {
      expect(['', '#/']).toContain(await page.evaluate(() => location.hash));
      await expect(
        page.getByRole('navigation', { name: 'Shared navigation' }).getByRole('link', { name: 'Priorities' }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('priorities-page').getByRole('region')).toHaveCount(4);
      await expect(page.getByTestId('priorities-page').getByRole('heading', { level: 2 })).toHaveText([...QUADRANTS]);
    });

    await test.step('write 3 priorities', async () => {
      await write(page, Q2, 'Alpha');
      await write(page, Q2, 'Bravo');
      await write(page, Q4, 'Charlie');
      expect(await layout(page)).toEqual({ [Q1]: [], [Q2]: ['Alpha', 'Bravo'], [Q3]: [], [Q4]: ['Charlie'] });
    });

    await test.step('drag Charlie from Neither to the second place of Important and not urgent', async () => {
      await dragTo(
        page,
        handle(page, 'Charlie'),
        await upperPart(lineOf(page, 'Bravo')),
        `Charlie, position 2 of 3 in ${Q2}`,
      );
      await expect
        .poll(() => layout(page))
        .toEqual({ [Q1]: [], [Q2]: ['Alpha', 'Charlie', 'Bravo'], [Q3]: [], [Q4]: [] });
      await expect(moveAnnouncement(page)).toHaveText(`Dropped Charlie, position 2 of 3 in ${Q2}`);
    });

    await test.step("set a Today mark: Clear today's focus shows only while a mark exists", async () => {
      const clear = page.getByRole('button', { name: "Clear today's focus" });
      await expect(clear).toHaveCount(0);
      // dnd-kit keeps a document capture click listener for 50 ms after a pointer drop. Until it is removed, a
      // checkbox can toggle natively while the captured click never reaches React's onChange or the save request.
      await page.waitForTimeout(75);
      await todayMark(page, 'Charlie').click();
      await expect(clear).toBeVisible();
      await expect(todayMark(page, 'Charlie')).toBeChecked();
      await expect(todayMark(page, 'Alpha')).not.toBeChecked();
      await expect(todayMark(page, 'Bravo')).not.toBeChecked();
    });

    await test.step('restart on the same profile: the same texts, order and mark', async () => {
      await app?.close();
      app = undefined;
      ({ app, page } = await launch(profile, env));
      await expect
        .poll(() => layout(page))
        .toEqual({ [Q1]: [], [Q2]: ['Alpha', 'Charlie', 'Bravo'], [Q3]: [], [Q4]: [] });
      await expect(todayMark(page, 'Charlie')).toBeChecked();
      await expect(todayMark(page, 'Alpha')).not.toBeChecked();
      await expect(todayMark(page, 'Bravo')).not.toBeChecked();
      await expect(page.getByRole('button', { name: "Clear today's focus" })).toBeVisible();
    });
  } finally {
    await app?.close();
  }
});

run(
  'keyboard moves go up, down, left and right across quadrants, also into empty ones, and say the new place',
  async (profile, env) => {
    let app: App | undefined;
    try {
      let page: Page;
      ({ app, page } = await launch(profile, env));
      await write(page, Q1, 'Alpha');
      await write(page, Q1, 'Bravo');
      await write(page, Q2, 'Charlie');

      await test.step('Down: Bravo goes into the empty quadrant Urgent and not important', async () => {
        await keyMove(page, 'Bravo', 'ArrowDown', `position 2 of 2 in ${Q1}`, `position 1 of 1 in ${Q3}`);
        await expect
          .poll(() => layout(page))
          .toEqual({ [Q1]: ['Alpha'], [Q2]: ['Charlie'], [Q3]: ['Bravo'], [Q4]: [] });
      });

      await test.step('Right: Alpha goes into Important and not urgent, at the place of Charlie', async () => {
        await keyMove(page, 'Alpha', 'ArrowRight', `position 1 of 1 in ${Q1}`, `position 1 of 2 in ${Q2}`);
        await expect
          .poll(() => layout(page))
          .toEqual({ [Q1]: [], [Q2]: ['Alpha', 'Charlie'], [Q3]: ['Bravo'], [Q4]: [] });
      });

      await test.step('Down: Charlie goes into the empty quadrant Neither', async () => {
        await keyMove(page, 'Charlie', 'ArrowDown', `position 2 of 2 in ${Q2}`, `position 1 of 1 in ${Q4}`);
        await expect
          .poll(() => layout(page))
          .toEqual({ [Q1]: [], [Q2]: ['Alpha'], [Q3]: ['Bravo'], [Q4]: ['Charlie'] });
      });

      await test.step('Left: Alpha goes back into the empty quadrant Urgent and important', async () => {
        await keyMove(page, 'Alpha', 'ArrowLeft', `position 1 of 1 in ${Q2}`, `position 1 of 1 in ${Q1}`);
        await expect
          .poll(() => layout(page))
          .toEqual({ [Q1]: ['Alpha'], [Q2]: [], [Q3]: ['Bravo'], [Q4]: ['Charlie'] });
      });

      // One Up from the first line of a lower quadrant must leave it. Observed 2026-12-01 (task 5.7 report, app defect
      // 1): the first press only reaches the quadrant's own open part and the live region says "Picked up" again; a
      // second press gives this place.
      await test.step('Up: Bravo goes into Urgent and important, above Alpha', async () => {
        await keyMove(page, 'Bravo', 'ArrowUp', `position 1 of 1 in ${Q3}`, `position 1 of 2 in ${Q1}`);
        await expect
          .poll(() => layout(page))
          .toEqual({ [Q1]: ['Bravo', 'Alpha'], [Q2]: [], [Q3]: [], [Q4]: ['Charlie'] });
      });

      // Up from the top row has no quadrant above: the line must not go sideways into the other top-row quadrant
      // (task 5.3 follow-up 2). The press changes nothing, and Space drops the line where it was.
      await test.step('Up from the first line of Urgent and important moves nothing', async () => {
        await handle(page, 'Bravo').focus();
        await page.keyboard.press('Space');
        await expect(moveAnnouncement(page)).toHaveText(`Picked up Bravo, position 1 of 2 in ${Q1}`);
        await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
        await page.keyboard.press('ArrowUp');
        await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
        await expect(moveAnnouncement(page)).toHaveText(`Picked up Bravo, position 1 of 2 in ${Q1}`);
        await page.keyboard.press('Space');
        await expect(moveAnnouncement(page)).toHaveText(`Dropped Bravo, position 1 of 2 in ${Q1}`);
        expect(await layout(page)).toEqual({ [Q1]: ['Bravo', 'Alpha'], [Q2]: [], [Q3]: [], [Q4]: ['Charlie'] });
      });
    } finally {
      await app?.close();
    }
  },
);

run('the quadrants are 2 rows of 2 at 1440 by 900 and stack at a compact width', async (profile, env) => {
  let app: App | undefined;
  const long = 'Prepare the board pack, the quarterly review notes and the hiring plan for the finance team before '
    .repeat(3)
    .slice(0, 199)
    .concat('.');
  expect(long).toHaveLength(200);
  const noHorizontalScroll = (page: Page) =>
    page.evaluate(() => ({
      page: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      main: (() => {
        const main = document.querySelector<HTMLElement>('[data-testid="priorities-page"]')!;
        return main.scrollWidth <= main.clientWidth;
      })(),
    }));
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));
    await write(page, Q1, 'Delta');

    await test.step('1440 by 900: 2 rows of 2', async () => {
      const [a, b, c, d] = await Promise.all(QUADRANTS.map((title) => box(quadrant(page, title))));
      expect(Math.round(a!.y)).toBe(Math.round(b!.y));
      expect(Math.round(c!.y)).toBe(Math.round(d!.y));
      expect(c!.y).toBeGreaterThanOrEqual(a!.y + a!.height - 1);
      expect(Math.round(a!.x)).toBe(Math.round(c!.x));
      expect(Math.round(b!.x)).toBe(Math.round(d!.x));
      expect(b!.x).toBeGreaterThanOrEqual(a!.x + a!.width - 1);
      expect(await noHorizontalScroll(page)).toEqual({ page: true, main: true });
    });

    await test.step('a 200-character priority wraps and does not widen its quadrant', async () => {
      const before = await box(quadrant(page, Q2));
      await write(page, Q2, long);
      const field = lineFields(page, Q2).first();
      const after = await box(quadrant(page, Q2));
      expect(Math.round(after.width)).toBe(Math.round(before.width));
      const lineBox = await box(field);
      expect(lineBox.height).toBeGreaterThan(44);
      expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(after.x + after.width);
      expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await noHorizontalScroll(page)).toEqual({ page: true, main: true });
    });

    await test.step('compact width: the quadrants stack in their order with no horizontal scroll', async () => {
      await page.setViewportSize(COMPACT);
      await expect
        .poll(async () => {
          const boxes = await Promise.all(QUADRANTS.map((title) => box(quadrant(page, title))));
          return boxes.every((q, i) => i === 0 || Math.round(q.x) === Math.round(boxes[0]!.x));
        })
        .toBe(true);
      const boxes = await Promise.all(QUADRANTS.map((title) => box(quadrant(page, title))));
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height - 1);
        expect(Math.round(boxes[i]!.width)).toBe(Math.round(boxes[0]!.width));
      }
      for (const q of boxes) expect(q.x + q.width).toBeLessThanOrEqual(COMPACT.width);
      expect(await noHorizontalScroll(page)).toEqual({ page: true, main: true });
    });

    await test.step("compact width: Tab reaches Clear today's focus, each control of a line and the add field", async () => {
      await todayMark(page, 'Delta').click();
      await expect(todayMark(page, 'Delta')).toBeChecked();
      await page.getByRole('heading', { level: 1, name: 'Priorities' }).focus();
      const stops: string[] = [];
      for (let i = 0; i < 12 && !stops.includes(`New priority in ${Q1}`); i++) {
        await page.keyboard.press('Tab');
        stops.push(
          await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            const label = el?.getAttribute('aria-label') ?? el?.textContent?.trim() ?? '';
            return el instanceof HTMLTextAreaElement && el.value ? `${label}: ${el.value}` : label;
          }),
        );
      }
      const clear = stops.indexOf("Clear today's focus");
      const first = stops.indexOf('Move Delta');
      expect(clear, stops.join(' | ')).toBeGreaterThanOrEqual(0);
      expect(first, stops.join(' | ')).toBeGreaterThan(clear);
      expect(stops.slice(first, first + 5)).toEqual([
        'Move Delta',
        `Priority in ${Q1}: Delta`,
        'Remove Delta',
        'Today: Delta',
        `New priority in ${Q1}`,
      ]);
    });
  } finally {
    await app?.close();
  }
});

run('a drag under reduced motion still ends in the right order', async (profile, env) => {
  let app: App | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    await write(page, Q1, 'One');
    await write(page, Q1, 'Two');
    await write(page, Q1, 'Three');

    await test.step('drag the third priority of Urgent and important above the first', async () => {
      await dragTo(
        page,
        handle(page, 'Three'),
        await upperPart(lineOf(page, 'One')),
        `Three, position 1 of 3 in ${Q1}`,
      );
      await expect.poll(() => textsIn(page, Q1)).toEqual(['Three', 'One', 'Two']);
      await expect(moveAnnouncement(page)).toHaveText(`Dropped Three, position 1 of 3 in ${Q1}`);
    });
  } finally {
    await app?.close();
  }
});
