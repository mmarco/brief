/** Test-only committed Drive metadata in an isolated Brief profile; no Google credential or file body. */
import { openContent } from './helpers/settings';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

/** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
const launch = (dir: string) =>
  process.platform === 'win32'
    ? launchServices(dir, {})
    : electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: { ...process.env },
        timeout: 30_000,
      });

function seed(path: string): void {
  const db = new Database(path);
  try {
    db.pragma('foreign_keys=ON');
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('drive-account','google-drive','drive@example.com','Drive test')",
    ).run();
    db.prepare(
      "INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id,phase,last_sequence) VALUES('drive-account',0,1,'op','idle',0)",
    ).run();
    db.prepare(
      "INSERT INTO google_drive_account_state(account_id,next_corpus_index,last_success_at,last_error) VALUES('drive-account',0,1790697600000,NULL)",
    ).run();
    const record =
      db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
   VALUES(?,'drive-account',?,'google-drive',1,'input',1,'payload','live')`);
    const file =
      db.prepare(`INSERT INTO google_drive_files(record_id,account_id,native_key,file_id,title,mime_type,description,
   owner_names_json,owner_emails_json,parent_ids_json,parent_names_json,created_at,modified_at,size,web_view_link,
   provider_revision,context,timestamp,normalized_title,normalized_body,normalized_preview,normalized_status)
   VALUES(?,'drive-account',?,?,?,'application/vnd.google-apps.document',?,'["Owner"]','["owner@example.com"]','[]','[]',?,?,?,?,'7','ambiguous',?,?, '',?,'not-downloaded')`);
    db.transaction(() => {
      for (let n = 0; n < 65; n++) {
        const id = `drive-${String(n).padStart(2, '0')}`,
          title = n === 64 ? 'Quarterly zeppelin roadmap' : `Drive item ${n}`;
        const description = n === 64 ? 'Shared planning notes' : null;
        record.run(id, id);
        file.run(
          id,
          id,
          id,
          title,
          description,
          1790697600000,
          1790697600000 + n,
          null,
          n === 64 ? 'https://evil.example/file' : `https://drive.google.com/open?id=${id}`,
          1790697600000 + n,
          title,
          description ?? '',
        );
      }
    })(); // No file bytes or body text enter the database.
  } finally {
    db.close();
  }
}

// Value: protects=Search opens a retained Drive metadata hit in Content detail; fails_when=the Search row loses its Content route or Drive detail binding; why_new=existing E2E reaches Drive detail only through Content browsing; seam=none
test('Drive Content pages retained metadata and refuses an unsafe stored link', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-drive-metadata-e2e-'));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(dir);
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await app.close();
    app = undefined;
    seed(join(dir, 'brief.db'));
    app = await launch(dir);
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    const summary = (await page.evaluate(() => window.brief.inspectionSummaries())).find(
      (s) => s.source === 'google-drive' && s.accountId === 'drive-account',
    );
    expect(summary).toMatchObject({ count: 65, enabled: false, phase: 'retained' });
    await openContent(page);
    await page.getByRole('tab', { name: /^Google Drive/ }).click();
    await expect(page.getByText('65 stored items')).toBeVisible();
    await expect(page.locator('.content-browser__row')).toHaveCount(50);
    const first = await page.evaluate(() =>
      window.brief.listInspectedContent({ source: 'google-drive', accountId: 'drive-account', limit: 50 }),
    );
    expect(first.nextCursor).toBeTruthy();
    const second = await page.evaluate(
      (cursor) =>
        window.brief.listInspectedContent({ source: 'google-drive', accountId: 'drive-account', limit: 50, cursor }),
      first.nextCursor!,
    );
    expect(second.rows).toHaveLength(15);
    await page.evaluate(() => window.brief.sourceSearchRebuild());
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() => window.brief.sourceSearch({ query: 'zeppelin', mode: 'lexical', k: 20 }))
          ).hits.some((hit) => hit.source === 'google-drive' && hit.recordId === 'drive-64'),
        { timeout: 30_000 },
      )
      .toBe(true);
    await page.evaluate(() => {
      location.hash = '/search?q=zeppelin';
    });
    const searchHit = page.locator('.search-panel--full .search-row[data-source="google-drive"]');
    await expect(searchHit).toContainText('Quarterly zeppelin roadmap');
    await searchHit.click();
    await expect(page.getByRole('heading', { name: 'Quarterly zeppelin roadmap' })).toBeVisible();
    const detail = await page.evaluate(() => window.brief.inspectContent('drive-64'));
    expect(detail?.source).toBe('google-drive');
    if (detail?.source !== 'google-drive') throw new Error('missing Drive detail');
    expect(detail.bodyMd).toBeNull();
    expect(detail.webViewLink).toMatch(/^https:\/\/drive\.google\.com\/open\?id=/);
    expect(await page.evaluate(() => window.brief.openDriveFile('drive-64'))).toBe(false);
    await expect(page.getByText('The document stays in Google Drive.')).toBeVisible();
    await expect(page.getByText(/Reconnect Google Drive to preview/)).toBeVisible();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
