/** Dedicated read-only native acquisition probe; never imported by the product. */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { open } from '../../db';
import { runAppleMailSource } from '../../main/appleMailSourceDriver';
import { downloadAppleMailFiles } from '../../main/storage/appleMailFileStore';
import { appleMailAccounts } from '../../db/apple/appleMailAccounts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { verifyRun, type RunManifest } from './run';
process.parentPort!.on('message', async (event: { data: { id: number; manifest: string } }) => {
  const { id, manifest } = event.data;
  const run = JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest;
  verifyRun(run);
  const db = open(join(run.root, 'apple-real.db'));
  const indexPath = join(homedir(), 'Library/Mail/V10/MailData/Envelope Index');
  const filesRoot = join(run.root, 'source-files');
  let selected = 0;
  const controller = new AbortController();
  try {
    try {
      await runAppleMailSource(db, {
        indexPath,
        activate: true,
        controlGeneration: 0,
        days: 365,
        workDomains: [],
        filesRoot,
        signal: controller.signal,
        afterAccept: async (e) => {
          if (e.type === 'batch') selected += e.mutations.filter((m) => m.type === 'upsert').length;
          if (selected >= 10) {
            controller.abort();
            throw new Error('sample-complete');
          }
        },
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'sample-complete') throw error;
    }
    for (const account of appleMailAccounts(db))
      await downloadAppleMailFiles(
        db,
        filesRoot,
        account.id,
        getSourceConnection(db, account.id).generation,
        dirname(dirname(indexPath)),
        new AbortController().signal,
      );
    const files = db
      .prepare('SELECT state,COUNT(*) count,SUM(byte_count) bytes FROM apple_mail_attachment_downloads GROUP BY state')
      .all();
    const report = {
      status: selected ? 'pass' : 'unavailable',
      evidence: 'real-apple-mail-readonly-bounded-source-driver',
      selectedMessages: selected,
      fileJobs: files,
      selection: 'first ten eligible source records within 365 days',
      normalizedBodyHydration: 'not-run-bounded-enumeration',
      sourceWrites: false,
    };
    writeFileSync(join(run.root, 'apple-real.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    process.parentPort!.postMessage({ id, report });
  } catch (error) {
    writeFileSync(join(run.root, 'error-private.txt'), String(error), { mode: 0o600 });
    const code = (error as NodeJS.ErrnoException).code;
    const report = {
      status: 'unavailable',
      reason:
        code === 'EACCES' || code === 'EPERM'
          ? 'mail-permission-denied'
          : code === 'ENOENT'
            ? 'mail-store-unavailable'
            : 'native-probe-error',
      selectedMessages: selected,
    };
    writeFileSync(join(run.root, 'apple-real.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    process.parentPort!.postMessage({ id, report });
  } finally {
    db.close();
  }
});
