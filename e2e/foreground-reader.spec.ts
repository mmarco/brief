import { openContent } from './helpers/settings';
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { readerBody } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';

test('foreground reading spans Inbox, Content, Contacts and saved Ask beside quiet reads', async () => {
  test.setTimeout(180_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(profile, { imessage: true });
  let app: ElectronApplication | undefined;
  const launch = () =>
    electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six (browser session).
    await connectGmailDefaultSix(app, page, profile);
    if (process.platform === 'win32')
      await expect(page.evaluate(() => window.brief.connectConnector('imessage'))).rejects.toThrow(
        'source-platform-unsupported',
      );
    else await page.evaluate(() => window.brief.connectConnector('imessage'));
    // Initial acquisition prepares the corpus; the reader assertions below keep their own bounds.
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail')?.count ?? 0,
          ),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    await app.close();
    app = undefined;
    // A frozen source is test-owned saved evidence. No model or real profile participates.
    const db = new Database(join(profile, 'brief.db'));
    try {
      const at = 1_800_000_000_000;
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('foreground-saved','Saved foreground question',?,?,NULL)",
      ).run(at, at);
      const insert = db.prepare(
        'INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?, ?,?)',
      );
      insert.run(
        'foreground-user',
        'foreground-saved',
        null,
        0,
        'user',
        'Saved foreground question',
        'complete',
        at,
        at,
      );
      insert.run(
        'foreground-answer',
        'foreground-saved',
        'foreground-user',
        1,
        'assistant',
        'Saved answer {{cite:content:gmail:frozen}}',
        'complete',
        at,
        at,
      );
      db.prepare("UPDATE chats SET head_message_id='foreground-answer' WHERE id='foreground-saved'").run();
      db.prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as)
        VALUES('foreground-copy','foreground-saved','foreground-answer','gmail:frozen','gmail','work','Saved foreground evidence',1,?,'Frozen source remains readable','retrieval',?,'source','fixture-account','gmail:frozen',1,'whole')`,
      ).run(
        JSON.stringify({
          threadId: null,
          bodyStatus: 'ok',
          deepLink: null,
          participants: [],
          metadataLines: [],
          topics: [],
        }),
        at,
      );
    } finally {
      db.close();
    }
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.brief.backgroundReads.inspectionSummaries());
    await expect
      .poll(() =>
        app!.evaluate(({ app }) =>
          app
            .getAppMetrics()
            .filter((m) => m.type === 'Utility' && m.name?.startsWith('Brief reader-'))
            .map((m) => m.name)
            .sort(),
        ),
      )
      .toEqual(['Brief reader-background', 'Brief reader-foreground']);

    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=standard';
    });
    await page.getByTestId('inbox-row').first().click();
    await expect(page.getByTestId('inbox-reader-bar')).toBeVisible();
    await page.evaluate(() => window.brief.backgroundReads.inspectionSummaries());
    await openContent(page);
    await page.locator('[data-testid="content-list"] > li a').first().click();
    await expect(page.getByTestId('content-detail')).toBeVisible();
    await expect(readerBody(page)).toBeVisible();

    await expect
      .poll(
        () => page.evaluate(async () => (await window.brief.listContactsPage({ limit: 50, filter: 'all' })).total),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    // Navigation starts as the icon rail; the People link is in the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page
      .getByRole('link', { name: /^People\b/ })
      .first()
      .click();
    // All contacts lists the people the user knows; the fixture's senders are Unknown, so open their scope
    // (restructure-people-three-tabs).
    await page.getByRole('tab', { name: 'All contacts', exact: true }).click();
    await page.getByTestId('people-group-picker').click();
    await page.getByRole('menuitemradio', { name: 'Unknown senders', exact: true }).click();
    await page.locator('.contact-list__link').first().click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await expect(page.getByTestId('contact-content')).toBeVisible();

    await page.evaluate(() => {
      location.hash = '/ask/foreground-saved';
    });
    await expect(page.locator('.ask-answer__text')).toContainText('Saved answer');
    await page.locator('a.citation-chip').first().click();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.locator('.saved-source__body')).toContainText('Frozen source remains readable');
    await page.getByRole('button', { name: /^Back/ }).first().click();
    await expect(page.locator('.ask-answer__text')).toContainText('Saved answer');
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
