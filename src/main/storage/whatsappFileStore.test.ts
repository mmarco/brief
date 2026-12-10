import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanupWhatsappFiles,
  downloadWhatsappFiles,
  verifiedWhatsappFile,
  WHATSAPP_DOWNLOAD_IDLE_MS,
  whatsappDownloadSize,
} from './whatsappFileStore';
import { open } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { activateWhatsapp, whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { pendingWhatsappFile, whatsappFileEngine } from '../../db/whatsapp/whatsappFiles';
import { drainFiles, fileBatch } from '../sources/drainFiles';
import type { SourceContext } from '../sources/context';
import { RunSlots } from '../sources/runSlots';
import type { WhatsappMessageRow } from '../../connectors/whatsapp/rows';
import { WhatsappError } from '../../connectors/whatsapp/errors';
import type { WhatsappSourceClient, WhatsappSourceView } from '../../connectors/whatsapp/source-client';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import { runWhatsappSpec, type WhatsappSourceSpec } from '../whatsappSourceDriver';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-media-'));
  mkdirSync(join(dir, 'store', 'media', 'chat', 'msg'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('sweeps only owned transfer directories and preserves readable .staging files', async () => {
  const db = open(join(dir, 'db'));
  try {
    const record = seedRecord(db, 'whatsapp', 'staging-sweep'),
      root = join(dir, 'files'),
      account = join(root, record.account_id);
    mkdirSync(account, { recursive: true });
    const uuid = '12345678-1234-1234-1234-123456789abc';
    const transfers = ['.brief-transfer-' + uuid + '.tmp.staging', 'a'.repeat(64) + '-' + uuid + '.tmp.staging'];
    for (const name of transfers) {
      mkdirSync(join(account, name));
      writeFileSync(join(account, name, 'partial'), 'partial');
    }
    writeFileSync(join(account, 'report.staging'), 'verified private bytes');
    mkdirSync(join(account, 'unrelated.staging'));
    writeFileSync(join(account, 'unrelated.staging', 'keep'), 'keep');
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'outside');
    const linked = '.brief-transfer-87654321-1234-1234-1234-123456789abc.tmp.staging';
    symlinkSync(outside, join(account, linked), process.platform === 'win32' ? 'junction' : 'dir');
    await cleanupWhatsappFiles(db, root, record.account_id);
    expect(readFileSync(join(account, 'report.staging'), 'utf8')).toBe('verified private bytes');
    expect(readFileSync(join(account, 'unrelated.staging', 'keep'), 'utf8')).toBe('keep');
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('outside');
    expect(existsSync(join(account, linked))).toBe(true);
    for (const name of transfers) expect(existsSync(join(account, name))).toBe(false);
  } finally {
    db.close();
  }
});

/** No download is asked of it: a messages step reads no media. */
const UNUSED_MEDIA: WhatsappSourceClient['media'] = {
  mediaDownload: async () => {
    throw new Error('unexpected-download');
  },
  mediaRerequest: async () => {
    throw new Error('unexpected-download');
  },
};

/**
 * A WhatsApp Web page source in memory (add-browser-session-sources task 9.4): 1 group image message, or `count` of
 * them, 1 minute apart, `IMG01` the oldest.
 */
function pageSource(media: WhatsappSourceClient['media'], count = 1): WhatsappSourceClient {
  const rows = Array.from({ length: count }, (_, i) =>
    imageRow(
      count === 1 ? 'FAM2' : `IMG${String(i + 1).padStart(2, '0')}`,
      Math.floor(Date.now() / 1000) - 60 * (count - i),
    ),
  );
  const chat = rows[0]!.chat_jid;
  const view: WhatsappSourceView = {
    close: () => undefined,
    ownLid: () => null,
    chatSpans: () => [{ chat_jid: chat, oldest: rows[0]!.ts, newest: rows.at(-1)!.ts }],
    chatPreferences: () => [],
    groupNames: () => [],
    starsAvailable: false,
    starredMessages: () => null,
    message: (c, id) => rows.find((r) => c === r.chat_jid && id === r.msg_id),
    tombstones: () => [],
    edited: () => [],
    reactions: () => [],
    groupMembers: () => ['15550003333@s.whatsapp.net'],
    contactName: () => undefined,
    chatMessages: (c) => (c === chat ? rows : []),
    pageChats: () => [{ jid: chat, pageJid: chat, name: 'Family', mark: 'm', kind: 'group', readAt: 1 }],
  };
  return {
    view: () => view,
    sync: async () => ({ opened: 0, more: 0 }),
    olderHistory: async () => ({ requestsSent: 0, messagesAdded: 0 }),
    media,
  };
}

/** 1 group image message. */
function imageRow(id: string, ts: number): WhatsappMessageRow {
  return {
    rowid: 0,
    chat_jid: '120363001@g.us',
    chat_kind: 'group',
    chat_name: 'Family',
    msg_id: id,
    sender_jid: '15550003333@s.whatsapp.net',
    sender_name: 'Bo',
    ts,
    from_me: 0,
    text: null,
    quoted_msg_id: null,
    is_forwarded: 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: 'image',
    media_caption: 'The lake',
    filename: null,
    mime_type: 'image/png',
    downloadable: 1,
    file_length: 17,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: 0,
    edited_ts: 0,
    is_poll: 0,
  };
}

/** 1 account on the browser path with `count` image messages imported, and its file pass. */
async function accountWithImages(db: ReturnType<typeof open>, count: number) {
  const account = activateWhatsapp(db, {
    e164: '+15550001234',
    rebind: true,
    ownJid: '15550001234@s.whatsapp.net',
    lowerBound: Date.now() - 365 * 86_400_000,
    now: Date.now(),
  });
  const store = whatsappStoreFor(db, account.id)!;
  const generation = getSourceConnection(db, account.id).generation;
  await runWhatsappSpec(
    db,
    {
      kind: 'whatsapp',
      sourceAccount: { ...account, generation },
      storeDir: join(dir, 'work'),
      storeEpoch: store.epoch,
      ownJid: '15550001234@s.whatsapp.net',
      backfillDays: 365,
      step: 'messages',
      browser: {
        endpoint: '',
        account: { provider: 'whatsapp', accountKey: account.key },
        origins: PROVIDER_ORIGINS.whatsapp,
      },
    },
    {
      region: 'US',
      filesRoot: join(dir, 'files'),
      signal: new AbortController().signal,
      source: pageSource(UNUSED_MEDIA, count),
    },
  );
  const states = () =>
    db
      .prepare(
        'SELECT state, error_code AS code, count(*) AS n FROM whatsapp_attachment_downloads GROUP BY state, error_code',
      )
      .all();
  const drain = (media: WhatsappSourceClient['media']) =>
    downloadWhatsappFiles(db, join(dir, 'files'), media, account.id, generation, new AbortController().signal, {});
  /** 1 pass of 1 file, as the source's drain runs it. */
  const onePass = (media: WhatsappSourceClient['media']) =>
    downloadWhatsappFiles(db, join(dir, 'files'), media, account.id, generation, new AbortController().signal, {
      maxJobs: 1,
    });
  return { states, drain, onePass, account: account.id };
}

/** A source context with only what `drainFiles` reads. */
function drainContext(db: ReturnType<typeof open>): SourceContext {
  return {
    db,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus: (id, status) => ({ id, status }),
    backfill: () => Promise.reject(new Error('unused')),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  };
}

// Value: protects=1 file that the page cannot read never stops the other downloads; a page that does not answer still
// stops the pass (make-source-imports-resilient 16.2); fails_when=the newest file, failing for ever, holds back every
// older file; why_new=make-source-imports-resilient 16.2; seam=media port
it('on the browser path, 1 file that the page cannot read fails alone, and the 40 older files download', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const { states, drain } = await accountWithImages(db, 41);
    const asked: string[] = [];
    await drain({
      mediaDownload: async (_chat, id, target) => {
        asked.push(id);
        if (id === 'IMG41') throw new WhatsappError('whatsapp-media-read-failed');
        writeFileSync(target, 'fixture-png-bytes');
      },
      mediaRerequest: async () => undefined,
    });
    expect(asked).toContain('IMG41');
    expect(states()).toEqual([
      { state: 'downloaded', code: null, n: 40 },
      { state: 'failed', code: 'whatsapp-media-read-failed', n: 1 },
    ]);
  } finally {
    db.close();
  }
});

// Value: protects=the file drain of 1-file passes goes on past 1 file that fails for ever, and a page that does not
// answer stops it at once (make-source-imports-resilient 16.2); fails_when=the drain retries the failing file at every
// pass, stops at it, or tries every file against a dead page; why_new=make-source-imports-resilient 16.2; seam=media port
it('on the browser path, 1 drain of 1-file passes downloads the 40 older files when the newest fails for ever', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const { states, onePass, account } = await accountWithImages(db, 41);
    const asked: string[] = [];
    const media: WhatsappSourceClient['media'] = {
      mediaDownload: async (_chat, id, target) => {
        asked.push(id);
        if (id === 'IMG41') throw new WhatsappError('whatsapp-media-read-failed');
        writeFileSync(target, 'fixture-png-bytes');
      },
      mediaRerequest: async () => undefined,
    };
    await drainFiles(drainContext(db), {
      key: 'whatsapp:files',
      label: 'test-whatsapp',
      tolerateFailures: true,
      remaining: () => pendingWhatsappFile(db, account)?.id ?? '',
      batch: () =>
        fileBatch(
          { next: () => pendingWhatsappFile(db, account)?.id, tryOf: (id) => whatsappFileEngine.tryOf(db, id) },
          () => onePass(media),
        ),
    });
    expect(asked.filter((id) => id === 'IMG41')).toHaveLength(1);
    expect(states()).toEqual([
      { state: 'downloaded', code: null, n: 40 },
      { state: 'failed', code: 'whatsapp-media-read-failed', n: 1 },
    ]);
  } finally {
    db.close();
  }
});

it('on the browser path, a page that does not answer stops the file drain after 1 file', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const { onePass, account } = await accountWithImages(db, 3);
    let asked = 0;
    const media: WhatsappSourceClient['media'] = {
      mediaDownload: async () => {
        asked += 1;
        throw new WhatsappError('whatsapp-unreachable');
      },
      mediaRerequest: async () => undefined,
    };
    await expect(
      drainFiles(drainContext(db), {
        key: 'whatsapp:files',
        label: 'test-whatsapp',
        tolerateFailures: true,
        remaining: () => pendingWhatsappFile(db, account)?.id ?? '',
        batch: () =>
          fileBatch(
            { next: () => pendingWhatsappFile(db, account)?.id, tryOf: (id) => whatsappFileEngine.tryOf(db, id) },
            () => onePass(media),
          ),
      }),
    ).rejects.toMatchObject({ code: 'whatsapp-unreachable' });
    expect(asked).toBe(1);
  } finally {
    db.close();
  }
});

it('on the browser path, a page that does not answer stops the file pass', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const { states, drain } = await accountWithImages(db, 3);
    let asked = 0;
    await expect(
      drain({
        mediaDownload: async () => {
          asked += 1;
          throw new WhatsappError('whatsapp-unreachable');
        },
        mediaRerequest: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'whatsapp-unreachable' });
    expect(asked).toBe(1);
    expect(states()).not.toContainEqual(expect.objectContaining({ state: 'downloaded' }));
  } finally {
    db.close();
  }
});

it('on the browser path, media of a chat that shows an unread count waits for a later pass', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const account = activateWhatsapp(db, {
      e164: '+15550001234',
      rebind: true,
      ownJid: '15550001234@s.whatsapp.net',
      lowerBound: Date.now() - 365 * 86_400_000,
      now: Date.now(),
    });
    const store = whatsappStoreFor(db, account.id)!;
    const spec = (step: WhatsappSourceSpec['step']): WhatsappSourceSpec => ({
      kind: 'whatsapp',
      sourceAccount: { ...account, generation: getSourceConnection(db, account.id).generation },
      storeDir: join(dir, 'work'),
      storeEpoch: store.epoch,
      ownJid: '15550001234@s.whatsapp.net',
      backfillDays: 365,
      step,
      browser: {
        endpoint: '',
        account: { provider: 'whatsapp', accountKey: account.key },
        origins: PROVIDER_ORIGINS.whatsapp,
      },
    });
    const root = join(dir, 'files');
    const run = (step: WhatsappSourceSpec['step'], media: WhatsappSourceClient['media']) =>
      runWhatsappSpec(db, spec(step), {
        region: 'US',
        filesRoot: root,
        signal: new AbortController().signal,
        source: pageSource(media),
      });
    await run('messages', UNUSED_MEDIA);
    const job = pendingWhatsappFile(db, account.id)!;
    await run('files', {
      mediaDownload: async () => {
        throw new WhatsappError('whatsapp-chat-unread');
      },
      mediaRerequest: async () => undefined,
    });
    expect(await verifiedWhatsappFile(db, root, job.id)).toBeNull();
    // The user read the chat on the phone: the next pass downloads the file.
    await run('files', {
      mediaDownload: async (_chat, _id, target) => writeFileSync(target, 'fixture-png-bytes'),
      mediaRerequest: async () => undefined,
    });
    expect(await verifiedWhatsappFile(db, root, job.id)).not.toBeNull();
  } finally {
    db.close();
  }
});

it('on the browser path, a Disconnect during a page download stops it and rejects its late publication', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const account = activateWhatsapp(db, {
      e164: '+15550001234',
      rebind: true,
      ownJid: '15550001234@s.whatsapp.net',
      lowerBound: Date.now() - 365 * 86_400_000,
      now: Date.now(),
    });
    const store = whatsappStoreFor(db, account.id)!;
    const spec = (step: WhatsappSourceSpec['step']): WhatsappSourceSpec => ({
      kind: 'whatsapp',
      sourceAccount: { ...account, generation: getSourceConnection(db, account.id).generation },
      storeDir: join(dir, 'work'),
      storeEpoch: store.epoch,
      ownJid: '15550001234@s.whatsapp.net',
      backfillDays: 365,
      step,
      browser: {
        endpoint: '',
        account: { provider: 'whatsapp', accountKey: account.key },
        origins: PROVIDER_ORIGINS.whatsapp,
      },
    });
    const root = join(dir, 'files');
    const options = { region: 'US', filesRoot: root };
    await runWhatsappSpec(db, spec('messages'), {
      ...options,
      signal: new AbortController().signal,
      source: pageSource(UNUSED_MEDIA),
    });
    const job = pendingWhatsappFile(db, account.id);
    expect(job?.message_id).toBe('FAM2');
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    let sawAbort = false;
    const abort = new AbortController();
    const download = runWhatsappSpec(db, spec('files'), {
      ...options,
      signal: abort.signal,
      source: pageSource({
        mediaDownload: async (_chat, _id, target, o = {}) => {
          writeFileSync(target, 'partial');
          started();
          await new Promise<void>((resolve) => o.signal?.addEventListener('abort', () => resolve(), { once: true }));
          sawAbort = true;
          // The page answers late: the bytes arrive after the Disconnect.
          writeFileSync(target, 'fixture-png-bytes');
        },
        mediaRerequest: async () => undefined,
      }),
    });
    await running;
    // Disconnect: acquisition is disabled and the generation advances, then in-flight work is cancelled.
    setSourceEnabled(db, account.id, false);
    abort.abort();
    await download.catch(() => undefined);
    expect(sawAbort).toBe(true);
    expect(await verifiedWhatsappFile(db, root, job!.id)).toBeNull();
  } finally {
    db.close();
  }
});

it('measures the file the page wrote, then the temp path it moved to', async () => {
  const temp = join(dir, 'job.tmp'),
    staging = `${temp}.staging`;
  await expect(whatsappDownloadSize(temp)).rejects.toMatchObject({ code: 'ENOENT' });
  mkdirSync(staging);
  await expect(whatsappDownloadSize(temp)).rejects.toMatchObject({ code: 'ENOENT' });
  writeFileSync(join(staging, 'media'), 'abc');
  await expect(whatsappDownloadSize(temp)).resolves.toEqual({ size: 3 });
  renameSync(join(staging, 'media'), temp);
  await expect(whatsappDownloadSize(temp)).resolves.toEqual({ size: 3 });
});

// Ported from src/main/whatsappDownloadProgress.test.ts (removed with WhatsApp helper in f1f724d3b): the no-progress watcher of a
// page download. The page writes its file only when the download is complete, so the watcher allows the whole idle
// window before it ends a download that shows nothing, and a download that finishes inside it is kept.
it('on the browser path, the no-progress watcher ends a page download at the idle limit, not before', async () => {
  const db = open(join(dir, 'brief.db'));
  try {
    const account = activateWhatsapp(db, {
      e164: '+15550001234',
      rebind: true,
      ownJid: '15550001234@s.whatsapp.net',
      lowerBound: Date.now() - 365 * 86_400_000,
      now: Date.now(),
    });
    const store = whatsappStoreFor(db, account.id)!;
    const generation = getSourceConnection(db, account.id).generation;
    await runWhatsappSpec(
      db,
      {
        kind: 'whatsapp',
        sourceAccount: { ...account, generation },
        storeDir: join(dir, 'work'),
        storeEpoch: store.epoch,
        ownJid: '15550001234@s.whatsapp.net',
        backfillDays: 365,
        step: 'messages',
        browser: {
          endpoint: '',
          account: { provider: 'whatsapp', accountKey: account.key },
          origins: PROVIDER_ORIGINS.whatsapp,
        },
      },
      {
        region: 'US',
        filesRoot: join(dir, 'files'),
        signal: new AbortController().signal,
        source: pageSource(UNUSED_MEDIA),
      },
    );
    const job = pendingWhatsappFile(db, account.id)!;
    let clock = Date.now();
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
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15));
    const state = () =>
      db.prepare('SELECT state,error_code FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(job.id);
    await downloadWhatsappFiles(
      db,
      join(dir, 'files'),
      {
        mediaDownload: async (_chat, _id, _target, o = {}) => {
          poll?.();
          await settle();
          clock += WHATSAPP_DOWNLOAD_IDLE_MS - 60_000;
          poll?.();
          await settle();
          expect(o.signal?.aborted).toBe(false);
          clock += 60_000;
          await vi.waitFor(() => {
            poll?.();
            expect(o.signal?.aborted).toBe(true);
          });
          throw o.signal!.reason;
        },
        mediaRerequest: async () => undefined,
      },
      account.id,
      generation,
      new AbortController().signal,
      { maxJobs: 1, now: () => clock, progress },
    );
    expect(state()).toEqual({ state: 'failed', error_code: 'download-stalled' });
    // Retry: the page answers inside the idle window this time, and the copy is kept.
    db.prepare("UPDATE whatsapp_attachment_downloads SET state='pending',error_code=NULL WHERE attachment_id=?").run(
      job.id,
    );
    await downloadWhatsappFiles(
      db,
      join(dir, 'files'),
      {
        mediaDownload: async (_chat, _id, target) => {
          clock += WHATSAPP_DOWNLOAD_IDLE_MS - 60_000;
          poll?.();
          await settle();
          writeFileSync(target, 'fixture-png-bytes');
        },
        mediaRerequest: async () => undefined,
      },
      account.id,
      generation,
      new AbortController().signal,
      { maxJobs: 1, now: () => clock, progress },
    );
    expect(state()).toEqual({ state: 'downloaded', error_code: null });
  } finally {
    db.close();
  }
});
