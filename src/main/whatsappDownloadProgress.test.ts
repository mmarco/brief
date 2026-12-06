/**
 * WhatsApp downloads and the no-progress watcher: wacli writes
 * `<staging>/.wacli-download-*`, renames it to `<staging>/media`, and Brief
 * moves that to the temp path, so a long download that keeps growing in
 * staging must not read as stalled, and one that stops growing must. The
 * watcher's clock and poll timer are injected; the files are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { open, type Db } from '../db';
import { activateWhatsapp, createPairingStore } from '../db/whatsapp/whatsappAccounts';
import { WACLI_COMMANDS, WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS, WacliClient } from '../connectors/whatsapp/wacli-client';
import { fakeWacli } from '../connectors/whatsapp/test-fixtures';
import { runWhatsappSpec, type WhatsappSourceSpec } from './whatsappSourceDriver';
import { downloadWhatsappFiles, WHATSAPP_DOWNLOAD_IDLE_MS, whatsappDownloadSize } from './storage/whatsappFileStore';

const NOW = Date.UTC(2026, 8, 20);
const DAY = 86_400_000;
const MINUTE = 60_000;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 15));

let dir = '';
let db: Db;
let spec: WhatsappSourceSpec;
let clock = 0;
let poll: (() => void) | null = null;
const progress = {
  now: () => clock,
  every: (fn: () => void) => {
    poll = fn;
    return () => {
      poll = null;
    };
  },
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wa-progress-'));
  clock = NOW;
  db = open(join(dir, 'brief.db'));
  const store = createPairingStore(db, NOW);
  const storeDir = join(dir, 'whatsapp', 'stores', store.store_id);
  await new WacliClient({
    binaryPath: 'x',
    storeDir,
    spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1' }).spawnFn,
  }).pair({});
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: NOW - 365 * DAY,
    now: NOW,
  });
  spec = {
    kind: 'whatsapp',
    sourceAccount: account,
    binaryPath: 'x',
    storeDir,
    storeEpoch: store.store_epoch,
    ownJid: '14155552699@s.whatsapp.net',
    backfillDays: 365,
    step: 'messages',
  };
  // Import the fixture's messages, so its recent media waits to download.
  await runWhatsappSpec(db, spec, {
    signal: new AbortController().signal,
    region: 'US',
    filesRoot: join(dir, 'files'),
    spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1' }).spawnFn,
    now: () => NOW,
  });
});
afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

type MediaDownload = (chat: string, id: string, out: string, opts?: { signal?: AbortSignal }) => Promise<void>;
let downloaded = '';
/** One download through a helper the test plays, then the job's outcome. */
async function download(mediaDownload: MediaDownload): Promise<{ state: string; error_code: string | null }> {
  const client = {
    mediaDownload: (chat: string, id: string, out: string, opts?: { signal?: AbortSignal }) => {
      downloaded = id;
      return mediaDownload(chat, id, out, opts);
    },
    mediaRetry: () => Promise.reject(new Error('unexpected media retry')),
  };
  await downloadWhatsappFiles(
    db,
    join(dir, 'files'),
    client,
    spec.sourceAccount.id,
    spec.sourceAccount.generation,
    new AbortController().signal,
    { storeDir: spec.storeDir, maxJobs: 1, now: () => clock, progress },
  );
  return db
    .prepare(
      `SELECT d.state,d.error_code FROM whatsapp_attachment_downloads d JOIN whatsapp_attachments a ON a.id=d.attachment_id
    JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
    )
    .get(downloaded) as { state: string; error_code: string | null };
}
/** The helper is killed when the transfer aborts: it rejects with the abort's reason. */
const aborted = (signal: AbortSignal | undefined): Promise<never> =>
  new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason as Error);
    else signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  });

describe('WhatsApp download progress', () => {
  it('lets a download that keeps growing in its staging file run past the idle limit', async () => {
    const outcome = await download(async (_chat, _id, out) => {
      const stream = join(dirname(out), '.wacli-download-123456');
      for (let minute = 1; minute * MINUTE <= WHATSAPP_DOWNLOAD_IDLE_MS + 2 * MINUTE; minute++) {
        await appendFile(stream, Buffer.alloc(1024, minute));
        clock += MINUTE;
        poll?.();
        await settle();
      }
      await rename(stream, out);
    });
    expect(outcome).toEqual({ state: 'downloaded', error_code: null });
  });

  it('fails a download whose staging file stops growing at the idle limit, not before', async () => {
    const outcome = await download(async (_chat, _id, out, opts) => {
      await writeFile(join(dirname(out), '.wacli-download-123456'), Buffer.alloc(1024));
      poll?.();
      await settle();
      clock += WHATSAPP_DOWNLOAD_IDLE_MS - MINUTE;
      poll?.();
      await settle();
      expect(opts?.signal?.aborted).toBe(false);
      clock += MINUTE;
      await vi.waitFor(() => {
        poll?.();
        expect(opts?.signal?.aborted).toBe(true);
      });
      return aborted(opts?.signal);
    });
    expect(outcome).toEqual({ state: 'failed', error_code: 'download-stalled' });
  });

  it("outlasts wacli's own --timeout, so the helper reports a slow download first", () => {
    const args: readonly string[] = WACLI_COMMANDS.mediaDownload;
    expect(args[args.indexOf('--timeout') + 1]).toBe(`${WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS / MINUTE}m`);
    expect(WHATSAPP_DOWNLOAD_IDLE_MS).toBeGreaterThan(WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS);
  });

  it("measures wacli's stream, then the renamed file, then the moved temp file", async () => {
    const temp = join(dir, 'job.tmp'),
      staging = `${temp}.staging`;
    await expect(whatsappDownloadSize(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(staging);
    await expect(whatsappDownloadSize(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(staging, '.wacli-download-42'), 'abc');
    await expect(whatsappDownloadSize(temp)).resolves.toEqual({ size: 3 });
    await rename(join(staging, '.wacli-download-42'), join(staging, 'media'));
    await expect(whatsappDownloadSize(temp)).resolves.toEqual({ size: 3 });
    await rename(join(staging, 'media'), temp);
    await expect(whatsappDownloadSize(temp)).resolves.toEqual({ size: 3 });
  });
});
