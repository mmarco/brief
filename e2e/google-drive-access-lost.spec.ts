/**
 * Access lost for a Drive file (complete-uat-ws05-search-drive task 2.7, REV-28) on an owned, seeded profile: two
 * test-only Drive metadata records with a retained acquired version each are indexed, then one is put in
 * the state the Drive connector's confirmed `access-lost` leaves it (registry tombstoned, lifecycle Access lost on its
 * retained version). Search no longer returns it while its sibling stays; its Content detail still opens, labelled
 * Access lost; Delete from Brief still offers to purge it. No Google credential, network or model request.
 */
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

const T = 1790697600000;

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
      "INSERT INTO google_drive_account_state(account_id,next_corpus_index,last_success_at,last_error) VALUES('drive-account',0,?,NULL)",
    ).run(T);
    const record =
      db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
   VALUES(?,'drive-account',?,'google-drive',1,'input',1,'payload','live')`);
    const file =
      db.prepare(`INSERT INTO google_drive_files(record_id,account_id,native_key,file_id,title,mime_type,description,
   owner_names_json,owner_emails_json,parent_ids_json,parent_names_json,created_at,modified_at,size,web_view_link,
   provider_revision,owned_by_me,context,timestamp,normalized_title,normalized_body,normalized_preview,normalized_status)
   VALUES(?,'drive-account',?,?,?,'application/vnd.google-apps.document',?,'["Owner"]','["owner@example.com"]','[]','[]',
   ?,?,NULL,?,'7',0,'ambiguous',?,?,'',?,'not-downloaded')`);
    const version = db.prepare(`INSERT INTO source_record_versions(id,record_id,account_id,source,native_key,seq,
      source_revision,provenance,codec_version,content_digest,value_json,captured_at)
      VALUES(?,?,'drive-account','google-drive',?,1,1,'acquired',1,?,?,?)`);
    const lifecycle = db.prepare(`INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,
      current_version_id,purge_state,updated_at) VALUES(?,'google-drive','drive-account','current',0,?,'none',?)`);
    db.transaction(() => {
      for (const [id, title] of [
        ['drive-lost', 'Shared zeppelin roadmap'],
        ['drive-kept', 'Own zeppelin budget'],
      ] as const) {
        record.run(id, id);
        file.run(id, id, id, title, 'Planning notes', T, T, `https://drive.google.com/open?id=${id}`, T, title, '');
        // The retained acquired version ingestion would have captured (test-only stand-in for its value).
        version.run(`v-${id}`, id, id, `digest-${id}`, JSON.stringify({ payload: { title } }), T);
        lifecycle.run(id, `v-${id}`, T);
      }
    })();
  } finally {
    db.close();
  }
}

/** The state a confirmed `access-lost` leaves (src/db/source/sourceRepositoryHelpers.ts, sourceLifecycle.ts). */
function loseAccess(path: string, recordId: string): void {
  const db = new Database(path);
  try {
    const version = db
      .prepare('SELECT id FROM source_record_versions WHERE record_id=? ORDER BY seq DESC LIMIT 1')
      .pluck()
      .get(recordId) as string | undefined;
    if (!version) throw new Error('no retained version');
    db.transaction(() => {
      db.prepare(
        "UPDATE source_records SET state='deleted',revision=revision+1,input_hash='',payload_hash='',normalization_version=0 WHERE id=?",
      ).run(recordId);
      db.prepare(
        `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,current_version_id,deletion_reason,
          observed_at,purge_state,updated_at) VALUES(?,'google-drive','drive-account','access-lost',1,?,'drive-access-lost',?,'none',?)
         ON CONFLICT(record_id) DO UPDATE SET state='access-lost',epoch=epoch+1,current_version_id=excluded.current_version_id,
           deletion_reason='drive-access-lost',observed_at=excluded.observed_at,updated_at=excluded.updated_at`,
      ).run(recordId, version, T + 1, T + 1);
    })();
  } finally {
    db.close();
  }
}

// Value: protects=a Drive file no longer shared leaves Search but stays openable and purgeable (REV-28); fails_when=eligibility admits access-lost or Content detail refuses it; why_new=REV-28; seam=seeded lifecycle state
test('Drive Access lost: out of Search, still openable and purgeable', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-drive-access-lost-e2e-'));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(dir);
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await app.close();
    app = undefined;
    seed(join(dir, 'brief.db'));

    // Search finds both.
    app = await launch(dir);
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.evaluate(() => window.brief.sourceSearchRebuild());
    const driveHits = () =>
      page.evaluate(async () =>
        ((await window.brief.search('zeppelin', { group: 'drive' })).sourceHits ?? []).map((h) => h.recordId).sort(),
      );
    await expect.poll(driveHits, { timeout: 30_000 }).toEqual(['drive-kept', 'drive-lost']);
    await app.close();
    app = undefined;

    loseAccess(join(dir, 'brief.db'), 'drive-lost');
    app = await launch(dir);
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));

    // Out of new Search at once (eligibility), the sibling unaffected.
    await expect.poll(driveHits, { timeout: 30_000 }).toEqual(['drive-kept']);
    // Its Content detail still opens, labelled Access lost.
    const detail = await page.evaluate(() => window.brief.inspectContent('drive-lost'));
    expect(detail?.sourceStatus).toMatchObject({ state: 'access-lost', reason: 'drive-access-lost' });
    await page.evaluate(() => {
      location.hash = '/content/drive-lost';
    });
    const note = page.getByTestId('source-status-note');
    await expect(note).toContainText('Access lost');
    await expect(note).toContainText('No longer shared with you');
    // Delete from Brief still offers to purge it.
    const preview = await page.evaluate(() => window.brief.sourceRecordDeletePreview({ recordId: 'drive-lost' }));
    expect(preview).toMatchObject({ recordId: 'drive-lost', source: 'google-drive' });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
