/**
 * Opt-in, read-only Slack attention check. The picker is closed without saving,
 * so this acquires native conversation preferences without message history.
 * A human changes a star and mute in Slack, then restores both, using the
 * changed/restored marker files managed by observeSourceChanges.
 */
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { openSettings } from './helpers/settings';
import { observeSourceChanges } from './helpers/sourceChangeObservation';
import { slackPreferenceObservation } from './helpers/providerPreferenceObservation';

const ENABLED = process.env.BRIEF_SLACK_ATTENTION_QA === '1';

interface SlackSnapshot {
  accountId: string;
  storeId: string;
  storeEpoch: string;
  catalogReadAt: number | null;
  selectionConfirmedAt: number | null;
  messageCount: number;
  sourceRecordCount: number;
}

test('real Slack star and mute acquisition changes and restores without importing messages', async () => {
  test.skip(!ENABLED, 'requires BRIEF_SLACK_ATTENTION_QA=1 and a configured dev session');
  test.setTimeout(55 * 60_000);
  expect(process.env.BRIEF_SOURCE_OBSERVATION_DIR, 'human change/restore markers are required').toBeTruthy();
  const markers = process.env.BRIEF_SOURCE_OBSERVATION_DIR!;
  for (const name of ['changed', 'restored', 'changed.ready', 'restored.ready'])
    expect(existsSync(join(markers, name)), 'use a fresh human marker directory').toBe(false);

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-qa-slack-attention-')));
  const profile = join(root, 'profile');
  mkdirSync(profile, { mode: 0o700 });
  writeFileSync(join(profile, '.brief-attention-qa-owned'), 'slack-attention\n', { flag: 'wx', mode: 0o600 });
  const file = join(profile, 'brief.db');
  console.log(`[qa-slack-attention] owned profile: ${profile}`);

  const snapshot = (): SlackSnapshot => {
    const db = new Database(file, { readonly: true });
    try {
      const rows = db
        .prepare(
          `SELECT a.id accountId, s.store_id storeId, s.store_epoch storeEpoch,
                  s.catalog_read_at catalogReadAt, s.selection_confirmed_at selectionConfirmedAt
             FROM source_accounts a JOIN slack_accounts s ON s.account_id=a.id
            WHERE a.source='slack'`,
        )
        .all() as Array<Omit<SlackSnapshot, 'messageCount' | 'sourceRecordCount'>>;
      expect(rows.length, 'exactly one owned Slack account').toBe(1);
      const row = rows[0]!;
      const messageCount = (
        db.prepare('SELECT count(*) n FROM slack_messages WHERE account_id=?').get(row.accountId) as {
          n: number;
        }
      ).n;
      const sourceRecordCount = (
        db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(row.accountId) as {
          n: number;
        }
      ).n;
      return { ...row, messageCount, sourceRecordCount };
    } finally {
      db.close();
    }
  };

  const signIn = async (page: Page): Promise<void> => {
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    const dialog = page.getByTestId('slack-sign-in-dialog');
    await dialog.getByTestId('slack-sign-in-session').locator('summary').click();
    const devSession = dialog.getByTestId('slack-sign-in-dev-session');
    await expect(devSession, 'the existing development bundle must expose the configured session').toBeVisible({
      timeout: 15_000,
    });
    await devSession.click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await dialog.getByTestId('slack-sign-in-choose').click({ timeout: 5 * 60_000 });
    const picker = page.getByTestId('slack-picker');
    await expect(picker, 'sign-in opens the unsaved picker').toBeVisible({ timeout: 5 * 60_000 });
    const accountId = snapshot().accountId;
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const state = await window.brief.getSlackPicker(id);
            return state.catalog.state === 'ready' && state.suggestions.state !== 'loading';
          }, accountId),
        { timeout: 5 * 60_000, intervals: [1_000] },
      )
      .toBe(true);
    await picker.getByTestId('slack-picker-close').click();
    await expect(picker).toHaveCount(0);
  };

  let original: SlackSnapshot | undefined;
  let observedKeys: string[] = [];
  const acquire = async (previousCatalog = 0): Promise<SlackSnapshot> => {
    const app = await launchServices(profile);
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean(window.brief));
      const started = Date.now();
      await signIn(page);
      await expect
        .poll(
          () => {
            const current = snapshot();
            if (original)
              expect(
                current.accountId === original.accountId &&
                  current.storeId === original.storeId &&
                  current.storeEpoch === original.storeEpoch,
                'reauth keeps the verified account and native store',
              ).toBe(true);
            expect(current.selectionConfirmedAt, 'picker remains unsaved').toBeNull();
            expect(current.messageCount, 'no Slack messages are imported').toBe(0);
            expect(current.sourceRecordCount, 'no Slack source records are imported').toBe(0);
            if (!current.catalogReadAt || current.catalogReadAt <= previousCatalog || current.catalogReadAt < started)
              return false;
            const db = new Database(file, { readonly: true });
            try {
              if (!observedKeys.length) {
                observedKeys = (
                  db
                    .prepare(
                      'SELECT conversation_id FROM slack_conversations WHERE account_id=? AND preferences_acquired_at IS NOT NULL ORDER BY conversation_id',
                    )
                    .all(current.accountId) as Array<{ conversation_id: string }>
                ).map((row) => row.conversation_id);
              }
              if (!observedKeys.length) return false;
              const held = db
                .prepare(
                  `SELECT count(*) n, sum(CASE WHEN preferences_acquired_at IS NULL THEN 1 ELSE 0 END) missing
                     FROM slack_conversations
                    WHERE account_id=? AND conversation_id IN (SELECT value FROM json_each(?))`,
                )
                .get(current.accountId, JSON.stringify(observedKeys)) as { n: number; missing: number | null };
              return held.n === observedKeys.length && held.missing === 0;
            } finally {
              db.close();
            }
          },
          { timeout: 5 * 60_000, intervals: [1_000] },
        )
        .toBe(true);
      return snapshot();
    } finally {
      await app.close();
    }
  };

  try {
    original = await acquire();
    const read = slackPreferenceObservation(file, original.accountId);
    let previousCatalog = original.catalogReadAt!;
    await observeSourceChanges(read, async () => {
      const current = await acquire(previousCatalog);
      previousCatalog = current.catalogReadAt!;
    });
    expect(existsSync(join(profile, '.brief-attention-qa-owned'))).toBe(true);
    console.log('[qa-slack-attention] changed and restored star/mute facts acquired without messages');
  } finally {
    // Keep this explicitly owned profile for a failed human checkpoint or forensic resume.
    console.log(`[qa-slack-attention] owned profile preserved: ${profile}`);
  }
});
