/** Contact Slack Thread keeps the Contact visit, Ask draft and timeline target across navigation. */
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createTestProfile, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';

test('a Contact Slack Thread restores through Back and Forward without losing the Ask draft', async () => {
  test.setTimeout(180_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  let app: Awaited<ReturnType<typeof launchSlackFixtureForTest>> | undefined;
  try {
    app = await launchSlackFixtureForTest({
      profileDir: profile,
      fixtureEnv: {
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_SCENARIO: 'source-timelines',
        SLACRAWL_STUB_NOW: anchor,
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
        ANTHROPIC_API_KEY: '',
        LLMAPI_API_KEY: '',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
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
