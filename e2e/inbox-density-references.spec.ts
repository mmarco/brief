/**
 * The reference capture of compact-inbox-density-and-controls (task 8.1, design D11). It is not a gate: it runs only in
 * the opt-in `references` project, with
 *
 *   BRIEF_REFERENCE_CAPTURE=1 npx playwright test e2e/inbox-density-references.spec.ts --project=references
 *
 * On an owned temporary profile with the reference corpus of the removed gog fixture in the fixture Gmail web app, in
 * place of its own mail (e2e/helpers/gmailFixtureMail.ts; Gmail and Slack go through the browser session,
 * add-browser-session-sources tasks 17.1 and 17.5),
 * it drives the real UI at a 1440 × 1100 content viewport in the light theme to the five Subframe reference states and
 * the open People popup, and writes one PNG for each to docs/validation/inbox-density/. Scoring against the handoff's
 * 20 checks is manual (docs/validation/inbox-density.md). The geometry of each state goes to the test's output folder
 * as JSON, to measure the differences.
 *
 * Test-only seeds, in this spec's own profile: the Gmail account's label "Work", five Contacts (Anna Lindqvist on
 * Always; Maya Patel and Riley Chen Favorites; Tomás Ortega and Jonas Berg) and Unknown on Never. Fixture data only.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  gmailImportComplete,
  referenceGmailMessages,
} from './helpers/gmailFixtureMail';
import {
  chooseSlackConversations,
  connectSlackFixture,
  SLACK_ACME,
  slackAccountId,
} from './helpers/slackBrowserFixture';
import {
  closeInboxViews,
  openInboxSources,
  openInboxViews,
  openPeopleFilter,
  openSenderCard,
  refreshInbox,
  settledInboxFixtures,
} from './helpers/inbox';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import type { SourceSyncSnapshot } from '../src/shared/web/sourceSyncStatus';

const OUT = resolve('docs/validation/inbox-density');
const VIEWPORT = { width: 1440, height: 1100 };

test.skip(
  process.env.BRIEF_REFERENCE_CAPTURE !== '1',
  'Opt-in capture: BRIEF_REFERENCE_CAPTURE=1 with --project=references',
);

/** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
async function launch(profileDir: string, fixtureEnv: Record<string, string>) {
  if (process.platform === 'win32') return launchBriefForTest({ profileDir, fixtureEnv });
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...fixtureEnv }).filter((entry): entry is [string, string] => entry[1] != null),
  );
  return electron.launch({ args: ['.', `--user-data-dir=${profileDir}`], env, timeout: 30_000 });
}

/** Signs in to Google over the reference corpus alone (the fixture's own mail removed first). */
async function connectReferenceGmail(app: Pick<ElectronApplication, 'evaluate'>, page: Page, profile: string) {
  await connectGoogleFixture(app, page, profile, undefined, {
    beforeSignIn: async () => {
      await clearFixtureMailbox(app);
      await addGmailMessages(app, referenceGmailMessages());
    },
  });
  await gmailImportComplete(page);
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

/** The boxes (CSS px, rounded) of the parts the handoff's checks measure, in the current state. */
function geometry(page: Page) {
  return page.evaluate(() => {
    const box = (node: Element | null | undefined) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const one = (selector: string) => box(document.querySelector(selector));
    const all = (selector: string) => [...document.querySelectorAll(selector)].map(box);
    return {
      sidebar: one('[data-testid="shell-sidebar"]'),
      bar: one('.shell__main > :first-child'),
      listPane: one('.brief-inbox__list-pane'),
      readerPane: one('.brief-inbox__reader-pane'),
      toolbar: one('[data-testid="inbox-toolbar"]'),
      toolbarControls: {
        view: one('[data-testid="inbox-view"]'),
        mode: one('.brief-inbox__view'),
        sources: one('[data-testid="inbox-sources"]'),
        filters: one('[data-testid="inbox-filters-toggle"]'),
        sort: one('[data-testid="inbox-sort"]'),
      },
      filtersRow: one('[data-testid="inbox-filters-row"]'),
      filterControls: all('[data-testid="inbox-filters-row"] button'),
      listHead: one('[data-testid="inbox-list-head"]'),
      titleLine: one('[data-testid="inbox-list-head"]'),
      compose: one('.brief-inbox__new-message'),
      wordmark: one('.sidebar__brand'),
      historyGroup: one('[data-testid="navigation-history"]'),
      search: one('.top-bar .search-bar'),
      sourcesPanel: one('.inbox-sources__panel'),
      moreMenu: one('.inbox-row-menu'),
      moreButtons: all('[data-testid="inbox-row-more"]'),
      dates: all('.inbox-row__date'),
      sourceRows: all('.inbox-sources__provider'),
      sourcesFooter: one('.inbox-sources__footer'),
      bands: all('.brief-inbox__bucket-head'),
      rows: all('.brief-inbox__item:has(> [data-testid="inbox-row"])'),
      avatars: all(
        '.brief-inbox__item:has(> [data-testid="inbox-row"]) .avatar, .brief-inbox__item:has(> [data-testid="inbox-row"]) [class*="avatar"]',
      ),
      senders: all('[data-testid="inbox-row-sender"]'),
      rowLines: all('[data-testid="inbox-row"] > .inbox-row__line'),
      rowLineParts: all('[data-testid="inbox-row"] > .inbox-row__line1 > *'),
      pager: all('.inbox-pager'),
      readerFrame: one('[data-testid="conversation-reader-frame"]'),
      readerTitle: one(
        '[data-testid="conversation-reader-frame"] h1, [data-testid="conversation-reader-frame"] .reader-pane-title',
      ),
      history: one('[data-testid="reader-mail-history"]'),
      envelope: one('[data-testid="reader-mail-envelope"]'),
      body: one('[data-testid="content-body"]'),
      bodyText: one('[data-testid="content-body"] p'),
      replyOpener: one('[data-testid="reader-reply-opener"]'),
      viewMenu: one('.inbox-menu--views'),
      menus: all('[role="menu"]'),
      menuItems: all('[role="menu"] [role^="menuitem"]'),
      peoplePopup: one('[role="dialog"][aria-label="People"]'),
      senderCard: one('[data-testid="inbox-sender-card"]'),
      senderCardHead: one('[data-testid="inbox-sender-card-head"]'),
      senderCardBody: one('[data-testid="inbox-sender-card-body"]'),
      senderCardHelp: one('[data-testid="inbox-sender-card-help"]'),
      address: location.hash,
      rowStyles: [...document.querySelectorAll('[data-testid="inbox-row"]')].map((n) => {
        const s = getComputedStyle(n);
        return {
          selected: n.classList.contains('record-row--selected'),
          background: s.backgroundColor,
          left: `${s.borderLeftWidth} ${s.borderLeftColor}`,
          bottom: `${s.borderBottomWidth} ${s.borderBottomColor}`,
        };
      }),
      text: {
        opener: document.querySelector('[data-testid="reader-reply-opener"]')?.textContent ?? null,
        scope: document.querySelector('[data-testid="inbox-list-head"]')?.textContent ?? null,
        bands: [...document.querySelectorAll('.brief-inbox__bucket-head')].map((n) => n.textContent),
        rows: [...document.querySelectorAll('[data-testid="inbox-row"]')].map((n) => n.textContent),
      },
    };
  });
}

/** What the unscored states check: no sideways page scroll, the list pane's width and the toolbar's lines. */
function layoutFacts(page: Page) {
  return page.evaluate(() => {
    const pane = document.querySelector('.brief-inbox__list-pane')?.getBoundingClientRect();
    const toolbar = document.querySelector('[data-testid="inbox-toolbar"]')?.getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme ?? null,
      pageScrollWidth: document.scrollingElement?.scrollWidth ?? 0,
      listPaneWidth: pane && pane.width > 0 ? Math.round(pane.width) : null,
      toolbarHeight: toolbar ? Math.round(toolbar.height) : null,
      alerts: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent),
    };
  });
}

test('capture the five inbox density references and the open People popup', async ({}, info) => {
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const app = await launch(profile, {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  });
  mkdirSync(OUT, { recursive: true });
  const measured: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize(VIEWPORT);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'light');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await connectReferenceGmail(app, page, profile);
    await settledInboxFixtures(page, ['gmail']);
    // Test-only seeds: the account label and the Contacts the references name.
    {
      const db = new Database(join(profile, 'brief.db'));
      try {
        expect(db.prepare("UPDATE source_accounts SET label='Work' WHERE source='gmail'").run().changes).toBe(1);
      } finally {
        db.close();
      }
    }
    const contacts = await page.evaluate(async () => {
      await window.brief.setContactLevelDefaults({ unknown: 'quiet' });
      const make = async (name: string, email: string) =>
        (
          await window.brief.createContact({
            name,
            identities: [{ kind: 'email', value: email, placement: 'move' }],
          })
        ).contactId;
      const anna = await make('Anna Lindqvist', 'anna@example.com');
      await window.brief.setContactAttention(anna, 'always');
      const maya = await make('Maya Patel', 'maya@example.com');
      await window.brief.setChatFavorite({ kind: 'contact', contactId: maya }, true);
      await window.brief.setChatFavorite(
        { kind: 'contact', contactId: await make('Riley Chen', 'riley@example.com') },
        true,
      );
      const tomas = await make('Tomás Ortega', 'tomas@example.com');
      await window.brief.setContactAttention(tomas, 'always');
      await make('Jonas Berg', 'jonas@example.com');
      return { maya };
    });
    // The label was written outside the app: a reload reads it.
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize(VIEWPORT);

    const capture = async (name: string) => {
      await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
      // The opened mail's highlight fades within 2 s (docs/inbox.md, "Clicked-message pin"); the references draw none.
      await expect(page.locator('.reader-target--flash')).toHaveCount(0, { timeout: 5_000 });
      measured[name] = await geometry(page);
      await page.screenshot({ path: join(OUT, `${name}.png`), scale: 'css', animations: 'disabled', caret: 'hide' });
    };
    const holdPointer = async (name: string) => {
      await expect(page.locator('.reader-target--flash')).toHaveCount(0, { timeout: 5_000 });
      measured[name] = await geometry(page);
      await page.screenshot({ path: join(OUT, `${name}.png`), scale: 'css', animations: 'disabled', caret: 'hide' });
    };

    await test.step('compact: All, Prioritized, Newest, filters closed, Anna selected', async () => {
      await go(page, '/inbox');
      await expect(page.getByTestId('inbox-sources')).toHaveAccessibleName(/^Sources: All sources/);
      const prioritized = page.getByRole('tab', { name: 'Prioritized', exact: true });
      await prioritized.click();
      await expect(prioritized).toHaveAttribute('aria-selected', 'true');
      if (await page.getByTestId('inbox-filters-row').count()) await page.getByTestId('inbox-filters-toggle').click();
      await expect(page.getByTestId('inbox-filters-row')).toHaveCount(0);
      for (const bucket of ['caught-up', 'muted'] as const) {
        const toggle = page.getByTestId(`inbox-${bucket}-bucket`).locator('.brief-inbox__bucket-toggle');
        if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      }
      const attention = page.getByTestId('inbox-attention-list');
      await expect(attention.getByTestId('inbox-row')).toHaveCount(4);
      await attention.getByTestId('inbox-row').filter({ hasText: 'Q3 pricing review' }).click();
      await expect(page.getByTestId('reader-mail-envelope')).toBeVisible();
      await expect(page.getByTestId('conversation-reader-frame')).toContainText('land it before the offsite');
      await expect(page.getByTestId('reader-reply-opener')).toBeVisible();
      await capture('compact');
    });

    await test.step('View menu open with All selected', async () => {
      await openInboxViews(page);
      await expect(page.locator('.inbox-menu--views')).toBeVisible();
      await capture('view-menu');
      await closeInboxViews(page);
    });

    await test.step('Sort menu open with Newest selected', async () => {
      await page.getByTestId('inbox-sort').click();
      await expect(page.getByRole('menu')).toBeVisible();
      await capture('sort-menu');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
    });

    await test.step('Filters row open, Attachments on, Anna selected', async () => {
      await page.getByTestId('inbox-filters-toggle').click();
      await expect(page.getByTestId('inbox-filters-row')).toBeVisible();
      await page.getByTestId('inbox-attachments').click();
      await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 1 active');
      const rows = page.getByTestId('inbox-attention-list').getByTestId('inbox-row');
      await expect(rows).toHaveCount(2);
      // A filter change starts a new list and closes the reader (inbox-filters, unchanged by this change); the
      // reference draws Anna's mail open, so the capture opens it again.
      if (!(await page.getByTestId('reader-mail-envelope').count()))
        await rows.filter({ hasText: 'Q3 pricing review' }).click();
      await expect(page.getByTestId('reader-mail-envelope')).toBeVisible();
      await capture('filters-expanded');
    });

    await test.step('People popup open (the pinned action)', async () => {
      const popup = await openPeopleFilter(page);
      await expect(popup).toContainText('Attention settings…');
      await capture('people-popup');
      await page.keyboard.press('Escape');
      await expect(popup).toHaveCount(0);
    });

    await test.step("Anna's sender card open, Always selected, help expanded", async () => {
      const anna = page.getByTestId('inbox-attention-list').getByTestId('inbox-row').filter({ hasText: 'Q3 pricing' });
      const card = await openSenderCard(page, anna);
      await card.getByTestId('inbox-sender-card-help-toggle').click();
      await expect(card.getByTestId('inbox-sender-card-help')).toBeVisible();
      await holdPointer('sender-card');
      await page.keyboard.press('Escape');
      await expect(card).toHaveCount(0);
    });

    // Task 8.2 step 4: states that no reference draws. Their screenshots go to the test's output folder, not to
    // docs/validation/; they are checked, not scored, and no pixel match is claimed for them.
    const extra = async (name: string) => {
      await expect(page.locator('.reader-target--flash')).toHaveCount(0, { timeout: 5_000 });
      checks[name] = await layoutFacts(page);
      await page.screenshot({
        path: info.outputPath(`${name}.png`),
        scale: 'css',
        animations: 'disabled',
        caret: 'hide',
      });
    };
    const checks: Record<string, unknown> = {};
    measured.checks = checks;

    await test.step('dark mode: the filtered list, the reader and the sender card', async () => {
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'dark');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await extra('dark');
      const anna = page.getByTestId('inbox-attention-list').getByTestId('inbox-row').filter({ hasText: 'Q3 pricing' });
      const card = await openSenderCard(page, anna);
      await card.getByTestId('inbox-sender-card-help-toggle').click();
      await extra('dark-sender-card');
      await page.keyboard.press('Escape');
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'light');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    });

    await test.step('long names: an 80-character sender keeps the date and the source mark whole', async () => {
      const long = 'Maya Alexandra Patel-Lindqvist de la Fuente Ortega van der Berg Fixture Longname';
      expect(long).toHaveLength(80);
      await page.evaluate(({ id, name }) => window.brief.updateContactProfile(id, { name }), {
        id: contacts.maya,
        name: long,
      });
      await page.getByRole('button', { name: 'Clear filters' }).click();
      const row = page
        .getByTestId('inbox-attention-list')
        .getByTestId('inbox-row')
        .filter({ hasText: 'Release testing' });
      await expect(row).toContainText('Maya Alexandra');
      const whole = await row.evaluate((node) => {
        const date = node.querySelector<HTMLElement>('.inbox-row__date')!;
        const mark = node.querySelector<HTMLElement>('.inbox-row__mark')!;
        const box = node.getBoundingClientRect();
        const d = date.getBoundingClientRect();
        const m = mark.getBoundingClientRect();
        return {
          dateWhole: date.scrollWidth <= date.clientWidth + 1 && d.right <= box.right,
          markWhole: Math.round(m.width) === 14 && m.right <= box.right,
          rowHeight: Math.round(box.height),
        };
      });
      checks.longName = whole;
      expect(whole.dateWhole && whole.markWhole).toBe(true);
      await extra('long-name');
    });

    await test.step('a coarse pointer (touch emulation): actions show and a tap opens the sender card', async () => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
      // A viewport change makes the window evaluate its media queries again.
      await page.setViewportSize({ width: VIEWPORT.width - 1, height: VIEWPORT.height });
      await page.setViewportSize(VIEWPORT);
      await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
      await page.locator('body').evaluate((body) => (document.activeElement as HTMLElement | null)?.blur?.());
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
      checks.coarsePointer = coarse;
      expect(coarse).toBe(true);
      // A row that has neither hover nor focus shows its actions at rest, with 44 px targets. The row end actions
      // (star and More) are `.inbox-row__actions` since d62c1bed retired the quick-actions slot; a fine pointer hides
      // them at rest with `display: none`, a coarse pointer keeps them shown.
      const maya = page.getByTestId('inbox-attention-list').locator('li').filter({ hasText: 'Release testing' });
      const actions = maya.locator('.inbox-row__actions');
      await expect(actions.getByTestId('inbox-row-more')).toBeVisible();
      checks.coarseTargets = await actions
        .locator('button')
        .evaluateAll((buttons) => buttons.map((b) => Math.round(b.getBoundingClientRect().height)));
      expect(
        await actions.getByTestId('inbox-row-more').evaluate((b) => Math.round(b.getBoundingClientRect().height)),
      ).toBe(44);
      const item = page.getByTestId('inbox-attention-list').locator('li').filter({ hasText: 'Q3 pricing' });
      const trigger = item.getByTestId('inbox-row-sender');
      const box = (await trigger.boundingBox())!;
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(page.getByTestId('inbox-sender-card')).toBeVisible();
      await extra('coarse-pointer');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('inbox-sender-card')).toHaveCount(0);
      await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: false });
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await cdp.detach();
    });

    await test.step('a 900 px window and a 320 px list pane', async () => {
      await go(page, '/inbox?mode=prioritized');
      await expect(page.getByTestId('inbox-attention-list').getByTestId('inbox-row').first()).toBeVisible();
      for (const [name, size] of [
        ['window-900', { width: 900, height: 1100 }],
        ['list-320', { width: 320, height: 900 }],
      ] as const) {
        await page.setViewportSize(size);
        await expect(page.getByTestId('inbox-toolbar')).toBeVisible();
        await extra(name);
        const facts = checks[name] as { pageScrollWidth: number; listPaneWidth: number | null };
        expect(facts.pageScrollWidth, `${name}: no sideways page scroll`).toBeLessThanOrEqual(size.width);
      }
      await page.setViewportSize(VIEWPORT);
    });

    await test.step('an empty list: Starred holds nothing', async () => {
      await go(page, '/inbox/starred');
      await openInboxSources(page);
      // Starred is a filter of All (move-unread-starred-to-filters): Inbox views names All, and the toggle is pressed.
      await expect(page.getByTestId('inbox-view')).toHaveAccessibleName('Inbox views: All');
      await page.keyboard.press('Escape');
      if (await page.getByTestId('inbox-filters-row').count())
        await expect(page.getByTestId('inbox-filter-starred')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('inbox-row')).toHaveCount(0);
      await extra('empty-starred');
    });

    await test.step('a failed list read: the list says so and offers Retry', async () => {
      await go(page, '/inbox?mode=prioritized');
      await expect(page.getByTestId('inbox-attention-list').getByTestId('inbox-row').first()).toBeVisible();
      await app.evaluate(({ ipcMain }) => {
        for (const channel of ['brief:listInboxConversations', 'brief:inboxAttentionCounts']) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => {
            throw new Error('Owned test refusal');
          });
        }
      });
      // Refresh Inbox is in the Sources popover since d62c1bed (streamline Inbox controls).
      await refreshInbox(page);
      await expect(page.getByRole('alert').first()).toBeVisible();
      await extra('failed-read');
    });
  } finally {
    const file = info.outputPath('geometry.json');
    writeFileSync(file, JSON.stringify(measured, null, 2));
    await info.attach('geometry', { path: file, contentType: 'application/json' });
    await app.close();
    owned.cleanup();
  }
});

test('capture the streamlined Inbox references', async ({}, info) => {
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(profile, { appleMail: true, imessage: true });
  const app = await launch(profile, {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_APPLE_MAIL_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    BRIEF_SLACK_FIXTURE: '1',
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize(VIEWPORT);
    const theme = async (scheme: 'light' | 'dark') => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.evaluate((value) => {
        localStorage.setItem('brief.appearance', value);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, scheme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    };
    await theme('light');
    await connectReferenceGmail(app, page, profile);
    if (process.platform === 'darwin') {
      for (const source of ['apple-mail', 'imessage'] as const)
        await page.evaluate((value) => window.brief.connectConnector(value), source);
    }
    // The fixture Slack web client's #general (the stock launch on macOS and Linux is an ElectronApplication).
    await connectSlackFixture(app as ElectronApplication, page, profile, SLACK_ACME);
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), ['C1001']);
    await settledInboxFixtures(page, ['gmail', 'slack']);
    await page.evaluate(async () => {
      const slack = await window.brief.listInboxConversations({ source: 'slack', limit: 25 });
      for (const row of slack.rows)
        await window.brief.setConversationAttention({ conversation: row.conversation, level: 'never' });
    });

    await page.evaluate(async () => {
      await window.brief.setContactLevelDefaults({ unknown: 'quiet' });
      const make = async (name: string, email: string) =>
        (await window.brief.createContact({ name, identities: [{ kind: 'email', value: email, placement: 'move' }] }))
          .contactId;
      for (const [name, email] of [
        ['Anna Lindqvist', 'anna@example.com'],
        ['Tomás Ortega', 'tomas@example.com'],
      ] as const) {
        await window.brief.setContactAttention(await make(name, email), 'always');
      }
      for (const [name, email] of [
        ['Maya Patel', 'maya@example.com'],
        ['Riley Chen', 'riley@example.com'],
      ] as const) {
        await window.brief.setChatFavorite({ kind: 'contact', contactId: await make(name, email) }, true);
      }
      await make('Jonas Berg', 'jonas@example.com');
      const mail = await window.brief.listInboxConversations({ source: 'gmail', mode: 'standard', limit: 25 });
      for (const row of mail.rows) {
        const title = row.representative.title ?? '';
        if (title === 'Release testing') await window.brief.setRecordRead(row.targetId, false);
        if (title === 'Final link' || title.startsWith('Offsite agenda'))
          await window.brief.setRecordRead(row.targetId, true);
        if (title.startsWith('Offsite agenda'))
          await window.brief.setInboxStar({ conversation: row.conversation, starred: true });
      }
    });

    // Keep data reads real. Vary only the health snapshots of these owned fixture accounts.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (...args: unknown[]) => Promise<SourceSyncSnapshot[]>>;
        }
      )._invokeHandlers;
      const channel = 'brief:listSourceSyncStatus';
      const read = handlers.get(channel);
      if (!read) throw Error('Missing fixture status handler');
      handlers.set(channel, async (...args) => {
        const warn = (globalThis as { inboxReferenceWarning?: boolean }).inboxReferenceWarning;
        return (await read(...args)).map((row) => ({
          ...row,
          enabled: true,
          status: warn && row.source === 'gmail' ? 'reconnect-required' : 'idle',
          errorCode: null,
          projectionPending: 0,
          filePending: 0,
          lastSuccessAt: Date.now() - (row.source === 'slack' ? 60_000 : 180_000),
        }));
      });
    });
    const enter = async () => {
      await go(page, '/inbox?mode=prioritized');
      await expect(page.getByRole('tab', { name: 'Prioritized', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const filters = page.getByTestId('inbox-filters-toggle');
      if ((await filters.getAttribute('aria-expanded')) === 'true') await filters.click();
      for (const bucket of ['caught-up', 'muted'] as const) {
        const toggle = page.getByTestId(`inbox-${bucket}-bucket`).locator('.brief-inbox__bucket-toggle');
        if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
      }
      await expect(
        page.getByTestId('inbox-attention-list').getByTestId('inbox-row').filter({ hasText: 'Release testing' }),
      ).toBeVisible();
      await expect(page.getByTestId('inbox-list-title-line').getByRole('link', { name: 'New message' })).toBeVisible();
      const rail = page.getByRole('button', { name: 'Chat', exact: true });
      if ((await rail.count()) && (await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
      await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    };
    await page.reload();
    await enter();
    const measured: Record<string, unknown> = {};
    const capture = async (name: string) => {
      measured[name] = await geometry(page);
      await page.screenshot({
        path: info.outputPath(`${name}.png`),
        scale: 'css',
        animations: 'disabled',
        caret: 'hide',
      });
    };
    await expect(page.getByTestId('inbox-sources')).toHaveAttribute('data-status', 'on');
    await capture('compact-header');
    const maya = page
      .getByTestId('inbox-attention-list')
      .getByTestId('inbox-row')
      .filter({ hasText: 'Release testing' });
    const more = maya.locator('..').getByTestId('inbox-row-more');
    // More shows on row hover, focus or an open menu only (unify-inbox-stars D7).
    await maya.hover();
    await more.focus();
    await page.keyboard.press('Enter');
    const menu = page.locator('.inbox-row-menu');
    await expect(menu.getByRole('menuitem', { name: 'View Contact' })).toBeFocused();
    await expect(menu.getByRole('menuitem', { name: 'Mark as read' })).toBeVisible();
    await capture('more-menu-open');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await more.blur();
    await capture('unified-sources');

    await app.evaluate(() => {
      (globalThis as { inboxReferenceWarning?: boolean }).inboxReferenceWarning = true;
    });
    await page.reload();
    await enter();
    await expect(page.getByTestId('inbox-check-warning')).toHaveCount(1);
    const panel = await openInboxSources(page);
    await expect(panel.getByText('Reconnect needed', { exact: true })).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', /\/settings\/google$/);
    await capture('source-status-open');
    await capture('unified-sources-open');
    await openInboxViews(page);
    await closeInboxViews(page);

    await theme('dark');
    await openInboxSources(page);
    await capture('dark-sources');
    await page.keyboard.press('Escape');
    await theme('light');
    await page.setViewportSize({ width: 390, height: 1100 });
    await expect(page.getByTestId('shell-nav-toggle')).toBeVisible();
    const compactControls = await page.getByTestId('inbox-toolbar').evaluate((toolbar) => {
      const controls = [
        ...toolbar.querySelectorAll(
          '[aria-label="Inbox view"], [data-testid="inbox-sources"], [data-testid="inbox-filters-toggle"], [data-testid="inbox-sort"]',
        ),
      ].map((control) => control.getBoundingClientRect());
      const [mode, source, filters, sort] = controls;
      return !!(
        mode &&
        source &&
        filters &&
        sort &&
        mode.right <= source.left &&
        source.right <= filters.left &&
        filters.right <= sort.left
      );
    });
    await capture('compact-390');
    expect(compactControls, JSON.stringify(await geometry(page))).toBe(true);
    // Row end controls (unify-inbox-stars D7). At rest (no pointer on a row, no focus in one): More takes no width,
    // only a set star shows, and every shown control sits after the date with no overlap. Under the pointer the star
    // and More both show after the date.
    const attention = page.getByTestId('inbox-attention-list');
    const toolbarBox = (await page.getByTestId('inbox-toolbar').boundingBox())!;
    await page.mouse.move(toolbarBox.x + 2, toolbarBox.y + 2);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const endControls = (list: Element) =>
      [...list.querySelectorAll(':scope .brief-inbox__item:has(> [data-testid="inbox-row"])')].map((row) => {
        const date = row.querySelector('.inbox-row__date')!.getBoundingClientRect();
        const more = row.querySelector('[data-testid="inbox-row-more"]')?.getBoundingClientRect() ?? null;
        const shown = [...row.querySelectorAll(':scope > .inbox-row__actions > *')]
          .map((control) => ({ control, box: control.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0)
          .map(({ control, box }) => ({
            setStar: control.classList.contains('brief-star-button--set'),
            more: control.getAttribute('data-testid') === 'inbox-row-more',
            afterDate: box.left >= date.right,
          }));
        return { moreWidth: more?.width ?? null, shown };
      });
    const resting = await attention.evaluate(endControls);
    expect(resting.length, JSON.stringify(resting)).toBeGreaterThan(0);
    for (const row of resting) {
      if (row.moreWidth !== null) expect(row.moreWidth, JSON.stringify(row)).toBe(0);
      expect(
        row.shown.every((control) => control.setStar && control.afterDate),
        JSON.stringify(row),
      ).toBe(true);
    }
    expect(await attention.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
    await attention.getByTestId('inbox-row').first().hover();
    const hovered = (await attention.evaluate(endControls))[0]!;
    expect(
      hovered.shown.some((control) => control.more),
      JSON.stringify(hovered),
    ).toBe(true);
    expect(
      hovered.shown.every((control) => control.afterDate),
      JSON.stringify(hovered),
    ).toBe(true);
    await page.mouse.move(toolbarBox.x + 2, toolbarBox.y + 2);
    await openInboxSources(page);
    await capture('compact-390-sources');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 400 });
    const shortPanel = await openInboxSources(page);
    await expect(shortPanel.getByRole('button', { name: 'Refresh Inbox' })).toBeInViewport();
    await expect(shortPanel.getByRole('link', { name: 'Open Settings' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 850 });
    // Back and Forward stay in the top bar at compact width; the sheet holds none (add-collapsible-left-navigation D6).
    await expect(page.locator('.top-bar').getByTestId('navigation-history')).toBeVisible();
    await page.getByTestId('shell-nav-toggle').click();
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Navigation' }).getByTestId('navigation-history')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    writeFileSync(info.outputPath('geometry.json'), JSON.stringify(measured, null, 2));
  } finally {
    await app.close();
    owned.cleanup();
  }
});
