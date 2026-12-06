/** Opt-in live measurement. Run only through the shared dev bundle; aggregate results only. */
import Database from 'better-sqlite3';
import { setSourceEnabled, getSourceConnection } from '../src/db/source/sourceAccounts';
import { downloadGmailFiles } from '../src/main/storage/gmailFileStore';
import { app, safeStorage } from 'electron';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { writeFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { loadTokens } from '../src/connectors/gmail/auth';
import { GogGmailClient } from '../src/connectors/gmail/gog-client';
import { mapGmailSource } from '../src/connectors/gmail/source-mapper';
import { resolveDotenvFile } from '../src/main/dotenv';
process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const arg = (name: string) => process.argv.find((a) => a.startsWith(name + '='))?.slice(name.length + 1);
const profile = arg('--qa-profile'),
  helper = arg('--qa-helper'),
  result = arg('--qa-result');
if (!profile?.startsWith(join(tmpdir(), 'brief-gmail-source-live-')) || !helper || !result?.startsWith(tmpdir()))
  throw Error('Explicit temporary QA paths required');
void app.whenReady().then(async () => {
  let stage = 'credentials';
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-file-live-'));
  try {
    const env = resolveDotenvFile(resolve('.'));
    if (env) process.loadEnvFile(env.path);
    if (!safeStorage.isEncryptionAvailable()) throw Error('cipher unavailable');
    const tokens = loadTokens(join(profile, 'connector-state'), {
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    });
    if (!tokens) throw Error('test credentials unavailable');
    const clientId = process.env.BRIEF_GMAIL_OAUTH_CLIENT_ID,
      clientSecret = process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw Error('OAuth client unavailable');
    const signal = AbortSignal.timeout(180000);
    const client = new GogGmailClient({
      binaryPath: helper,
      gogHome: dir,
      credentials: { clientId, clientSecret },
      tokens,
      signal,
    });
    if (arg('--qa-pending-files') === '1') {
      stage = 'pending-files';
      const db = new Database(join(profile, 'brief.db'));
      db.pragma('busy_timeout = 5000');
      try {
        const account = db
          .prepare(
            "SELECT c.account_id,c.generation FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='gmail'",
          )
          .get() as { account_id: string; generation: number } | undefined;
        if (!account) throw Error('No test account');
        setSourceEnabled(db, account.account_id, true);
        account.generation = getSourceConnection(db, account.account_id).generation;
        try {
          await downloadGmailFiles(
            db,
            join(profile, 'source-files', 'gmail'),
            account.account_id,
            account.generation,
            client,
            signal,
          );
        } finally {
          setSourceEnabled(db, account.account_id, false);
        }
        const counts = db.prepare('SELECT state,count(*) count FROM gmail_attachment_downloads GROUP BY state').all();
        writeFileSync(result, JSON.stringify({ pendingFileVerification: counts }), { mode: 0o600 });
      } finally {
        db.close();
      }
      return;
    }
    stage = 'list';
    const page = await client.listSourceMessages('has:attachment larger:10M -in:spam -in:trash');
    let measured = false;
    for (const id of page.ids.slice(0, 3)) {
      stage = 'raw';
      const message = mapGmailSource(await client.getSourceMessage(id), { workDomains: [] });
      const attachment = message.attachments
        .filter((a) => a.attachmentId && (a.size ?? 0) >= 5 * 1024 * 1024)
        .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];
      if (!attachment?.attachmentId) continue;
      const file = join(dir, 'download');
      const start = performance.now();
      stage = 'download';
      await client.downloadSourceAttachment(id, attachment.attachmentId, file);
      const bytes = statSync(file).size;
      if (attachment.size !== null && bytes !== attachment.size) throw Error('size mismatch');
      writeFileSync(
        result,
        JSON.stringify({
          downloadedBytes: bytes,
          elapsedMs: Math.round(performance.now() - start),
          declaredSizeMatches: true,
          helper: 'pinned gog v0.40.0',
        }),
        { mode: 0o600 },
      );
      measured = true;
      break;
    }
    if (!measured) throw Error('No representative attachment found in bounded sample');
  } catch (error) {
    writeFileSync(
      result,
      JSON.stringify({ failed: true, stage, errorType: error instanceof Error ? error.name : 'unknown' }),
      { mode: 0o600 },
    );
    process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
});
