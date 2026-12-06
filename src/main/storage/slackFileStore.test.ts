/**
 * Slack downloads and the no-progress watcher (add-slack-source, D120): the
 * helper streams into `<staging>/file.part`, so a long download that keeps
 * growing there must not read as stalled, and one that stops growing must.
 * The watcher's clock and poll timer are injected; the files are real. A
 * crashed download's staging folder and temp file are gone before the next
 * pass downloads, and a live download's staging is never swept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanupSlackFiles,
  downloadSlackFiles,
  SLACK_DOWNLOAD_IDLE_MS,
  slackDownloadSize,
  slackFileJobs,
} from './slackFileStore';
import { SOURCE_FILE_STAGING_PREFIX } from '../../shared/node/sourceFileName';
import { slackHarness, slackMessage, party, catalogEntry, type SlackHarness } from '../../db/testing/slack';
import type { SlackPace } from '../../connectors/slack/slacrawl-client';
import { getSourceConnection } from '../../db/source/sourceAccounts';

const PACE: SlackPace = { history: 50, files: 20, search: 20, meta: 20 };
const MINUTE = 60_000;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 15));

let dir = '';
let t: SlackHarness;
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
  dir = await mkdtemp(join(tmpdir(), 'brief-slack-files-'));
  clock = Date.now();
  t = slackHarness([catalogEntry('C1', 'channel')]);
  t.send([
    slackMessage({
      conversation: 'C1',
      ts: `${Math.floor(clock / 1000) - 60}.000100`,
      from: party('U1ANA', 'Ana'),
      attachments: [
        {
          key: 'F1',
          name: 'big.mov',
          title: 'Big',
          mimeType: 'video/quicktime',
          size: 1_000_000,
          mode: 'hosted',
          downloadable: true,
          externalUrl: null,
        },
      ],
    }),
  ]);
});
afterEach(async () => {
  t.db.close();
  await rm(dir, { recursive: true, force: true });
});

const download = (
  filesFetch: (
    fileId: string,
    out: string,
    pace: SlackPace,
    opts?: { signal?: AbortSignal },
  ) => Promise<{ size: number; sha256: string }>,
  afterWrite?: () => Promise<void>,
): Promise<void> =>
  downloadSlackFiles(
    t.db,
    join(dir, 'files'),
    { filesFetch },
    t.account,
    getSourceConnection(t.db, t.account).generation,
    new AbortController().signal,
    PACE,
    { now: () => clock, progress, ...(afterWrite ? { hooks: { afterWrite } } : {}) },
  );
const job = (): { state: string; error_code: string | null } =>
  t.db
    .prepare(
      "SELECT d.state,d.error_code FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key='F1'",
    )
    .get() as { state: string; error_code: string | null };
/** The helper is killed when the transfer aborts: it rejects with the abort's reason. */
const aborted = (signal: AbortSignal | undefined): Promise<never> =>
  new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason as Error);
    else signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  });

describe('Slack download progress', () => {
  it('discards automatic bytes when the helper returns a file at the 25 MB cutoff', async () => {
    const afterWrite = vi.fn(async () => undefined);
    await download(async (_id, out) => {
      await writeFile(out, Buffer.alloc(25_000_000));
      return { size: 25_000_000, sha256: 'x' };
    }, afterWrite);
    expect(afterWrite).not.toHaveBeenCalled();
    expect(job().state).not.toBe('downloaded');
    expect(await readdir(join(dir, 'files', t.account))).not.toContain('F1');
  });
  it('lets a download that keeps growing in its staging file run past the idle limit', async () => {
    await download(async (_id, out) => {
      for (let minute = 1; minute <= 8; minute++) {
        await appendFile(`${out}.part`, Buffer.alloc(1024, minute));
        clock += MINUTE;
        poll?.();
        await settle();
      }
      await rename(`${out}.part`, out);
      return { size: 8 * 1024, sha256: 'x' };
    });
    expect(8 * MINUTE).toBeGreaterThan(SLACK_DOWNLOAD_IDLE_MS);
    expect(job()).toEqual({ state: 'downloaded', error_code: null });
  });

  it('fails a download whose staging file stops growing for the idle limit', async () => {
    await download(async (_id, out, _pace, opts) => {
      await writeFile(`${out}.part`, Buffer.alloc(1024));
      poll?.();
      await settle();
      clock += 4 * MINUTE;
      poll?.();
      await settle();
      expect(opts?.signal?.aborted).toBe(false);
      clock += MINUTE;
      await vi.waitFor(() => {
        poll?.();
        expect(opts?.signal?.aborted).toBe(true);
      });
      return aborted(opts?.signal);
    }).catch(() => {});
    expect(job()).toEqual({ state: 'failed', error_code: 'download-stalled' });
  });

  it('measures the stream, then the renamed file, then the moved temp file', async () => {
    const temp = join(dir, 'job.tmp');
    await expect(slackDownloadSize(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(`${temp}.staging`);
    await writeFile(join(`${temp}.staging`, 'file.part'), 'abc');
    await expect(slackDownloadSize(temp)).resolves.toEqual({ size: 3 });
    await rename(join(`${temp}.staging`, 'file.part'), join(`${temp}.staging`, 'file'));
    await expect(slackDownloadSize(temp)).resolves.toEqual({ size: 3 });
    await rename(join(`${temp}.staging`, 'file'), temp);
    await expect(slackDownloadSize(temp)).resolves.toEqual({ size: 3 });
  });
});

describe('Slack download crash cleanup', () => {
  const exists = (path: string): Promise<boolean> =>
    stat(path).then(
      () => true,
      () => false,
    );
  const transfer = (uuid: string): string => `${SOURCE_FILE_STAGING_PREFIX}${uuid}.tmp`;

  it("removes a crashed download's staging folder and temp file before the next download, and never its own live staging", async () => {
    const root = join(dir, 'files'),
      account = join(root, t.account);
    // A download claimed, written into, then killed with Brief: the job is still active on disk and in the database.
    const crashed = transfer('12345678-1234-1234-1234-123456789abc');
    const jobs = slackFileJobs(t.db, () => clock);
    jobs.claim(
      jobs.pending(t.account)!.id,
      getSourceConnection(t.db, t.account).generation,
      `${t.account}/${crashed}`,
      `${t.account}/${crashed}`,
    );
    await mkdir(join(account, `${crashed}.staging`), { recursive: true });
    await writeFile(join(account, `${crashed}.staging`, 'file.part'), 'partial');
    await writeFile(join(account, crashed), 'partial');
    // Not transfers: a readable copy named like one, and a linked folder that must not be followed.
    await writeFile(join(account, 'report.staging'), 'verified private bytes');
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'outside', 'keep'), 'outside');
    const linked = transfer('87654321-1234-1234-1234-123456789abc') + '.staging';
    await symlink(join(dir, 'outside'), join(account, linked), process.platform === 'win32' ? 'junction' : 'dir');

    let live: string[] = [];
    await download(async (_id, out) => {
      // The leftovers are gone before the helper runs; this download's own staging is there.
      expect(await exists(join(account, `${crashed}.staging`))).toBe(false);
      expect(await exists(join(account, crashed))).toBe(false);
      live = (await readdir(account)).filter((n) => n.endsWith('.tmp.staging') && n !== linked);
      expect(live).toHaveLength(1);
      await writeFile(out, 'bytes');
      return { size: 5, sha256: 'x' };
    });
    expect(job()).toEqual({ state: 'downloaded', error_code: null });
    expect(await exists(join(account, 'report.staging'))).toBe(true);
    expect(await exists(join(dir, 'outside', 'keep'))).toBe(true);
    expect((await readdir(account)).filter((n) => n.startsWith(SOURCE_FILE_STAGING_PREFIX) && n !== linked)).toEqual(
      [],
    );
  });

  it("sweeps leftover staging when an account's files are cleaned up", async () => {
    const root = join(dir, 'files'),
      account = join(root, t.account);
    const left = transfer('12345678-1234-1234-1234-123456789abc') + '.staging';
    await mkdir(join(account, left), { recursive: true });
    await writeFile(join(account, left, 'file.part'), 'partial');
    // Slack never wrote the pre-readable-name form, so a folder named like one is not Slack's to remove.
    const digestNamed = 'a'.repeat(64) + '-12345678-1234-1234-1234-123456789abc.tmp.staging';
    await mkdir(join(account, digestNamed));
    await cleanupSlackFiles(t.db, root, t.account);
    expect(await exists(join(account, left))).toBe(false);
    expect(await exists(join(account, digestNamed))).toBe(true);
  });
});
