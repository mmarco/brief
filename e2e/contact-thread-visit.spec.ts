/** Contact Slack Thread keeps the Contact visit, Ask draft and timeline target across navigation. */
import { expect, test } from '@playwright/test';
import { createTestProfile } from './helpers/platformLaunch';
import {
  chooseSlackConversations,
  launchSlackFixture,
  SLACK_ACME,
  slackAccountId,
} from './helpers/slackBrowserFixture';
import {
  addSlackConversation,
  connectSlackFixtureWith,
  sourceTimelinesTrio,
} from './helpers/slackFixtureConversations';

test('a Contact Slack Thread restores through Back and Forward without losing the Ask draft', async () => {
  test.setTimeout(180_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  let app: Awaited<ReturnType<typeof launchSlackFixture>>['app'] | undefined;
  try {
    // The fixture Slack web client (add-browser-session-sources task 17.5) with the group DM of the removed Slack helper
    // `source-timelines` scenario, and Acme's DM with Ana. Stock Electron on every platform.
    const launched = await launchSlackFixture(profile, [], {
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      ANTHROPIC_API_KEY: '',
      LLMAPI_API_KEY: '',
    });
    app = launched.app;
    const page = launched.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectSlackFixtureWith(launched.app, page, profile, () =>
      addSlackConversation(launched.app, SLACK_ACME.team, sourceTimelinesTrio(Date.now())),
    );
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), ['G1TRIO', 'D1001']);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((source) => source.source === 'slack')
            ?.phase,
        { timeout: 60_000 },
      )
      .toBe('complete');

    const contact = async () =>
      page.evaluate(async () => {
        const { items } = await window.brief.listContactsPage({ limit: 100, filter: 'all' });
        for (const person of items) {
          const { items: rows } = await window.brief.listContactInteractions(person.id, {
            limit: 50,
            sources: ['slack'],
            scope: 'exchanges',
          });
          const root = rows.find(
            (row) => row.slackThread?.held && row.preview?.includes('I can take the status update'),
          );
          if (root) return { contactId: person.id, recordId: root.recordId };
        }
        return null;
      });
    await expect.poll(contact, { timeout: 90_000 }).not.toBeNull();
    const { contactId, recordId } = (await contact())!;
    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, contactId);
    await expect(page.getByTestId('people-detail-page')).toHaveAttribute('data-contact-id', contactId);
    await page.getByRole('tab', { name: /^Slack/ }).click();
    const history = page.getByTestId('contact-history');
    const scroller = history.locator('[data-virtuoso-scroller]').first();
    for (let attempt = 0; attempt < 5; attempt++) {
      await scroller.evaluate((node) => {
        node.scrollTop = 0;
      });
      if (await history.locator(`[data-row-id="${recordId}"]`).count()) break;
    }
    const row = history.locator(`[data-row-id="${recordId}"]`);
    const summary = row.getByTestId('chat-thread-summary');
    await expect(summary).toBeVisible();
    const question = page.getByTestId('contact-rail-ask').getByTestId('ask-question');
    await question.fill('What did Anna promise?');
    await summary.click();
    const thread = page.getByTestId('contact-rail-slack');
    await expect(thread).toContainText('I can take the status update for the pilot.');
    await expect(page.getByTestId('contact-rail-ask')).toBeHidden();
    await expect(question).toHaveValue('What did Anna promise?');
    await expect(row.locator('.chat-message--current')).toBeVisible();

    const sourceLink = row.getByRole('link', { name: /Slack.*Group DM/ });
    await expect(sourceLink).toBeVisible();
    await sourceLink.click();
    await expect(page).toHaveURL(/#\/chat\/conversation\/.+\/G1TRIO\?/);
    const navigation = page.getByTestId('navigation-history');
    const back = navigation.getByRole('button', { name: /^Back/ });
    const forward = navigation.getByRole('button', { name: /^Forward/ });
    await back.click();
    await expect(thread).toBeVisible();
    await expect(page.getByTestId('contact-rail-ask')).toBeHidden();
    await forward.click();
    await expect(page).not.toHaveURL(/#\/contact\//);
    await back.click();
    await expect(thread).toBeVisible();
    await thread.getByRole('button', { name: 'Close thread' }).click();
    await expect(page.getByTestId('contact-rail-ask')).toBeVisible();
    await expect(question).toHaveValue('What did Anna promise?');
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('[data-row-id]')?.getAttribute('data-row-id')))
      .toBe(recordId);
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
