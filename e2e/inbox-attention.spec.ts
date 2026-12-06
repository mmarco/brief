/** Actual IPC and persisted preferences on an owned fixture profile. */
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { openContactDetails } from './helpers/contactDetails';
import { chooseInboxSource, openInboxFilter, openPeopleFilter } from './helpers/inbox';

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
test('attention inheritance, source exceptions, bounded People and Inbox views persist and fail honestly', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-attention-e2e-'));
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async () => {
    app = await launchServices(dir, env);
    const p = await app.firstWindow();
    await p.waitForFunction(() => !!window.brief);
    await p.setViewportSize({ width: 1440, height: 900 });
    return p;
  };
  const sql = (statement: string) => {
    const db = new Database(join(dir, 'brief.db'));
    try {
      return db.prepare(statement).run();
    } finally {
      db.close();
    }
  };
  try {
    let page = await launch();
    await go(page, '/inbox?mode=prioritized&source=gmail');
    await expect(page.getByText('Nothing needs your attention for this selection.')).toBeVisible();
    // The section header is one disclosure button inside the heading; its chevron is decorative (harmonize-inbox-view-controls D8).
    await expect(page.getByTestId('inbox-attention-bucket').getByRole('heading')).toHaveAccessibleName(
      'Needs your attention 0 waiting for you · 0 messages',
    );
    await expect(
      page.getByTestId('inbox-attention-bucket').getByRole('button', { name: /^Needs your attention/ }),
    ).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Loading attention items…')).not.toBeVisible();
    // For your information (bucket id caught-up, prioritized-attention-by-turn) sits between the two, collapsed like
    // Muted by rule (inbox-attention "One name on all surfaces").
    await expect(page.getByTestId('inbox-caught-up-bucket').getByRole('heading')).toHaveAccessibleName(
      'For your information 0 conversations · 0 messages',
    );
    await expect(page.getByText(/caught up/i)).toHaveCount(0);
    await expect(page.getByTestId('inbox-caught-up-bucket').getByRole('button')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await page.getByTestId('inbox-muted-bucket').getByRole('button').click();
    await expect(page.getByText('No items are muted by rule for this selection.')).toBeVisible();
    // Inbox's one Attention rules entry is Attention settings… at the top of the People popup; the toolbar and the
    // intro line have none (inbox-attention "The People filter popup opens Attention settings").
    await expect(page.locator('.brief-inbox__priority-intro a')).toHaveCount(0);
    await expect(page.getByTestId('inbox-toolbar').getByRole('link')).toHaveCount(0);
    await (await openPeopleFilter(page)).getByRole('link', { name: 'Attention settings…' }).click();
    await expect(page.getByTestId('attention-board')).toBeVisible();
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((a) => a.source === 'gmail')?.count),
      )
      .toBe(6);
    // Fixture senders have message observations, not verified cards. Choose how Unknown is handled for this positive view.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'usual' }));
    const setup = await page.evaluate(async () => {
      const person = (
        await window.brief.createContact({
          name: 'Attention Ada',
          identities: [{ kind: 'email', value: 'attention.ada@example.test', placement: 'move' }],
        })
      ).contactId;
      const quiet = await window.brief.createContactGroup('Quiet group', 'quiet');
      const always = await window.brief.createContactGroup('Always group', 'forward');
      await window.brief.addContactToGroup(quiet.id, person);
      await window.brief.addContactToGroup(always.id, person);
      for (let i = 0; i < 55; i++)
        await window.brief.createContact({ name: `Paging Person ${String(i).padStart(2, '0')}` });
      return { person, quiet: quiet.id, always: always.id };
    });
    // People › Attention rules is the board (restructure-people-three-tabs): a card for each Group in the column of
    // its level, and "Chosen for one person" for a personal choice.
    await go(page, '/contacts?view=attention');
    const board = page.getByTestId('attention-board');
    const card = (id: string) => board.locator(`[data-board-card="${id}"]`);
    const column = (level: string) => board.locator(`[data-board-column="${level}"]`);
    const row = board.locator(`[data-chosen-contact="${setup.person}"]`);
    await expect(column('always').locator(`[data-board-card="${setup.always}"]`)).toHaveCount(1);
    await expect(card(setup.always).locator('.brief-board__count')).toHaveText('1');
    // A personal Never choice for one member of an Always Group, then Reset to group.
    await column('never').getByPlaceholder('Add a person or group').fill('Attention Ada');
    await column('never')
      .getByRole('option', { name: /Attention Ada/ })
      .click();
    await expect(column('never').locator(`[data-chosen-contact="${setup.person}"]`)).toHaveCount(1);
    await row.getByRole('button', { name: 'Reset Attention Ada to group' }).click();
    await expect(row).toHaveCount(0);
    // The Favorites default moves like any card.
    await card('favorites').getByRole('button', { name: 'Show Favorites' }).click();
    await card('favorites').getByRole('button', { name: 'Move Favorites' }).click();
    await page.getByRole('menuitemradio', { name: 'By priority' }).click();
    await expect(column('priorities').locator('[data-board-card="favorites"]')).toHaveCount(1);
    await column('never').getByPlaceholder('Add a person or group').fill('Attention Ada');
    await column('never')
      .getByRole('option', { name: /Attention Ada/ })
      .click();
    await expect(column('never').locator(`[data-chosen-contact="${setup.person}"]`)).toHaveCount(1);
    // All contacts pages 50 at a time.
    await go(page, '/contacts?view=all&query=Paging%20Person');
    await expect(page.getByTestId('page-label')).toHaveText(/Page 1 of 2 · 1–50 of 55/);
    await expect(page.getByTestId('people-list').locator('[data-row-id]')).toHaveCount(50);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByTestId('people-list').locator('[data-row-id]')).toHaveCount(5);
    await go(page, '/contacts?view=all&query=nothing-matches-this-identity');
    await expect(page.getByText('No people are available in this view.')).toBeVisible();
    // Message types: one source gets its own level; a source that does not report a type is never offered.
    await go(page, '/contacts?view=attention&rules=messages');
    const types = page.getByTestId('message-type-board');
    const broadcast = types.locator('[data-message-card="broadcasts"]');
    await broadcast.getByRole('button', { name: 'Show Broadcasts' }).click();
    await broadcast.getByRole('button', { name: 'One source for Broadcasts' }).click();
    await page.getByRole('menuitem', { name: 'Slack: Always' }).click();
    await expect(broadcast.getByTestId('message-differs')).toHaveText('1 source differs');
    const slackSource = types.locator('[data-chosen-source-block="always"]');
    await expect(slackSource).toContainText('Broadcasts in Slack');
    await types.locator('[data-message-card="mentions"]').getByRole('button', { name: 'Show Mentions of you' }).click();
    await types
      .locator('[data-message-card="mentions"]')
      .getByRole('button', { name: 'One source for Mentions of you' })
      .click();
    await expect(page.getByRole('menuitem')).toHaveText([/^Slack:/, /^Slack:/]);
    await page.keyboard.press('Escape');
    await slackSource.getByRole('button', { name: 'Reset Broadcasts in Slack to all sources' }).click();
    await expect(slackSource).toHaveCount(0);
    // A refused write keeps the card where it is and says so.
    sql(
      "CREATE TRIGGER attention_test_refusal BEFORE UPDATE ON inbox_message_attention BEGIN SELECT RAISE(ABORT,'Owned test refusal'); END",
    );
    await broadcast.getByRole('button', { name: 'Move Broadcasts' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect(types.getByRole('alert')).toContainText('could not be saved');
    await expect(types.locator('[data-board-column="never"]').locator('[data-message-card="broadcasts"]')).toHaveCount(
      1,
    );
    sql('DROP TRIGGER attention_test_refusal');
    await go(page, '/inbox?mode=prioritized');
    await expect(page.getByTestId('inbox-attention-list')).toBeVisible();
    await expect(page.getByTestId('inbox-muted-bucket').getByRole('button')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('inbox-muted-bucket').getByRole('button').click();
    await expect(page.getByText('No items are muted by rule for this selection.')).toBeVisible();
    await openInboxFilter(page, 'Unread');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await chooseInboxSource(page, /^Gmail/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?.*source=gmail/);
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await expect(page.getByTestId('inbox-list')).toBeVisible();
    await app.close();
    app = undefined;
    page = await launch();
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), setup.person))
      .toMatchObject({ attention: { level: 'never', explicit: true } });
    await go(page, '/contact/' + encodeURIComponent(setup.person));
    await openContactDetails(page, setup.person);
    await expect(page.getByRole('heading', { name: 'Needs your attention', exact: true })).toBeVisible();
    await expect(page.getByText('Set directly').first()).toBeVisible();
    await page.evaluate((id) => window.brief.setContactHidden(id, true), setup.person);
    await go(page, '/contacts?view=attention');
    await expect(page.locator(`[data-board-card="${setup.always}"]`).locator('.brief-board__count')).toHaveText('0');
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * refactoring-roadmap-2026-10 R1 (D4): Prioritized counts and pages finish while
 * sources change. Each read is one snapshot that names its generation, so a
 * check committing during it no longer rejects it ("Inbox changed while
 * loading", later "Attention counts are unavailable"). The Gmail fixture's first
 * import is the check the window reads through; a writer in this process then
 * moves every account's attention generation about once a millisecond, so
 * commits land inside the window's and the direct reads.
 */
test('Prioritized counts and pages render while checks commit during the reads', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-attention-churn-e2e-'));
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const heading = /^Needs your attention ([\d,]+) waiting for you · ([\d,]+) messages?$/;
  const changed =
    /Inbox changed while loading|Attention counts are unavailable|Conversation counts in For your information are unavailable|Muted conversation counts are unavailable|inbox-(?:scope|conversations)-changed/;
  /** Commit a generation move for every account, about once a millisecond, for `ms`. */
  const churn = (ms: number) =>
    new Promise<number>((resolve) => {
      const db = new Database(join(dir, 'brief.db'));
      db.pragma('busy_timeout = 5000');
      const bump = db.prepare('UPDATE inbox_attention_accounts SET revision=revision+1');
      const until = Date.now() + ms;
      let commits = 0;
      const tick = () => {
        if (Date.now() > until) {
          db.close();
          resolve(commits);
          return;
        }
        bump.run();
        commits++;
        setTimeout(tick, 1);
      };
      tick();
    });
  try {
    app = await launchServices(dir, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(page, '/inbox?mode=prioritized');
    await expect(page.getByTestId('inbox-attention-bucket').getByRole('heading')).toHaveAccessibleName(
      'Needs your attention 0 waiting for you · 0 messages',
    );
    // A real check while Prioritized is open: the first import commits page by page; each change event re-reads the counts.
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((a) => a.source === 'gmail')?.count),
      )
      .toBe(6);
    // The imported messages carry observed senders only; an explicit Unknown choice makes this a positive-count fixture.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'usual' }));
    await expect(page.getByTestId('inbox-attention-bucket').getByRole('heading')).not.toHaveAccessibleName(
      'Needs your attention 0 waiting for you · 0 messages',
    );
    await expect(page.getByText(changed)).toHaveCount(0);
    await page.getByTestId('inbox-caught-up-bucket').getByRole('button').click();
    await page.getByTestId('inbox-muted-bucket').getByRole('button').click();
    // Commits during the reads: every one answers, with the generation of the snapshot it read.
    const [commits, reads] = await Promise.all([
      churn(4_000),
      page.evaluate(async () => {
        const out = { ok: 0, errors: [] as string[], generations: new Set<string>() };
        const deadline = Date.now() + 3_500;
        while (Date.now() < deadline) {
          window.dispatchEvent(new Event('focus'));
          try {
            const [counts, attention, caughtUp, muted, feed] = await Promise.all([
              window.brief.inboxAttentionCounts(),
              window.brief.listInboxConversations({ mode: 'prioritized', bucket: 'attention', limit: 50 }),
              window.brief.listInboxConversations({ mode: 'prioritized', bucket: 'caught-up', limit: 50 }),
              window.brief.listInboxConversations({ mode: 'prioritized', bucket: 'muted', limit: 50 }),
              window.brief.listInboxFeed({ limit: 50, mode: 'prioritized' }),
            ]);
            for (const g of [
              counts[0]?.generation,
              attention.generation,
              caughtUp.generation,
              muted.generation,
              feed.generation,
            ])
              if (g) out.generations.add(g);
            out.ok++;
          } catch (error) {
            out.errors.push(String(error).slice(0, 120));
          }
        }
        return { ok: out.ok, errors: out.errors, generations: out.generations.size };
      }),
    ]);
    expect(commits).toBeGreaterThan(100);
    expect(reads.errors).toEqual([]);
    expect(reads.ok).toBeGreaterThan(3);
    expect(reads.generations).toBeGreaterThan(1);
    // The window shows the counts it received, never a changed-while-loading state, and settles on the latest state.
    await expect(page.getByTestId('inbox-attention-bucket').getByRole('heading')).toHaveAccessibleName(heading);
    await expect(page.getByText(changed)).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const shown = async () => {
      const attention = heading.exec(
        (await page.getByTestId('inbox-attention-bucket').getByRole('heading').getAttribute('aria-label')) ??
          (await page
            .getByTestId('inbox-attention-bucket')
            .locator('.brief-inbox__bucket-toggle')
            .evaluate((el) =>
              [...el.querySelectorAll('.brief-inbox__bucket-title, .brief-inbox__bucket-summary')]
                .map((part) => part.textContent)
                .join(' '),
            )),
      );
      const section = async (id: string) =>
        /([\d,]+) conversations? · ([\d,]+) messages?/.exec(
          (await page.getByTestId(id).getByRole('button').first().textContent()) ?? '',
        );
      const caughtUp = await section('inbox-caught-up-bucket');
      const muted = await section('inbox-muted-bucket');
      return (
        Number(attention?.[2]?.replace(/,/g, '') ?? NaN) +
        Number(caughtUp?.[2]?.replace(/,/g, '') ?? NaN) +
        Number(muted?.[2]?.replace(/,/g, '') ?? NaN)
      );
    };
    // The three sections together show every message the counts report (prioritized-attention-by-turn).
    const counted = await page.evaluate(async () =>
      (await window.brief.inboxAttentionCounts()).reduce((n, r) => n + r.count + r.caughtUp + r.muted, 0),
    );
    expect(counted).toBeGreaterThan(0);
    await expect.poll(shown).toBe(counted);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
