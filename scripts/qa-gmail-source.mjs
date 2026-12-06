/** Bounded, opt-in read-only live smoke; private isolated profile, aggregate output only. */
import { launchServices } from '../e2e/helpers/launchServices.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
if (process.env.BRIEF_GMAIL_SOURCE_QA !== '1')
  throw new Error('Set BRIEF_GMAIL_SOURCE_QA=1 for human-consented live QA');
const resumeDir = process.env.BRIEF_GMAIL_SOURCE_QA_PROFILE;
if (resumeDir && !resumeDir.startsWith(join(tmpdir(), 'brief-gmail-source-live-')))
  throw new Error('QA resume requires a test-created temporary profile');
const dir = resumeDir ?? mkdtempSync(join(tmpdir(), 'brief-gmail-source-live-'));
let completed = false;
let app;
const launch = () =>
  launchServices(dir, {
    BRIEF_NOTESTORE_PATH: join(dir, 'absent-notes'),
    BRIEF_GMAIL_FIXTURE: '',
    BRIEF_GMAIL_OAUTH_TIMEOUT_MS: '600000',
  });
try {
  app = await launch();
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  if (!resumeDir) {
    console.log('GMAIL_QA_CONSENT: Complete the read-only Google sign-in opened by Brief.');
    const state = await page.evaluate(() => window.brief.connectConnector('gmail', { backfillDays: 90 }));
    if (state.status !== 'connected') throw new Error('Gmail sign-in did not complete: ' + state.status);
  }
  const deadline = Date.now() + 600000;
  let summary;
  if (process.env.BRIEF_GMAIL_SOURCE_QA_VERIFY !== '1') {
    do {
      summary = await page.evaluate(async () =>
        (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail'),
      );
      if (summary?.phase === 'complete') break;
      await new Promise((r) => setTimeout(r, 1000));
    } while (Date.now() < deadline);
    await page.evaluate(() => window.brief.cancelConnect('gmail'));
  } else
    summary = await page.evaluate(async () =>
      (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail'),
    );
  const db = new Database(join(dir, 'brief.db'), { readonly: true });
  const counts = {
    messages: db.prepare('SELECT count(*) n FROM gmail_messages').get().n,
    headers: db.prepare('SELECT count(*) n FROM gmail_message_headers').get().n,
    roles: db.prepare('SELECT count(DISTINCT role) n FROM gmail_message_participants').get().n,
    labels: db.prepare('SELECT count(*) n FROM gmail_message_labels').get().n,
    attachments: db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='downloaded'").get().n,
    largestDownloadedBytes: db
      .prepare("SELECT coalesce(max(byte_count),0) n FROM gmail_attachment_downloads WHERE state='downloaded'")
      .get().n,
    bodies: db.prepare("SELECT count(*) n FROM gmail_messages WHERE body_status='ok'").get().n,
    legacy: db.prepare("SELECT count(*) n FROM content WHERE source='gmail'").get().n,
  };
  const fileRows = db
    .prepare(
      "SELECT DISTINCT a.record_id FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id WHERE d.state='downloaded'",
    )
    .all();
  const accountId = summary.accountId;
  const first = await page.evaluate(
    (accountId) => window.brief.listInspectedContent({ source: 'gmail', accountId, limit: 25 }),
    accountId,
  );
  const second = await page.evaluate(
    ({ accountId, cursor }) => window.brief.listInspectedContent({ source: 'gmail', accountId, cursor, limit: 25 }),
    { accountId, cursor: first.nextCursor },
  );
  if (
    !first.nextCursor ||
    !second.rows.length ||
    new Set([...first.rows, ...second.rows].map((r) => r.id)).size !== first.rows.length + second.rows.length
  )
    throw new Error('Live pagination failed');
  let detailsCompared = 0;
  for (const id of new Set([
    ...first.rows.slice(0, 3).map((r) => r.id),
    ...second.rows.slice(0, 2).map((r) => r.id),
    ...fileRows.map((r) => r.record_id),
  ])) {
    const detail = await page.evaluate((id) => window.brief.inspectContent(id), id);
    const stored = db.prepare('SELECT normalized_body,normalized_title FROM gmail_messages WHERE record_id=?').get(id);
    const roles = db.prepare('SELECT count(*) n FROM gmail_message_participants WHERE record_id=?').get(id).n;
    const labels = db.prepare('SELECT count(*) n FROM gmail_message_labels WHERE record_id=?').get(id).n;
    if (
      !detail ||
      detail.bodyMd !== stored.normalized_body ||
      detail.title !== stored.normalized_title ||
      detail.participants.length !== roles ||
      detail.labels.length !== labels ||
      detail.attachments.some((a) => a.state === 'missing')
    )
      throw new Error('Live detail/source mismatch');
    detailsCompared++;
  }
  db.close();
  console.log(
    JSON.stringify({
      paginatedRows: first.rows.length + second.rows.length,
      detailsCompared,
      attachmentMessagesVerified: fileRows.length,
    }),
  );
  if (counts.messages === 0 || counts.legacy !== 0) throw new Error('Live source-storage smoke failed');
  console.log(
    JSON.stringify({ liveSourceSmoke: counts, completed: summary?.phase === 'complete', boundedSeconds: 600 }),
  );
  const ids = await page.evaluate(async () => {
    const summary = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail');
    return (
      await window.brief.listInspectedContent({ source: 'gmail', accountId: summary.accountId, limit: 2 })
    ).rows.map((r) => r.id);
  });
  const inspected = await page.evaluate(async (ids) => {
    for (const id of ids) if (!(await window.brief.inspectContent(id))) return false;
    return true;
  }, ids);
  if (!inspected) throw new Error('Live detail unavailable');
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  const retained = await page.evaluate(
    async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
  );
  console.log(JSON.stringify({ restartRetained: retained, detailVerified: inspected }));
  if (retained !== counts.messages) throw new Error('Restart changed retained source count');
  completed = true;
} finally {
  await app?.close();
  // Only this test-created profile is removed; no Google revocation or real-profile reset.
  if (completed) rmSync(dir, { recursive: true, force: true });
  else console.log('GMAIL_QA: preserving private temporary profile for a diagnostic retry');
}
