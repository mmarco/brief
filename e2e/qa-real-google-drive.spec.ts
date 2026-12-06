/**
 * Opt-in real Google Drive acceptance. Requires the repository's configured
 * desktop OAuth client, Drive API, drive.readonly consent, and a person to pick
 * two different Google accounts in the browser. Set BRIEF_GOOGLE_DRIVE_QA=1
 * and BRIEF_GOOGLE_DRIVE_BODY_QUERY to a distinctive phrase that exists inside
 * a file but not its name or description. A shared file and shared drive in
 * either account make the corpus checks meaningful. During the test, rename
 * one file containing that phrase when prompted. This test only uses a new
 * temporary Brief profile; it never opens or migrates the person's Brief data.
 * The Search page must show the online-only match as a Content row, with the
 * "Drive matches come from Google" line and no separate section.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import type { ConnectorState } from '../src/shared/web/types';
import type { InspectionSummary, InspectionPage, GoogleDriveDetail } from '../src/shared/web/sourceInspection';
import type { DriveOnlineSearchResult } from '../src/shared/web/googleDriveSearch';
import type { DrivePreview } from '../src/shared/web/googleDrivePreview';
import type { SearchResults } from '../src/shared/web/types';

interface Brief {
  connectConnector(source: string, options?: { accountKey?: string }): Promise<ConnectorState>;
  disconnectConnector(
    source: string,
    options: { retention: 'keep' | 'delete'; accountId: string },
  ): Promise<ConnectorState>;
  inspectionSummaries(): Promise<InspectionSummary[]>;
  listInspectedContent(request: { source: 'google-drive'; accountId: string; limit: number }): Promise<InspectionPage>;
  inspectContent(id: string): Promise<GoogleDriveDetail | null>;
  onlineDriveSearch(query: string): Promise<DriveOnlineSearchResult>;
  resolveDriveHit(accountId: string, fileId: string, requestId: string): Promise<string | null>;
  search(query: string): Promise<SearchResults>;
  drivePreview(id: string): Promise<DrivePreview>;
  releaseDrivePreview(grantId: string): Promise<void>;
  listConnectorStatus(): Promise<ConnectorState[]>;
}
const api = (page: Page) => page.evaluate(() => (window as unknown as { brief: Brief }).brief.inspectionSummaries());

test('real Drive: newly shared drive and file are indexed as metadata', async () => {
  test.skip(
    process.env.BRIEF_GOOGLE_DRIVE_SHARED_QA !== '1' || !process.env.BRIEF_GOOGLE_DRIVE_SHARED_EMAIL,
    'set BRIEF_GOOGLE_DRIVE_SHARED_QA=1 and BRIEF_GOOGLE_DRIVE_SHARED_EMAIL for an isolated shared-drive check',
  );
  test.setTimeout(15 * 60_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-qa-shared-drive-'));
  let app = await launchServices(dir, {});
  let database: InstanceType<typeof Database> | undefined;
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief));
    console.log('[qa-real-google-drive] Complete Drive read-only consent for the account with the newly shared drive.');
    const connected = await page.evaluate(() =>
      (window as unknown as { brief: Brief }).brief.connectConnector('google-drive'),
    );
    expect(connected.error ?? '').toBe('');
    const email = process.env.BRIEF_GOOGLE_DRIVE_SHARED_EMAIL!.toLowerCase();
    await expect
      .poll(
        async () => {
          const summaries = (await api(page)).filter(
            (s) => s.source === 'google-drive' && s.accountId && s.phase === 'complete',
          );
          return summaries.length;
        },
        { timeout: 10 * 60_000, intervals: [2000] },
      )
      .toBe(1);
    database = new Database(join(dir, 'brief.db'), { readonly: true });
    const account = database.prepare("SELECT id,account_key FROM source_accounts WHERE source='google-drive'").get() as
      { id: string; account_key: string } | undefined;
    expect(account?.account_key.toLowerCase()).toBe(email);
    const sharedDrives = (
      database
        .prepare(
          "SELECT count(*) n FROM source_checkpoints WHERE account_id=? AND stream_id LIKE 'google-drive-v1:%' AND stream_id!='google-drive-v1:user'",
        )
        .get(account!.id) as { n: number }
    ).n;
    const sharedFiles = (
      database
        .prepare(
          `SELECT count(*) n FROM google_drive_files f WHERE f.account_id=?
   AND json_array_length(f.owner_emails_json)>0 AND NOT EXISTS
   (SELECT 1 FROM json_each(f.owner_emails_json) e WHERE lower(e.value)=?)`,
        )
        .get(account!.id, email) as { n: number }
    ).n;
    console.log(
      `[qa-real-google-drive] Shared corpus: ${sharedDrives} shared-drive streams; ${sharedFiles} files owned by another account.`,
    );
    expect(sharedDrives, 'the account must have an accessible Google Shared drive').toBeGreaterThan(0);
    expect(sharedFiles, 'the account must have an accessible shared file').toBeGreaterThan(0);
  } finally {
    await app.close();
    database?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real Drive: two accounts, metadata, online-only match, preview fallback and Disconnect', async () => {
  test.skip(
    process.env.BRIEF_GOOGLE_DRIVE_QA !== '1' || !process.env.BRIEF_GOOGLE_DRIVE_BODY_QUERY,
    'set BRIEF_GOOGLE_DRIVE_QA=1 and BRIEF_GOOGLE_DRIVE_BODY_QUERY with an isolated OAuth setup',
  );
  test.setTimeout(35 * 60_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-qa-drive-'));
  let app = await launchServices(dir, {});
  let database: InstanceType<typeof Database> | undefined;
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief));
    for (let n = 0; n < 2; n++) {
      let connected: ConnectorState | null = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        console.log(
          `[qa-real-google-drive] Complete Drive consent for ${n === 0 ? 'the first' : 'a DIFFERENT second'} account in the browser (attempt ${attempt}). Select the Drive read-only permission before continuing.`,
        );
        connected = await page.evaluate(() =>
          (window as unknown as { brief: Brief }).brief.connectConnector('google-drive'),
        );
        if (!connected.error) break;
        if (!/no_scopes_granted|Sign-in timed out/.test(connected.error) || attempt === 3) break;
        console.log(
          `[qa-real-google-drive] Consent did not include Drive access (${connected.error}); opening a fresh prompt.`,
        );
      }
      expect(connected?.error ?? '').toBe('');
    }
    await expect
      .poll(
        async () =>
          (await api(page)).filter((s) => s.source === 'google-drive' && s.accountId && s.phase === 'complete').length,
        { timeout: 10 * 60_000, intervals: [2000] },
      )
      .toBe(2);
    const summaries = (await api(page)).filter((s) => s.source === 'google-drive' && s.accountId);
    expect(summaries).toHaveLength(2);
    expect(new Set(summaries.map((s) => s.accountId)).size).toBe(2);
    expect(summaries.every((s) => s.count > 0)).toBe(true);
    database = new Database(join(dir, 'brief.db'), { readonly: true });
    const shared = (
      database
        .prepare(
          `SELECT count(*) n FROM google_drive_files f JOIN source_accounts a ON a.id=f.account_id
   WHERE json_array_length(f.owner_emails_json)>0 AND NOT EXISTS
   (SELECT 1 FROM json_each(f.owner_emails_json) e WHERE lower(e.value)=a.account_key)`,
        )
        .get() as { n: number }
    ).n;
    const sharedDrives = (
      database
        .prepare(
          "SELECT count(*) n FROM source_checkpoints WHERE stream_id LIKE 'google-drive-v1:%' AND stream_id!='google-drive-v1:user'",
        )
        .get() as { n: number }
    ).n;
    console.log(
      `[qa-real-google-drive] Corpus: ${shared} files owned by someone else; ${sharedDrives} shared-drive streams.`,
    );
    const first = summaries[0]!;
    const listed = await page.evaluate(
      (id) =>
        (window as unknown as { brief: Brief }).brief.listInspectedContent({
          source: 'google-drive',
          accountId: id,
          limit: 20,
        }),
      first.accountId!,
    );
    expect(listed.rows.length).toBeGreaterThan(0);
    const detail = await page.evaluate(
      (id) => (window as unknown as { brief: Brief }).brief.inspectContent(id),
      listed.rows[0]!.id,
    );
    expect(detail?.source).toBe('google-drive');
    expect(detail?.bodyMd).toBeNull();
    expect(detail?.bodyStatus).toBe('not-downloaded');
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, detail!.id);
    const reader = page.locator('.drive-detail');
    await expect(reader).toBeVisible();
    await expect(reader.getByRole('heading', { name: detail!.title ?? 'Untitled file' })).toBeVisible();
    await expect(reader.locator('.drive-detail__metadata')).toContainText('Owner');
    await expect(
      reader.getByRole('region', { name: 'Drive preview' }).getByRole('heading', { name: 'Preview' }),
    ).toBeVisible();
    await expect(reader).toContainText('The document stays in Google Drive');
    await expect(reader).toContainText('on demand');
    await expect(reader.getByRole('button', { name: 'Open in Google Drive' })).toBeVisible();
    await expect(reader.getByRole('button', { name: /Download/ })).toHaveCount(0);
    const preview = await page.evaluate(
      (id) => (window as unknown as { brief: Brief }).brief.drivePreview(id),
      detail!.id,
    );
    expect(['image', 'cells', 'unavailable']).toContain(preview.kind);
    if (preview.kind !== 'unavailable')
      await page.evaluate(
        (id) => (window as unknown as { brief: Brief }).brief.releaseDrivePreview(id),
        preview.grantId,
      );
    const online = await page.evaluate(
      (query) => (window as unknown as { brief: Brief }).brief.onlineDriveSearch(query),
      process.env.BRIEF_GOOGLE_DRIVE_BODY_QUERY!,
    );
    expect(['ok', 'partial']).toContain(online.status);
    expect(online.hits.length).toBeGreaterThan(0);
    const local = await page.evaluate(
      (query) => (window as unknown as { brief: Brief }).brief.search(query),
      process.env.BRIEF_GOOGLE_DRIVE_BODY_QUERY!,
    );
    const localDriveIds = new Set(
      (local.sourceHits ?? []).filter((hit) => hit.source === 'google-drive').map((hit) => hit.recordId),
    );
    const firstHit = online.hits.find((hit) => !hit.recordId || !localDriveIds.has(hit.recordId));
    expect(firstHit, 'at least one file must match in Google without matching local metadata Search').toBeDefined();
    if (!firstHit) throw new Error('no online-only Drive file matched the supplied phrase');
    // On the Search page that match is a Content row, with no separate section (search-ask-together).
    await page.evaluate((q) => {
      location.hash = `/search?q=${encodeURIComponent(q)}`;
    }, process.env.BRIEF_GOOGLE_DRIVE_BODY_QUERY!);
    const onlineRow = page.locator('.search-panel--full [data-testid="search-online-drive"]').first();
    await expect(onlineRow).toBeVisible({ timeout: 30_000 });
    await expect(onlineRow).toContainText('Matched inside the file · no preview');
    await expect(page.getByText('Online Google Drive matches')).toHaveCount(0);
    await expect(page.getByTestId('search-drive-line').first()).toContainText('Drive matches come from Google');
    const resolved =
      firstHit.recordId ??
      (await page.evaluate(
        ({ accountId, fileId, requestId }) =>
          (window as unknown as { brief: Brief }).brief.resolveDriveHit(accountId, fileId, requestId),
        { accountId: firstHit.accountId, fileId: firstHit.fileId, requestId: randomUUID() },
      ));
    expect(resolved).toBeTruthy();
    expect(
      (await page.evaluate((id) => (window as unknown as { brief: Brief }).brief.inspectContent(id), resolved!))
        ?.source,
    ).toBe('google-drive');
    const before = new Map(
      online.hits.flatMap((hit) => {
        const row = database!
          .prepare('SELECT title FROM google_drive_files WHERE file_id=? AND account_id=?')
          .get(hit.fileId, hit.accountId) as { title: string } | undefined;
        return row ? [[hit.fileId, { accountId: hit.accountId, title: row.title }] as const] : [];
      }),
    );
    const keys = database
      .prepare("SELECT id,account_key FROM source_accounts WHERE source='google-drive'")
      .all() as Array<{ id: string; account_key: string }>;
    console.log(
      `[qa-real-google-drive] Rename ONE of these matching files now: ${[...before.values()].map((x) => x.title).join(' | ')}. Waiting up to ten minutes for metadata catch-up.`,
    );
    const until = Date.now() + 10 * 60_000;
    let changed = false;
    while (Date.now() < until && !changed) {
      for (const account of keys)
        await page.evaluate(
          (k) => (window as unknown as { brief: Brief }).brief.connectConnector('google-drive', { accountKey: k }),
          account.account_key,
        );
      await new Promise((resolve) => setTimeout(resolve, 5000));
      for (const [id, prior] of before) {
        const current = database
          .prepare('SELECT title FROM google_drive_files WHERE file_id=? AND account_id=?')
          .get(id, prior.accountId) as { title: string } | undefined;
        if (current && current.title !== prior.title) changed = true;
      }
    }
    expect(changed).toBe(true);
    expect(shared, 'at least one file owned by another account must be imported').toBeGreaterThan(0);
    if (!sharedDrives)
      console.warn(
        '[qa-real-google-drive] No shared-drive corpus is accessible to these accounts; live shared-drive coverage remains unverified.',
      );
    const disconnected = await page.evaluate(
      (id) =>
        (window as unknown as { brief: Brief }).brief.disconnectConnector('google-drive', {
          retention: 'keep',
          accountId: id,
        }),
      first.accountId!,
    );
    expect(disconnected.status).toBe('connected'); // the second account remains connected
    const retained = (await api(page)).find((s) => s.accountId === first.accountId && s.source === 'google-drive');
    expect(retained?.enabled).toBe(false);
    expect(retained?.count).toBe(first.count);
  } finally {
    await app.close();
    database?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
