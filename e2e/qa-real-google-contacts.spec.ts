/**
 * Real Google Contacts acceptance. Opt-in, isolated profile, aggregate output only.
 * With BRIEF_GOOGLE_SECOND_ACCOUNT_QA=1 it also adds a second Google account
 * (add-multiple-google-accounts): pick a DIFFERENT account in Google's chooser.
 */
import { expect, test, type Page } from '@playwright/test';
import { readonlySqlText } from './helpers/readonlySql';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { contactGroupObservation, observeSourceChanges } from './helpers/sourceChangeObservation';
import type { ConnectorState } from '../src/shared/web/types';
import type {
  GoogleCardAccount,
  GoogleSourceCardPage,
  GoogleSourceCardDetail,
} from '../src/shared/web/googleSourceCards';
import { openSettings } from './helpers/settings';

type Brief = {
  connectConnector(id: string, options?: { accountKey?: string }): Promise<ConnectorState>;
  disconnectConnector(
    id: string,
    options: { retention: 'keep' | 'delete'; accountId?: string },
  ): Promise<ConnectorState>;
  deleteSourceData(id: string, options?: { accountId?: string }): Promise<ConnectorState>;
  listConnectorStatus(): Promise<ConnectorState[]>;
  googleCardAccounts(): Promise<GoogleCardAccount[]>;
  listGoogleSourceCards(accountId: string, cursor: string | null, limit: number): Promise<GoogleSourceCardPage>;
  getGoogleSourceCard(accountId: string, id: string): Promise<GoogleSourceCardDetail | null>;
};
const status = (page: Page) =>
  page.evaluate(async () => (await (window as unknown as { brief: Brief }).brief.googleCardAccounts())[0]);
async function waitForImport(page: Page, previous = 0): Promise<GoogleCardAccount> {
  const deadline = Date.now() + (previous === 0 && process.env.BRIEF_SOURCE_OBSERVATION_DIR ? 15 : 5) * 60_000;
  while (Date.now() < deadline) {
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { brief: Brief }).brief;
      return {
        account: (await api.googleCardAccounts())[0],
        state: (await api.listConnectorStatus()).find((s) => s.id === 'google-contacts'),
      };
    });
    if (result.state?.status === 'error' || result.state?.status === 'permission-denied')
      throw new Error(`Google Contacts import: ${result.state.error ?? result.state.status}`);
    if (result.account?.lastError) throw new Error(`Google Contacts import code: ${result.account.lastError}`);
    if (result.account?.lastSuccessAt && result.account.lastSuccessAt > previous) return result.account;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('Google Contacts import did not complete within its consent/import budget');
}
const sql = (file: string, query: string) => Number(readonlySqlText(file, query) || '0');
const sqlText = (file: string, query: string) => readonlySqlText(file, query);

test('real saved Google contacts: connect, inspect, reimport, resume, keep and local delete', async () => {
  test.skip(process.env.BRIEF_GOOGLE_CONTACTS_QA !== '1', 'set BRIEF_GOOGLE_CONTACTS_QA=1 for real consent');
  test.setTimeout(process.env.BRIEF_SOURCE_OBSERVATION_DIR ? 40 * 60_000 : 15 * 60_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-qa-gcontacts-'));
  const file = join(dir, 'brief.db');
  let app = await launchServices(dir, {});
  try {
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief));
    console.log('[qa-real-google-contacts] Complete Google read-only consent in the browser.');
    const connect = await page.evaluate(() =>
      (window as unknown as { brief: Brief }).brief.connectConnector('google-contacts'),
    );
    expect(connect.status, connect.error ?? '').toBe('connected');
    const first = await waitForImport(page);
    expect(first.count, 'The real-account inspection gate requires at least one saved contact').toBeGreaterThan(0);
    await expect
      .poll(
        () =>
          sql(
            file,
            `SELECT count(*) FROM contact_imported_group_state WHERE account_id='${first.accountId}' AND complete=1`,
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
    const groups = sql(file, `SELECT count(*) FROM contact_imported_groups WHERE account_id='${first.accountId}'`);
    const groupMembers = sql(
      file,
      `SELECT count(*) FROM contact_imported_group_members WHERE account_id='${first.accountId}'`,
    );
    const favorites = sql(
      file,
      `SELECT count(*) FROM contact_imported_groups WHERE account_id='${first.accountId}' AND is_favorite=1`,
    );
    const unresolvedGroups = sql(
      file,
      `SELECT count(*) FROM contact_imported_groups WHERE account_id='${first.accountId}' AND complete=0`,
    );
    const result = await page.evaluate(async (id) => {
      const api = (window as unknown as { brief: Brief }).brief;
      const listed = await api.listGoogleSourceCards(id, null, 100);
      const detail = await api.getGoogleSourceCard(id, listed.items[0]!.id);
      return { count: listed.items.length, detail: detail?.card.source, owner: detail?.accountId };
    }, first.accountId);
    expect(result).toMatchObject({ detail: 'google-contacts', owner: first.accountId });
    expect(result.count).toBeGreaterThan(0);
    expect(sql(file, 'SELECT count(*) FROM google_contacts_cards')).toBe(first.count);
    // The verified account's key addresses this Google account from here on; never logged.
    const key = sqlText(file, `SELECT account_key FROM source_accounts WHERE id='${first.accountId}'`);
    const byKey = (k: string) =>
      page.evaluate(
        (accountKey) =>
          (window as unknown as { brief: Brief }).brief.connectConnector('google-contacts', { accountKey }),
        k,
      );
    const observedFieldNames = sqlText(
      file,
      "SELECT group_concat(DISTINCT key) FROM google_contacts_cards, json_each(google_contacts_cards.payload_json, '$.fields')",
    );
    const observedFieldArrays = sql(
      file,
      "SELECT count(*) FROM google_contacts_cards, json_each(google_contacts_cards.payload_json, '$.fields') WHERE json_type(value)='array'",
    );

    await page.getByRole('link', { name: 'Content', exact: true }).click();
    await page.getByRole('tab', { name: 'Google cards' }).click();
    await expect(page.getByRole('heading', { name: 'Google Contacts cards' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Google Contacts coverage' })).toContainText(
      `${first.count.toLocaleString()} stored cards`,
    );
    await page.locator('.contact-list__link').first().click();
    const reader = page.getByRole('region', { name: 'Google card detail' });
    await expect(reader).toBeVisible();
    await expect(reader).toContainText(`Google Contacts · ${first.accountLabel}`);
    await expect(reader.getByText('Import details')).toBeVisible();
    await expect(reader.locator('details')).not.toHaveAttribute('open');
    await openSettings(page, 'google');

    // A second Connect is a delta against the same source identities.
    await observeSourceChanges(
      () => contactGroupObservation(file, first.accountId, true),
      async () => {
        const previous = (await status(page))?.lastSuccessAt ?? 0;
        expect((await byKey(key)).status).toBe('connected');
        await waitForImport(page, previous);
      },
    );
    expect((await byKey(key)).status).toBe('connected');
    await waitForImport(page, first.lastSuccessAt ?? 0);
    expect((await status(page))?.count).toBe(first.count);
    expect(sql(file, 'SELECT count(*) FROM (SELECT DISTINCT account_id,native_key FROM google_contacts_cards)')).toBe(
      first.count,
    );

    await app.close();
    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief));
    await waitForImport(page, first.lastSuccessAt ?? 0);
    expect((await status(page))?.count).toBe(first.count);

    const kept = await page.evaluate(
      (accountId) =>
        (window as unknown as { brief: Brief }).brief.disconnectConnector('google-contacts', {
          retention: 'keep',
          accountId,
        }),
      first.accountId,
    );
    expect(kept.status).toBe('not-connected');
    expect((await status(page))?.count).toBe(first.count);
    expect(sql(file, `SELECT count(*) FROM contact_imported_groups WHERE account_id='${first.accountId}'`)).toBe(
      groups,
    );
    await app.close();
    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief));
    expect((await status(page))?.enabled).toBeFalsy();
    expect((await status(page))?.count).toBe(first.count);
    const before = {
      apple: sql(file, 'SELECT count(*) FROM apple_contacts_cards'),
      canonical: sql(file, 'SELECT count(*) FROM contacts'),
      chats: sql(file, 'SELECT count(*) FROM chats'),
      gmail: sql(file, 'SELECT count(*) FROM gmail_messages'),
      calendar: sql(file, 'SELECT count(*) FROM google_calendar_events'),
    };
    const deleted = await page.evaluate(
      (accountId) => (window as unknown as { brief: Brief }).brief.deleteSourceData('google-contacts', { accountId }),
      first.accountId,
    );
    expect(deleted.cleanup).toBeNull();
    expect(sql(file, 'SELECT count(*) FROM google_contacts_cards')).toBe(0);
    expect(sql(file, `SELECT count(*) FROM contact_imported_groups WHERE account_id='${first.accountId}'`)).toBe(0);
    expect(sql(file, `SELECT count(*) FROM contact_imported_group_members WHERE account_id='${first.accountId}'`)).toBe(
      0,
    );
    expect(sql(file, 'SELECT count(*) FROM apple_contacts_cards')).toBe(before.apple);
    expect(sql(file, 'SELECT count(*) FROM contacts')).toBe(before.canonical);
    expect(sql(file, 'SELECT count(*) FROM chats')).toBe(before.chats);
    expect(sql(file, 'SELECT count(*) FROM gmail_messages')).toBe(before.gmail);
    expect(sql(file, 'SELECT count(*) FROM google_calendar_events')).toBe(before.calendar);
    // A fresh read after Brief's local deletion verifies the provider cards still exist.
    expect((await byKey(key)).status).toBe('connected');
    const restored = await waitForImport(page);
    expect(restored.count).toBe(first.count);
    await expect
      .poll(
        () =>
          sql(
            file,
            `SELECT count(*) FROM contact_imported_group_state WHERE account_id='${first.accountId}' AND complete=1`,
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
    let secondAccount: Record<string, unknown> = {};
    if (process.env.BRIEF_GOOGLE_SECOND_ACCOUNT_QA === '1') {
      console.log('[qa-real-google-contacts] Add Google account: pick a DIFFERENT Google account in the chooser.');
      const firstCards = sql(file, `SELECT count(*) FROM google_contacts_cards WHERE account_id='${first.accountId}'`);
      const added = await page.evaluate(() =>
        (window as unknown as { brief: Brief }).brief.connectConnector('google-contacts'),
      );
      expect(added.error ?? '').toBe('');
      await expect
        .poll(
          () => sql(file, "SELECT count(DISTINCT account_key) FROM source_accounts WHERE source='google-contacts'"),
          { timeout: 60_000 },
        )
        .toBe(2);
      const secondId = sqlText(
        file,
        `SELECT id FROM source_accounts WHERE source='google-contacts' AND account_key<>'${key.replace(/'/g, "''")}'`,
      );
      await expect
        .poll(() => sql(file, `SELECT count(*) FROM source_connections WHERE account_id='${secondId}' AND enabled=1`), {
          timeout: 60_000,
        })
        .toBe(1);
      expect(sql(file, `SELECT enabled FROM source_connections WHERE account_id='${first.accountId}'`)).toBe(1);
      await page.evaluate(
        (accountId) =>
          (window as unknown as { brief: Brief }).brief.disconnectConnector('google-contacts', {
            retention: 'delete',
            accountId,
          }),
        secondId,
      );
      expect(sql(file, `SELECT count(*) FROM google_contacts_cards WHERE account_id='${secondId}'`)).toBe(0);
      expect(sql(file, `SELECT count(*) FROM google_contacts_cards WHERE account_id='${first.accountId}'`)).toBe(
        firstCards,
      );
      secondAccount = { secondAccountAdded: true, secondAccountDeletedAlone: true };
    }
    console.log(
      `[qa-real-google-contacts] evidence ${JSON.stringify({
        cards: first.count,
        groups,
        groupMembers,
        favorites,
        unresolvedGroups,
        listPage: result.count,
        repeatedWithoutDuplicates: true,
        enabledBootResume: true,
        retainedAfterDisconnect: true,
        localDeletionComplete: true,
        remoteCardsUnmodified: restored.count === first.count,
        observedFieldNames: observedFieldNames.split(',').filter(Boolean).sort(),
        observedFieldArrays,
        ...secondAccount,
      })}`,
    );
  } finally {
    await app.close().catch(() => undefined);
    if (process.env.BRIEF_QA_PRESERVE_PROFILE === '1')
      console.log(`[qa-real-google-contacts] owned profile retained: ${dir}`);
    else if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});
