/**
 * add-inbox-priorities task 6.7: Prioritized Inbox while the priority matcher runs (D9), on owned temporary profiles.
 *
 * Specs "A priority match arrives" (inbox-attention), "Needs your attention is grouped by priority" and "Each group
 * counts its done conversations" (inbox-priorities), and the Electron checks that tasks 6.3, 6.4 and 6.5 left: the
 * band and row geometry, the done list, its focus rules, and the pinned lower headers with a grouped list.
 *
 * Seed: the removed gog fixture's default six and filing corpus, in the fixture Gmail web app in place of its own mail
 * (e2e/helpers/gmailFixtureMail.ts), imported through the browser session after the Google sign-in
 * (add-browser-session-sources task 17.1). Unknown senders are set to By priority, so a
 * direct mail waits by the Always path (Direct messages is Always) and Carol Diaz's "Contract draft", a mail to two
 * people, is in For your information until a priority matches it.
 *
 * The matcher runs on the priority match fixture gate (BRIEF_PRIORITY_MATCH_FIXTURE, D13): main honors the file only
 * inside the profile it runs on, and each launch checks that the variable reached main. Under the
 * gate `decide` is the scripted list below and never calls llmapi.ai; no Ask question is sent. Each `contains` is text
 * that the body of one seeded message holds. The matcher asks newest first in batches of 10, and the 4 matched
 * messages are among the 10 newest candidates, so their answers land in the first batch.
 */
import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  filingGmailMessages,
  gmailImportComplete,
} from './helpers/gmailFixtureMail';
import { assertStoppedTestProfile } from './helpers/profileOwnership';
import { inboxRowBox, openInboxMore, settledInboxFixtures } from './helpers/inbox';
import { seedSlackPriorityConversations } from './helpers/slackPriorityFixture';

type App = Awaited<ReturnType<typeof launchBriefForTest>>;
type Profile = ReturnType<typeof createTestProfile>;

const CONTRACT = 'Close the partner contract';
const LUNCH = 'Plan the team lunch';
const HIKE = 'Learn to hike';
const ANSWERS = [
  // Carol Diaz, "Contract draft" (For your information without a match).
  { contains: 'Attached the redlines', answers: { [CONTRACT]: 0.9 } },
  // Bob Chen, "Lunch?", and Anna Lopez, "Budget review notes" (both wait by the Always path).
  { contains: 'Ramen on Friday', answers: { [LUNCH]: 0.8 } },
  { contains: 'Notes from the budget review', answers: { [LUNCH]: 0.7 } },
  // Bob Chen, "Weekend hike" (waits by the Always path).
  { contains: 'Still on for the hike', answers: { [HIKE]: 0.9 } },
];
const PRIORITIZED = '/inbox?mode=prioritized&source=gmail';
const VIEWPORT = { width: 1440, height: 900 };
/** Matching starts after a 2 s debounce, and Inbox hears at most once in 5 s (D9). */
const MATCH_MS = 30_000;
const PRODUCT_SCOPE = 'Decide which product owns backup itinerary';
const PDF_PRINTING = 'Decide which brands support PDF printing';

function environment(profile: Profile): Record<string, string> {
  const fixture = join(profile.profileDir, 'priority-match-fixture.json');
  writeFileSync(fixture, JSON.stringify(ANSWERS));
  return {
    BRIEF_PRIORITY_MATCH_FIXTURE: fixture,
    BRIEF_GMAIL_FIXTURE: '1',
    LLMAPI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
  };
}

async function launch(profile: Profile, env: Record<string, string>): Promise<{ app: App; page: Page }> {
  // Stock Electron on macOS and Linux; the Windows launcher on Windows.
  const app: App =
    process.platform === 'win32'
      ? await launchBriefForTest({ profileDir: profile.profileDir, fixtureEnv: env })
      : await electron.launch({
          args: ['.', `--user-data-dir=${profile.profileDir}`],
          env: Object.fromEntries(
            Object.entries({ ...process.env, ...env }).filter((entry): entry is [string, string] => entry[1] != null),
          ),
          timeout: 30_000,
        });
  try {
    // The fixture gate reached main: main's own environment holds this profile's file.
    expect(await app.evaluate(() => process.env.BRIEF_PRIORITY_MATCH_FIXTURE)).toBe(env.BRIEF_PRIORITY_MATCH_FIXTURE);
    if (process.platform === 'win32') expect(await app.evaluate(() => process.env.BRIEF_DEV_PROJECT_DIR)).toBeTruthy();
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize(VIEWPORT);
    // A fresh profile opens on its home page, Priorities; a later launch opens where the last one was.
    await go(page, '/');
    await expect(page.getByRole('heading', { level: 1, name: 'Priorities' })).toBeVisible();
    return { app, page };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

/** First launch only: sign in to Google over the seeded fixture Gmail and put Unknown senders on By priority. */
async function seed(app: App, page: Page, profile: Profile): Promise<void> {
  await connectGoogleFixture(app, page, profile.profileDir, undefined, {
    beforeSignIn: async () => {
      await clearFixtureMailbox(app);
      await addGmailMessages(app, [...defaultSixGmailMessages(), ...filingGmailMessages()]);
    },
  });
  await gmailImportComplete(page);
  await settledInboxFixtures(page, ['gmail']);
  await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'usual' }));
}

/** These UI scenarios exercise conversations with an effective Always rule. */
async function seedWaitingConversations(app: App, page: Page, profile: Profile): Promise<void> {
  await seed(app, page, profile);
  await page.evaluate(async () => {
    const held = await window.brief.listInboxConversations({ source: 'gmail', mode: 'standard', limit: 50 });
    for (const row of held.rows) {
      if (row.representative.title !== 'Contract draft')
        await window.brief.setConversationAttention({ conversation: row.conversation, level: 'always' });
    }
  });
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

/** One test on its own owned profile, removed at the end. */
function run(name: string, body: (profile: Profile, env: Record<string, string>) => Promise<void>): void {
  test(name, async () => {
    test.setTimeout(300_000);
    const profile = createTestProfile();
    try {
      await body(profile, environment(profile));
    } finally {
      profile.cleanup();
    }
  });
}

const attentionList = (page: Page): Locator => page.getByTestId('inbox-attention-list');
const pane = (page: Page): Locator => page.locator('.brief-inbox__prioritized');
/** A row's subject line, exactly `subject` ("Digest 1" is not "Digest 10"). */
const subjectIs = (page: Page, subject: string): Locator =>
  page.locator('.inbox-row__subject', {
    hasText: new RegExp(`^${subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
  });
/** The box of a waiting row in Needs your attention with this subject. */
const waiting = (page: Page, subject: string): Locator =>
  attentionList(page).locator(':scope > li > .brief-inbox__item:not([data-done-row])', {
    has: subjectIs(page, subject),
  });
/** The box of a done row in Needs your attention with this subject. */
const doneRow = (page: Page, subject: string): Locator =>
  attentionList(page).locator(':scope > li > .brief-inbox__item[data-done-row]', { has: subjectIs(page, subject) });
/** A priority group's band, by its exact label ("Today: …", the priority's text, or "Always"). */
const bandIn = (page: Page, scope: Page | Locator, label: string): Locator =>
  scope
    .getByTestId('inbox-priority-group')
    .filter({ has: page.getByRole('heading', { level: 3, name: label, exact: true }) });
const band = (page: Page, label: string): Locator => bandIn(page, attentionList(page), label);
/** The list item that holds a group's band (and, unless the group holds only done rows, its first row). */
const bandItem = (page: Page, label: string): Locator =>
  attentionList(page).locator(':scope > li', { has: bandIn(page, page, label) });
const doneButton = (page: Page, label: string): Locator => band(page, label).getByTestId('inbox-priority-done');
/** A point on the list pane's head, off every row. */
const pointerAway = async (page: Page): Promise<void> => {
  const head = await page.getByTestId('inbox-toolbar').boundingBox();
  await page.mouse.move((head?.x ?? 0) + 2, (head?.y ?? 0) + 2);
};

/** Needs your attention in DOM order: each band with the subjects of its waiting rows and of its done rows. */
const groups = (page: Page) =>
  attentionList(page).evaluate((ul) => {
    const out: { group: string; rows: string[]; done: string[] }[] = [];
    for (const li of ul.querySelectorAll(':scope > li')) {
      const head = li.querySelector(':scope > [data-testid="inbox-priority-group"] h3');
      if (head) out.push({ group: head.textContent?.trim() ?? '', rows: [], done: [] });
      const item = li.querySelector(':scope > .brief-inbox__item');
      if (!item) continue;
      if (!out.length) out.push({ group: '', rows: [], done: [] });
      const subject = item.querySelector('.inbox-row__subject')?.textContent?.trim() ?? '';
      (item.hasAttribute('data-done-row') ? out.at(-1)!.done : out.at(-1)!.rows).push(subject);
    }
    return out;
  });

run('a waiting row opens before its generated subline and reveals the source wording', async (profile, env) => {
  const priorityText = 'Schedule the Q3 launch sync';
  writeFileSync(
    env.BRIEF_PRIORITY_MATCH_FIXTURE!,
    JSON.stringify([...ANSWERS, { contains: 'Can we move the Q3 launch sync', answers: { [priorityText]: 0.95 } }]),
  );
  const summaryFixture = join(profile.profileDir, 'priority-row-summary-fixture.json');
  writeFileSync(
    summaryFixture,
    JSON.stringify({
      delayMs: 15_000,
      summaries: { 'Can we move the Q3 launch sync': 'Move the Q3 launch sync to Thursday.' },
    }),
  );
  env.BRIEF_PRIORITY_ROW_SUMMARY_FIXTURE = summaryFixture;
  let app: App | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));
    expect(await app.evaluate(() => process.env.BRIEF_PRIORITY_ROW_SUMMARY_FIXTURE)).toBe(summaryFixture);
    await seedWaitingConversations(app, page, profile);
    const added = await page.evaluate((text) => window.brief.addPriority({ quadrant: 1, text }), priorityText);
    expect(added.ok).toBe(true);
    await page.evaluate(async () =>
      window.brief.setInboxNavigation({
        ...(await window.brief.inboxNavigation()),
        sort: 'newest',
        explicitSort: true,
      }),
    );
    const calls = () =>
      existsSync(`${summaryFixture}.calls`)
        ? readFileSync(`${summaryFixture}.calls`, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
        : 0;
    await go(page, '/inbox?mode=standard&source=gmail');
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    expect(calls()).toBe(0);
    await expect
      .poll(
        () =>
          page.evaluate(async (text) => {
            const page = await window.brief.listInboxConversations({
              source: 'gmail',
              mode: 'prioritized',
              bucket: 'attention',
              priorityWindow: 'first',
              limit: 25,
            });
            return page.rows.some(
              (row) =>
                row.representative.title === 'Q3 launch sync' &&
                row.priorityGroup !== null &&
                'text' in row.priorityGroup &&
                row.priorityGroup.text === text,
            );
          }, priorityText),
        { timeout: MATCH_MS },
      )
      .toBe(true);
    expect(calls()).toBe(0);
    await go(page, PRIORITIZED);
    await expect(band(page, priorityText)).toBeVisible({ timeout: MATCH_MS });
    const item = waiting(page, 'Q3 launch sync');
    const button = item.getByTestId('inbox-row');
    await expect(button).toBeVisible({ timeout: 60_000 });
    await expect(item.getByTestId('inbox-row-summary')).toHaveCount(0);
    await button.click();
    await expect(page).toHaveURL(/record=/);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.blur();
    await button.hover();
    await expect(item.getByTestId('inbox-row-summary')).toContainText('Move the Q3 launch sync to Thursday.', {
      timeout: 35_000,
    });
    await expect(item.getByTestId('inbox-row-original')).toBeVisible();
    await expect(item.getByTestId('inbox-row-original')).toContainText('Can we move the Q3 launch sync');
    await page.setViewportSize({ width: 1000, height: 900 });
    await pointerAway(page);
    await button.blur();
    await expect(item.getByTestId('inbox-row-summary')).toBeVisible();
    const rowSize = () =>
      item.evaluate((node) => {
        const button = node.querySelector<HTMLElement>('[data-testid="inbox-row"]')!;
        const line = node.querySelector<HTMLElement>('.inbox-row__line2')!;
        const next = node.parentElement?.nextElementSibling?.getBoundingClientRect();
        return {
          buttonHeight: button.getBoundingClientRect().height,
          lineHeight: line.getBoundingClientRect().height,
          buttonBottom: button.getBoundingClientRect().bottom,
          nextTop: next?.top ?? null,
        };
      });
    const normal = await rowSize();
    await button.hover();
    await expect(item.getByTestId('inbox-row-original')).toBeVisible();
    const original = item.getByTestId('inbox-row-original');
    const sourceWords = await original.textContent();
    expect(sourceWords).toContain('Can we move the Q3 launch sync');
    // Exercise line breaks even when this fixture's source body has none.
    await original.evaluate((node) => {
      node.textContent = `“${'A long original line that must stay clipped in the narrow inbox pane. '.repeat(3)}\nAnother line from the same source.”`;
    });
    const onHover = await rowSize();
    expect(onHover.buttonHeight).toBe(normal.buttonHeight);
    expect(onHover.lineHeight).toBe(normal.lineHeight);
    if (onHover.nextTop !== null) expect(onHover.nextTop).toBeGreaterThanOrEqual(onHover.buttonBottom);
    expect(await original.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe('nowrap');
    await pointerAway(page);
    await expect(item.getByTestId('inbox-row-summary')).toBeVisible();
    expect((await rowSize()).buttonHeight).toBe(normal.buttonHeight);
    await button.focus();
    await pointerAway(page);
    await expect(item.getByTestId('inbox-row-original')).toBeVisible();
    expect((await rowSize()).buttonHeight).toBe(normal.buttonHeight);
    await button.blur();
    await expect(item.getByTestId('inbox-row-summary')).toBeVisible();
    // A long summary can wrap in a narrow pane. Its footprint must remain on inspection.
    await item.locator('.inbox-row__summary-text').evaluate((node) => {
      node.textContent = 'A compact thought with enough words to wrap inside the narrow inbox pane. '.repeat(5);
    });
    const wrappedNormal = await rowSize();
    expect(wrappedNormal.lineHeight).toBeGreaterThan(normal.lineHeight);
    await button.hover();
    await expect(original).toBeVisible();
    const wrappedHover = await rowSize();
    expect(wrappedHover.buttonHeight).toBe(wrappedNormal.buttonHeight);
    expect(wrappedHover.lineHeight).toBe(wrappedNormal.lineHeight);
    expect(await original.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThan(
      wrappedNormal.lineHeight,
    );
    expect(calls()).toBeGreaterThan(0);
  } finally {
    await app?.close();
  }
});

type Rect = { top: number; bottom: number; left: number; right: number; height: number; width: number };
/** The boxes of one row's parts, read in one frame. */
const geometry = (box: Locator) =>
  box.evaluate((node) => {
    const rect = (el: Element | null | undefined): Rect | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width };
    };
    const left = node.getBoundingClientRect().left;
    /** `name:left+width`, the left edge relative to the box. */
    const place = (el: Element, name: string) => {
      const r = el.getBoundingClientRect();
      return `${name}:${Math.round(r.left - left)}+${Math.round(r.width)}`;
    };
    const head = node.parentElement?.previousElementSibling?.querySelector(
      ':scope > [data-testid="inbox-priority-group"]',
    );
    const actions = node.querySelector(':scope > .inbox-row__actions');
    const line = node.querySelector('.inbox-row__line');
    return {
      li: rect(node.parentElement)!,
      band: rect(head),
      bandTitle: rect(head?.querySelector(':scope > h3')),
      box: rect(node)!,
      button: rect(node.querySelector(':scope > [data-testid="inbox-row"]'))!,
      avatar: rect(node.querySelector(':scope > .inbox-row__avatar')),
      actions: rect(actions),
      done: rect(node.querySelector(':scope > [data-testid="inbox-row-done"]')),
      doneSlot: rect(node.querySelector('.inbox-row__done-slot')),
      sender: rect(node.querySelector('[data-testid="inbox-row-sender"]')),
      senderSlot: rect(node.querySelector('.inbox-row__sender-slot')),
      date: rect(node.querySelector('.inbox-row__date')),
      line: rect(line),
      hover: node.matches(':hover'),
      classes: `${node.className} | ${node.querySelector(':scope > [data-testid="inbox-row"]')?.className ?? ''}`,
      // The star and More, with their display (none at rest), and the parts of line 1.
      controls: [...(actions?.querySelectorAll('[data-testid]') ?? [])].map((el) =>
        place(el, `${el.getAttribute('data-testid')}:${getComputedStyle(el).display}`),
      ),
      line1: [...(line?.children ?? [])].map((el) => place(el, el.className)),
    };
  });
type Geometry = Awaited<ReturnType<typeof geometry>>;
/**
 * A row's geometry with the pointer on the row's box, off its controls (its left end, on the avatar's column), once
 * the layout is still: two reads one frame apart give the same boxes (the list pane narrows while the reader opens).
 */
async function hovered(page: Page, box: Locator): Promise<Geometry> {
  // In the middle of the pane, clear of the pinned lower headers, which would take the pointer.
  await box.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const at = await geometry(box);
  await page.mouse.move(at.box.left + 4, at.box.top + at.box.height / 2);
  await expect.poll(async () => (await geometry(box)).hover).toBe(true);
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await geometry(box));
      const still = now === last;
      last = now;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      return still;
    })
    .toBe(true);
  return geometry(box);
}
/** The offsets that two rows of the same kind share, relative to their own box. */
const offsets = (g: Geometry) => ({
  height: Math.round(g.box.height),
  avatarTop: Math.round(g.avatar!.top - g.box.top),
  actionsTop: Math.round(g.actions!.top - g.box.top),
  actionsRight: Math.round(g.box.right - g.actions!.right),
  doneTop: Math.round(g.done!.top - g.box.top),
  doneLeft: Math.round(g.done!.left - g.box.left),
  doneSlotLeft: Math.round(g.doneSlot!.left - g.box.left),
  dateLeft: Math.round(g.date!.left - g.box.left),
  width: Math.round(g.box.width),
  classes: g.classes,
  line1: g.line1,
  controls: g.controls,
  lineRight: Math.round(g.box.right - g.line!.right),
});
const near = (a: number, b: number, tolerance = 1) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tolerance);

/**
 * The 6.3 checklist for the first row of a group (items 1 to 6), with the pointer on the row. Each item is a soft
 * check with its own message, so one run reports every item that does not hold.
 */
function bandedRow(name: string, g: Geometry): void {
  const bandBox = g.band!;
  const at = (item: string) => `${name}: ${item} (${JSON.stringify(g)})`;
  const close = (a: number, b: number, item: string) =>
    expect.soft(Math.abs(a - b), at(`${item}: ${a} vs ${b}`)).toBeLessThanOrEqual(1);
  // 1. The band is above the row, exactly 30 px, and the box starts at its bottom edge (task 6.3 follow-up 1 fixed the
  // 32.31 px band of 2026-12-01: a fixed 30 px border box).
  expect.soft(bandBox.bottom, at('band above the box')).toBeLessThanOrEqual(g.box.top + 0.5);
  expect(Math.abs(bandBox.height - 32), at(`band height ${bandBox.height}`)).toBeLessThanOrEqual(0.5);
  close(g.box.top, g.li.top, 'row starts at the top of its own list item');
  // 2. The box holds only the row.
  close(g.box.height, g.button.height, 'box height = row button height');
  expect.soft(g.box.height, at('box height')).toBeGreaterThanOrEqual(60);
  // 3. The avatar is inside the box and centered on the row button.
  expect.soft(g.avatar!.top, at('avatar top')).toBeGreaterThanOrEqual(g.box.top + 7.5);
  expect.soft(g.avatar!.bottom, at('avatar bottom')).toBeLessThanOrEqual(g.box.bottom - 7.5);
  close((g.avatar!.top + g.avatar!.bottom) / 2, (g.button.top + g.button.bottom) / 2, 'avatar centered');
  // 4. The star and More are inside the box, on line 1 (top: 6px, or 0 at the wide breakpoint), not on the band.
  expect.soft(g.actions!.top, at('actions top')).toBeGreaterThanOrEqual(g.box.top - 0.5);
  expect.soft(g.actions!.bottom, at('actions bottom')).toBeLessThanOrEqual(g.box.bottom + 0.5);
  const actionsTop = g.actions!.top - g.box.top;
  expect
    .soft(Math.abs(actionsTop - 6) <= 1 || Math.abs(actionsTop) <= 1, at(`actions offset ${actionsTop}`))
    .toBe(true);
  // 5. The Done button is inside the box, centered on its slot, at the slot's left edge.
  expect.soft(g.done!.top, at('Done top')).toBeGreaterThanOrEqual(g.box.top);
  expect.soft(g.done!.bottom, at('Done bottom')).toBeLessThanOrEqual(g.box.bottom);
  close((g.done!.top + g.done!.bottom) / 2, (g.doneSlot!.top + g.doneSlot!.bottom) / 2, 'Done centered on its slot');
  close(g.done!.left, g.doneSlot!.left, 'Done at the slot left edge');
  // 6. The sender trigger covers the name in line 1.
  close(g.sender!.top, g.senderSlot!.top, 'sender top');
  close(g.sender!.left, g.senderSlot!.left, 'sender left');
  close(g.sender!.width, g.senderSlot!.width, 'sender width');
  close(g.sender!.height, g.senderSlot!.height, 'sender height');
}

/** 6.3 checklist item 7: with the pointer on the band, no row control shows, and the band's right end is the band. */
async function bandHover(page: Page, box: Locator): Promise<void> {
  const at = await geometry(box);
  const b = at.band!;
  for (const x of [(b.left + b.right) / 2, b.right - 24]) {
    await page.mouse.move(x, (b.top + b.bottom) / 2);
    await expect(box.getByTestId('inbox-row-more')).toBeHidden();
    await expect(box.getByTestId('inbox-row-star')).toBeHidden();
  }
  // Across the band's right end: the band (or its heading), never a row control. The pane's overlay scrollbar takes
  // the pointer over its last pixels, so there elementFromPoint names the pane itself, which is not a row control.
  const hits = await box.evaluate(
    (node, edge) => {
      const head = node.parentElement?.previousElementSibling?.querySelector(
        ':scope > [data-testid="inbox-priority-group"]',
      );
      const scroller = node.closest('.brief-inbox__prioritized');
      return [2, 8, 16, 24, 32, 40].map((inset) => {
        const el = document.elementFromPoint(edge.right - inset, edge.y);
        const kind = !el
          ? 'nothing'
          : head && (el === head || head.contains(el))
            ? 'band'
            : el === scroller
              ? 'scrollbar'
              : `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`;
        return { inset, kind };
      });
    },
    { right: b.right, y: (b.top + b.bottom) / 2 },
  );
  expect
    .soft(
      hits.every(({ kind }) => kind === 'band' || kind === 'scrollbar'),
      `the band's right end shows ${JSON.stringify(hits)}`,
    )
    .toBe(true);
  expect.soft(hits.some(({ kind }) => kind === 'band')).toBe(true);
}

run('a match regroups the open Inbox in place, and Done counts in its group', async (profile, env) => {
  let app: App | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));
    await seedWaitingConversations(app, page, profile);
    await page.evaluate(async () =>
      window.brief.setInboxNavigation({
        ...(await window.brief.inboxNavigation()),
        sort: 'newest',
        explicitSort: true,
      }),
    );
    await go(page, PRIORITIZED);
    const list = attentionList(page);
    const contract = waiting(page, 'Contract draft');
    // The newest waiting conversation: the first row of the ungrouped list, then the first row of Always.
    const newest = waiting(page, 'Q3 launch sync');
    const digest = waiting(page, 'Digest 1');
    const hike = waiting(page, 'Weekend hike');
    const intro = waiting(page, 'Introduction');

    await test.step('before any priority: one ungrouped list, and the contract is not in it', async () => {
      await expect(newest).toBeVisible({ timeout: 60_000 });
      await expect(digest).toHaveCount(1);
      await expect(list.getByRole('heading', { level: 3 })).toHaveText('Always');
      await expect(contract).toHaveCount(0);
      await expect
        .poll(() => pane(page).evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 30_000 })
        .toBeGreaterThan(200);
    });

    // A selected row, a focused row and a scrolled pane, all before the first priority exists.
    await hike.getByTestId('inbox-row').click();
    await expect(page).toHaveURL(/record=/);
    await expect(hike.getByTestId('inbox-row')).toHaveAttribute('aria-pressed', 'true');
    const address = page.url();
    const ungrouped = { newest: offsets(await hovered(page, newest)), digest: offsets(await hovered(page, digest)) };
    await pointerAway(page);
    await pane(page).evaluate((el) => {
      el.scrollTop = 160;
    });
    await intro.getByTestId('inbox-row').focus();
    const before = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.brief-inbox__prioritized')!;
      const focused = document.activeElement as HTMLElement;
      const ul = document.querySelector('[data-testid="inbox-attention-list"]')!;
      const rows = () => ul.querySelectorAll(':scope > li > .brief-inbox__item').length;
      const watch = { notice: false, sameList: true, minRows: rows(), focused, list: ul };
      new MutationObserver(() => {
        if (document.body.textContent?.includes('Rules or records changed')) watch.notice = true;
        const now = document.querySelector('[data-testid="inbox-attention-list"]');
        if (now !== ul) watch.sameList = false;
        watch.minRows = Math.min(watch.minRows, now ? rows() : 0);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
      Object.assign(window, { refreshWatch: watch });
      return {
        rows: watch.minRows,
        scrollTop: scroller.scrollTop,
        focusedTop: focused.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      };
    });
    expect(before.scrollTop).toBe(160);

    await test.step('add a priority that the fixture matches: the contract shows under its subheader in place', async () => {
      const added = await page.evaluate((text) => window.brief.addPriority({ quadrant: 1, text }), CONTRACT);
      expect(added.ok).toBe(true);
      await expect(band(page, CONTRACT)).toBeVisible({ timeout: MATCH_MS });
      await expect
        .poll(() => groups(page).then((all) => all.map(({ group, rows }) => [group, rows[0]])))
        .toEqual([
          [CONTRACT, 'Contract draft'],
          ['Always', 'Q3 launch sync'],
        ]);
      await expect(bandItem(page, CONTRACT).locator('xpath=following-sibling::li[1]')).toContainText('Contract draft');
      await expect(page.getByText('Rules or records changed')).toHaveCount(0);
    });

    await test.step('refresh in place: no reload, no notice, same focus node, same selection, no scroll jump', async () => {
      const after = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('.brief-inbox__prioritized')!;
        const watch = (window as unknown as { refreshWatch?: Record<string, unknown> & { focused: HTMLElement } })
          .refreshWatch;
        const focused = document.activeElement as HTMLElement;
        return {
          // The page's window survived: the watch object set before the change is still there.
          noReload: watch !== undefined,
          notice: watch?.notice,
          sameList: watch?.sameList,
          minRows: watch?.minRows as number,
          sameFocusNode: watch?.focused === focused && focused.isConnected,
          scrollTop: scroller.scrollTop,
          focusedTop: focused.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
        };
      });
      expect(after.noReload).toBe(true);
      expect(after.notice).toBe(false);
      expect(after.sameList).toBe(true);
      // No flicker: the list never had fewer rows than before the change.
      expect(after.minRows).toBeGreaterThanOrEqual(before.rows);
      expect(after.sameFocusNode).toBe(true);
      await expect(intro.getByTestId('inbox-row')).toBeFocused();
      await expect(hike.getByTestId('inbox-row')).toHaveAttribute('aria-pressed', 'true');
      expect(page.url()).toBe(address);
      // The focused row stays where the user saw it (the pane's scroll anchoring absorbs the rows added above).
      expect(after.scrollTop).toBeGreaterThan(0);
      near(after.focusedTop, before.focusedTop);
    });

    await test.step('geometry in the grouped list (task 6.3 checklist)', async () => {
      await pane(page).evaluate((el) => {
        el.scrollTop = 0;
      });
      for (const first of [contract, newest]) {
        bandedRow((await first.locator('.inbox-row__subject').textContent()) ?? '', await hovered(page, first));
        await bandHover(page, first);
      }
      // 8. A row with no band keeps the geometry it had in the ungrouped list; a banded row keeps its own box.
      const grouped = { newest: offsets(await hovered(page, newest)), digest: offsets(await hovered(page, digest)) };
      expect((await geometry(digest)).band).toBeNull();
      expect(grouped).toEqual(ungrouped);
      // The shared helpers reach a banded row's controls through its box, given the list item.
      const banded = bandItem(page, CONTRACT).locator('xpath=following-sibling::li[1]');
      expect(await inboxRowBox(banded).count()).toBe(1);
      const menu = await openInboxMore(page, banded);
      await expect(menu.getByRole('menuitem', { name: 'View Contact', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await pointerAway(page);
    });

    await test.step('Done on the contract: its group keeps its subheader and says "1 done"', async () => {
      await contract.getByTestId('inbox-row-done').click();
      await expect(contract).toHaveCount(0);
      await expect(doneButton(page, CONTRACT)).toHaveText('Show done items (1)');
      await expect(doneButton(page, CONTRACT)).toHaveAttribute('aria-expanded', 'false');
      // A group with only done conversations: its band has a list item of its own, with no row box.
      const own = bandItem(page, CONTRACT);
      await expect(own.locator(':scope > .brief-inbox__item')).toHaveCount(0);
      // 6.4 assertions 1 and 2: the button sits at the band's right end, and the band stays 30 px.
      const [b, button] = await Promise.all([
        band(page, CONTRACT).boundingBox(),
        doneButton(page, CONTRACT).boundingBox(),
      ]);
      expect(Math.abs(b!.height - 32), `band height with its done button: ${b!.height}`).toBeLessThanOrEqual(0.5);
      near(button!.height, 24);
      expect(button!.y).toBeGreaterThanOrEqual(b!.y);
      expect(button!.y + button!.height).toBeLessThanOrEqual(b!.y + b!.height);
      near(button!.x + button!.width, b!.x + b!.width - 12);
      expect((await groups(page)).map(({ group }) => group)).toEqual([CONTRACT, 'Always']);
    });
  } finally {
    await app?.close();
  }
});

run('groups in order, done lists, and Reset from the new-day band', async (profile, env) => {
  let app: App | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile, env));
    await seedWaitingConversations(app, page, profile);
    // All priorities in one burst, so one request per message carries all of them.
    const added = await page.evaluate(
      async ([contract, lunch, hike]) => {
        const a = await window.brief.addPriority({ quadrant: 1, text: contract });
        const b = await window.brief.addPriority({ quadrant: 3, text: lunch });
        const c = await window.brief.addPriority({ quadrant: 4, text: hike });
        const today = b.ok ? await window.brief.setPriorityToday({ id: b.priority.id, marked: true }) : b;
        return [a.ok, b.ok, c.ok, today.ok];
      },
      [CONTRACT, LUNCH, HIKE] as const,
    );
    expect(added).toEqual([true, true, true, true]);
    await page.evaluate(async () =>
      window.brief.setInboxNavigation({
        ...(await window.brief.inboxNavigation()),
        sort: 'newest',
        explicitSort: true,
      }),
    );
    await go(page, PRIORITIZED);
    const list = attentionList(page);
    const today = `Today: ${LUNCH}`;

    await test.step('group order and labels: Today first, then Urgent and important, then Always last', async () => {
      await expect(band(page, today)).toBeVisible({ timeout: MATCH_MS });
      await expect(band(page, CONTRACT)).toBeVisible({ timeout: MATCH_MS });
      const all = await groups(page);
      expect(all.map(({ group }) => group)).toEqual([today, CONTRACT, 'Always']);
      expect(all[0]!.rows).toEqual(['Lunch?', 'Budget review notes']);
      expect(all[1]!.rows).toEqual(['Contract draft']);
      // A match with a priority in Neither and no Today mark makes no group: the hike waits in Always.
      expect(all[2]!.rows).toContain('Weekend hike');
      await expect(band(page, HIKE)).toHaveCount(0);
      await expect(list.getByTestId('inbox-priority-done')).toHaveCount(0);
    });

    // 6.4 assertion 3: count, in main, each done-list read (a renderer request on its IPC channel).
    const traced = await app.evaluate(({ ipcMain }) => {
      const channel = 'brief:listPriorityDoneConversations';
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get(channel);
      if (!original) return false;
      const calls = { n: 0 };
      Object.assign(globalThis, { doneListReads: calls });
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (...args) => {
        calls.n += 1;
        return original(...args);
      });
      return true;
    });
    expect(traced, 'main serves brief:listPriorityDoneConversations through ipcMain').toBe(true);
    const doneListReads = () =>
      app!.evaluate(() => (globalThis as unknown as { doneListReads: { n: number } }).doneListReads.n);

    await test.step('Done on both Today rows: the group shows only its subheader with "2 done"', async () => {
      for (const subject of ['Lunch?', 'Budget review notes']) {
        await waiting(page, subject).getByTestId('inbox-row-done').click();
        await expect(waiting(page, subject)).toHaveCount(0);
      }
      await expect(doneButton(page, today)).toHaveText('Show done items (2)');
      await expect(doneButton(page, today)).toHaveAttribute('aria-expanded', 'false');
      expect((await groups(page)).map(({ group, rows }) => [group, rows.length > 0])).toEqual([
        [today, false],
        [CONTRACT, true],
        ['Always', true],
      ]);
      // Lazy read: no done row and no done-list request before the button is activated.
      await expect(list.locator('[data-done-row]')).toHaveCount(0);
      if (traced) expect(await doneListReads()).toBe(0);
    });

    await test.step('"2 done" shows both done rows, marked done, each with its take-back control', async () => {
      await band(page, today).hover();
      await doneButton(page, today).click();
      await expect(doneButton(page, today)).toHaveAttribute('aria-expanded', 'true');
      await expect(list.locator('[data-done-row]')).toHaveCount(2);
      if (traced) expect(await doneListReads()).toBeGreaterThan(0);
      expect((await groups(page))[0]).toEqual({ group: today, rows: [], done: ['Lunch?', 'Budget review notes'] });
      const controls = (await doneButton(page, today).getAttribute('aria-controls'))?.split(' ') ?? [];
      expect(controls).toHaveLength(2);
      for (const id of controls) await expect(list.locator(`:scope > li[id="${id}"] [data-done-row]`)).toHaveCount(1);
      await pointerAway(page);
      for (const subject of ['Lunch?', 'Budget review notes']) {
        const row = doneRow(page, subject);
        await expect(row.getByTestId('inbox-row')).toHaveClass(/inbox-row--done/);
        await expect(row.getByTestId('inbox-row')).toHaveAccessibleName(/^(Unread: )?Done: /);
        await expect(row.getByTestId('inbox-row-done')).toHaveCount(0);
        await expect(row.getByTestId('inbox-row-undo-done')).toBeVisible();
        await expect(row.getByTestId('inbox-row-undo-done')).toHaveAccessibleName(/^Undo Done: /);
      }
    });

    await test.step('take back the first: it waits again, "1 done", focus on the next done row', async () => {
      await doneRow(page, 'Lunch?').getByTestId('inbox-row-undo-done').click();
      await expect(waiting(page, 'Lunch?')).toHaveCount(1);
      await expect(doneButton(page, today)).toHaveText('Hide done items (1)');
      await expect(list.locator('[data-done-row]')).toHaveCount(1);
      await expect(doneRow(page, 'Budget review notes').getByTestId('inbox-row')).toBeFocused();
      expect((await groups(page))[0]).toEqual({ group: today, rows: ['Lunch?'], done: ['Budget review notes'] });
    });

    await test.step('open the done row, go Back: the done list is still open', async () => {
      await doneRow(page, 'Budget review notes').getByTestId('inbox-row').click();
      await expect(page).toHaveURL(/bucket=done/);
      await expect(page).toHaveURL(/mode=prioritized/);
      await expect(doneRow(page, 'Budget review notes').getByTestId('inbox-row')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      // No waiting row is drawn as selected (a starred row's star is also a pressed toggle, so only record buttons).
      await expect(
        list.locator('.brief-inbox__item:not([data-done-row]) > [data-testid="inbox-row"][aria-pressed="true"]'),
      ).toHaveCount(0);
      await page.getByTestId('navigation-history').getByRole('button', { name: /^Back/ }).click();
      await expect(page).not.toHaveURL(/record=/);
      await expect(doneButton(page, today)).toHaveAttribute('aria-expanded', 'true');
      await expect(doneRow(page, 'Budget review notes')).toHaveCount(1);
      // 6.4 assertion 12: the restored focus is never the "N done" button.
      await expect(doneButton(page, today)).not.toBeFocused();
    });

    await test.step('take back the last: the button leaves, and focus goes to the list', async () => {
      await doneRow(page, 'Budget review notes').getByTestId('inbox-row-undo-done').click();
      await expect(waiting(page, 'Budget review notes')).toHaveCount(1);
      await expect(doneButton(page, today)).toHaveCount(0);
      await expect(list.locator('[data-done-row]')).toHaveCount(0);
      await expect(list).toBeFocused();
    });

    await test.step('the last waiting row and an open done list scroll fully into view', async () => {
      const digest = waiting(page, 'Digest 1');
      await digest.getByTestId('inbox-row-done').click();
      await expect(doneButton(page, 'Always')).toHaveText('Show done items (1)');
      await band(page, 'Always').hover();
      await doneButton(page, 'Always').click();
      await expect(doneRow(page, 'Digest 1')).toHaveCount(1);
      await expect(page.getByTestId('inbox-muted-bucket').getByRole('heading', { level: 2 })).toBeInViewport();
      await expect(page.getByTestId('inbox-caught-up-bucket').getByRole('heading', { level: 2 })).toBeInViewport();
      await doneRow(page, 'Digest 1').scrollIntoViewIfNeeded();
      await expect(doneRow(page, 'Digest 1')).toBeInViewport();
      const lastWaiting = list.locator(':scope > li > .brief-inbox__item:not([data-done-row])').last();
      await lastWaiting.scrollIntoViewIfNeeded();
      await expect(lastWaiting).toBeInViewport();
    });

    await test.step('Reset from the new-day band: no group shows a done button, and a new Done counts 1', async () => {
      await expect(doneButton(page, 'Always')).toHaveText('Hide done items (1)');
      await app?.close();
      app = undefined;
      // The Today mark becomes yesterday's, so the Priorities page asks Keep or Reset on its first visit today.
      const db = new Database(join(assertStoppedTestProfile(profile.profileDir), 'brief.db'));
      try {
        const moved = db
          .prepare(
            'UPDATE inbox_priorities SET today_marked_at = today_marked_at - 2 * 86400000 WHERE today_marked_at IS NOT NULL',
          )
          .run();
        expect(moved.changes).toBe(1);
      } finally {
        db.close();
      }
      ({ app, page } = await launch(profile, env));
      await page.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
      await page.evaluate(async () =>
        window.brief.setInboxNavigation({
          ...(await window.brief.inboxNavigation()),
          sort: 'newest',
          explicitSort: true,
        }),
      );
      await go(page, PRIORITIZED);
      await expect(band(page, CONTRACT)).toBeVisible({ timeout: MATCH_MS });
      await expect(attentionList(page).getByTestId('inbox-priority-done')).toHaveCount(0);
      // The conversation done before the reset stays out of Needs your attention.
      await expect(waiting(page, 'Digest 1')).toHaveCount(0);
      await waiting(page, 'Contract draft').getByTestId('inbox-row-done').click();
      await expect(doneButton(page, CONTRACT)).toHaveText('Show done items (1)');
      await expect(attentionList(page).getByTestId('inbox-priority-done')).toHaveCount(1);
    });
  } finally {
    await app?.close();
  }
});

run('a long Today group reveals done conversations at its heading', async (profile, env) => {
  const label = 'Review incoming mail';
  writeFileSync(
    join(profile.profileDir, 'priority-match-fixture.json'),
    JSON.stringify([{ contains: 'Unread digest number', answers: { [label]: 1 } }]),
  );
  const { app, page } = await launch(profile, env);
  try {
    await seed(app, page, profile);
    await page.evaluate(async (text) => {
      const added = await window.brief.addPriority({ quadrant: 1, text });
      if (!added.ok) throw new Error('Could not add the fixture priority');
      await window.brief.setPriorityToday({ id: added.priority.id, marked: true });
    }, label);
    await page.evaluate(async () =>
      window.brief.setInboxNavigation({
        ...(await window.brief.inboxNavigation()),
        sort: 'newest',
        explicitSort: true,
      }),
    );
    await go(page, PRIORITIZED);
    const today = `Today: ${label}`;
    await expect(band(page, today)).toBeVisible({ timeout: MATCH_MS });
    for (const subject of ['Digest 1', 'Digest 2', 'Digest 3']) {
      await waiting(page, subject).getByTestId('inbox-row-done').click();
      await expect(waiting(page, subject)).toHaveCount(0);
    }
    const toggle = doneButton(page, today);
    const heading = page.getByTestId('inbox-attention-bucket').locator('.brief-inbox__bucket-toggle');
    const inset = await heading.evaluate((button) => {
      const left = button.getBoundingClientRect().left + parseFloat(getComputedStyle(button).paddingLeft);
      return button.querySelector('.brief-inbox__bucket-chevron')!.getBoundingClientRect().left - left;
    });
    expect(Math.abs(inset), 'chevron offset from the heading padding').toBeLessThanOrEqual(1);
    await expect(toggle).toHaveAccessibleName('Show done items (3)');
    const subheading = band(page, today);
    const count = subheading.locator('.brief-inbox__group-count');
    const colors = () =>
      subheading.evaluate((el) => [
        getComputedStyle(el).backgroundColor,
        getComputedStyle(el.querySelector('h3')!).color,
      ]);
    await pointerAway(page);
    await expect(toggle).toHaveCSS('opacity', '0');
    await expect(count).toBeVisible();
    const resting = await colors();
    await subheading.hover();
    await expect(toggle).toHaveCSS('opacity', '1');
    await expect(count).toBeHidden();
    expect(await colors()).toEqual(resting);
    await pointerAway(page);
    await toggle.focus();
    await expect(toggle).toHaveCSS('opacity', '1');
    await toggle.click();
    const done = attentionList(page).locator('[data-done-row]');
    await expect(done).toHaveCount(3);
    await expect(waiting(page, 'Digest 4')).toBeVisible();
    const first = await done.first().boundingBox();
    const header = await band(page, today).boundingBox();
    expect(
      Math.abs(first!.y - header!.y - header!.height),
      'distance from heading to first done item',
    ).toBeLessThanOrEqual(1);
    await expect(toggle).toHaveAccessibleName('Hide done items (3)');
    const section = (await page
      .getByTestId('inbox-attention-bucket')
      .locator('.brief-inbox__bucket-head')
      .boundingBox())!;
    const last = (await done.last().boundingBox())!;
    await test.info().attach('Expanded priority group', {
      body: await page.screenshot({
        clip: { x: section.x, y: section.y, width: section.width, height: last.y + last.height - section.y },
      }),
      contentType: 'image/png',
    });
    await subheading.hover();
    await toggle.click();
    await expect(done).toHaveCount(0);
    await expect(toggle).toHaveAccessibleName('Show done items (3)');
  } finally {
    await app.close();
  }
});

run('return from Priorities shows committed rows while the matcher checks the rest', async (profile, env) => {
  writeFileSync(
    env.BRIEF_PRIORITY_MATCH_FIXTURE!,
    JSON.stringify([{ contains: '', answers: { [CONTRACT]: 1 }, delayMs: 400 }]),
  );
  const { app, page } = await launch(profile, env);
  try {
    await seed(app, page, profile);
    // Capture the typed status events before the first active priority starts the ranked fixture path.
    await page.evaluate(() => {
      const observed: string[] = [];
      window.brief.onPriorityMatchingStatus((status) => observed.push(status.state));
      Object.assign(window, { rankedMatchingStates: observed });
    });
    const field = page.getByRole('textbox', { name: 'New priority in Urgent and important', exact: true });
    await field.fill('Previous priority');
    await field.press('Enter');
    const existing = page.getByRole('textbox', { name: 'Priority in Urgent and important', exact: true });
    await existing.fill(CONTRACT);
    await existing.press('Enter');
    await expect(page.getByText(/^Matching [0-9,]+ of /)).toBeVisible({ timeout: MATCH_MS });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { rankedMatchingStates: string[] }).rankedMatchingStates))
      .toContain('ranking');
    await page.getByRole('link', { name: /^Inbox/ }).click();
    await expect(page.getByTestId('inbox-date-range')).toHaveAccessibleName('Date range: Last 14 days');
    await expect(page.getByText(/^Matching [0-9,]+ of /)).toBeVisible();
    await expect(band(page, CONTRACT)).toBeVisible({ timeout: MATCH_MS });
    await expect(page.getByText(/^Matching [0-9,]+ of /)).toBeVisible();
    // Prioritized groups default to newest first (v1.109.0.0, inbox-filters "Newest").
    await expect(page.getByRole('button', { name: 'Sort: Newest', exact: true })).toBeVisible();
    const row = attentionList(page).locator('.inbox-row__subject').first();
    await expect(row).toBeVisible({ timeout: MATCH_MS });
    const subject = (await row.innerText()).trim();
    await page.evaluate(async () => {
      const observed = (window as unknown as { rankedMatchingStates: string[] }).rankedMatchingStates;
      observed.length = 0;
      // A new Matching model on the same vendor (simplify-ai-provider-settings D1) starts ranking again.
      await window.brief.setLlmSettings({
        matchingModels: { openrouter: { id: 'openai/gpt-oss-120b', kind: 'chat' } },
      });
    });
    await expect(subjectIs(page, subject).first()).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { rankedMatchingStates: string[] }).rankedMatchingStates))
      .toContain('ranking');
    await expect(subjectIs(page, subject).first()).toBeVisible();
  } finally {
    await app.close();
  }
});

run('earlier Slack DM clues ground only the two intended priority targets', async (profile, env) => {
  const targets = await seedSlackPriorityConversations(profile.profileDir);
  writeFileSync(
    env.BRIEF_PRIORITY_MATCH_FIXTURE!,
    JSON.stringify([
      { contains: 'Got it.', answers: {} },
      { contains: 'The meeting room changed to 4B.', answers: {} },
      { contains: 'backup itinerary feature', answers: { [PRODUCT_SCOPE]: 1 } },
      { contains: 'Which brands support PDF printing?', answers: { [PDF_PRINTING]: 1 } },
    ]),
  );
  const ids = [targets.ownership, targets.printing, targets.acknowledgment, targets.topicChange];
  const answers = (): Array<{ id: string; priority: string; probability: number }> => {
    // This connection only reads the live owned profile. Fixture writes above happened while the app was stopped.
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    try {
      return db
        .prepare(
          `SELECT a.record_id id,p.text priority,a.probability FROM inbox_priority_answers a
          JOIN inbox_priorities p ON p.id=a.priority_id
          WHERE a.record_id IN (${ids.map(() => '?').join(',')}) ORDER BY a.record_id,p.text`,
        )
        .all(...ids) as Array<{ id: string; priority: string; probability: number }>;
    } finally {
      db.close();
    }
  };
  const probabilities = () =>
    Object.fromEntries(answers().map((row) => [JSON.stringify([row.id, row.priority]), row.probability]));
  const expected = Object.fromEntries(
    ids.flatMap((id) => [
      [JSON.stringify([id, PRODUCT_SCOPE]), 0],
      [JSON.stringify([id, PDF_PRINTING]), 0],
    ]),
  );
  const { app, page } = await launch(profile, env);
  try {
    const added = await page.evaluate(
      async (texts) => {
        const first = await window.brief.addPriority({ quadrant: 1, text: texts[0] });
        const second = await window.brief.addPriority({ quadrant: 1, text: texts[1] });
        return [first, second];
      },
      [PRODUCT_SCOPE, PDF_PRINTING] as const,
    );
    expect(added.every((result) => result.ok)).toBe(true);
    await expect.poll(probabilities, { timeout: MATCH_MS }).toEqual(expected);
    await go(page, '/inbox?mode=prioritized&source=slack');
    await expect(band(page, PRODUCT_SCOPE)).toHaveCount(0);
    await expect(band(page, PDF_PRINTING)).toHaveCount(0);

    // The typed settings bridge records both opt-ins and wakes the matcher without a provider key.
    const saved = await page.evaluate(() => window.brief.setPriorityContextSettings({ historyEnabled: true }));
    expect(saved.historyEnabled).toBe(true);
    expect(saved.includeSentReplies).toBe(false);
    expected[JSON.stringify([targets.ownership, PRODUCT_SCOPE])] = 1;
    await expect.poll(probabilities, { timeout: MATCH_MS }).toEqual(expected);
    const sent = await page.evaluate(() => window.brief.setPriorityContextSettings({ includeSentReplies: true }));
    expect(sent.includeSentReplies).toBe(true);
    expected[JSON.stringify([targets.printing, PDF_PRINTING])] = 1;
    await expect.poll(probabilities, { timeout: MATCH_MS }).toEqual(expected);
    await expect(band(page, PRODUCT_SCOPE)).toBeVisible({ timeout: MATCH_MS });
    await expect(band(page, PDF_PRINTING)).toBeVisible({ timeout: MATCH_MS });
    await expect
      .poll(
        async () => {
          const all = await groups(page);
          return [
            all.find((group) => group.group === PRODUCT_SCOPE)?.rows.length,
            all.find((group) => group.group === PDF_PRINTING)?.rows.length,
          ];
        },
        { timeout: MATCH_MS },
      )
      .toEqual([1, 1]);
  } finally {
    await app.close();
  }
  assertStoppedTestProfile(profile.profileDir);
  expect(probabilities()).toEqual(expected);
});
