/**
 * The WhatsApp driver end to end over the in-process fake (the same corpus as
 * the spawned stub): helper sync, the read-only store walk and reconcile,
 * older history, and media downloads, against a real brief.db.
 */
import { withRunActivity } from '../shared/node/runActivity';
import type { ImportProgressNote } from '../shared/web/importProgress';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { setSourceEnabled } from '../db/source/sourceAccounts';
import {
  activateWhatsapp,
  createPairingStore,
  whatsappAccountCoverage,
  whatsappHistorySummary,
  whatsappStoreFor,
  chatCoverage,
} from '../db/whatsapp/whatsappAccounts';
import { WacliClient } from '../connectors/whatsapp/wacli-client';
import { fakeWacli } from '../connectors/whatsapp/test-fixtures';
import { FIXTURE_JIDS } from '../connectors/whatsapp/fixture-core.mjs';
import { runWhatsappSpec, type WhatsappSourceSpec } from './whatsappSourceDriver';
import { changeWhatsappFile, requestWhatsappFile, whatsappRetryRefused } from '../db/whatsapp/whatsappFiles';

const NOW = Date.UTC(2026, 8, 20);
const DAY = 86_400_000;
let dir: string;
let db: Db;
let spec: WhatsappSourceSpec;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wa-driver-'));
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
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function run(
  over: Partial<WhatsappSourceSpec> = {},
  env: Record<string, string> = {},
  extra: { maxCommittedPages?: number } = {},
) {
  const fake = fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1', ...env });
  return runWhatsappSpec(
    db,
    { ...spec, ...over },
    {
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: join(dir, 'source-files', 'whatsapp'),
      spawnFn: fake.spawnFn,
      now: () => NOW,
      ...extra,
    },
  );
}
const count = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const message = (chat: string, id: string) =>
  db
    .prepare(
      `SELECT m.*, r.revision FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
  WHERE m.chat_jid=? AND m.message_id=?`,
    )
    .get(chat, id) as
    | {
        body: string;
        edited_at: number | null;
        deleted_at: number | null;
        deletion_reason: string | null;
        revision: number;
        body_status: string;
      }
    | undefined;
const revisions = () => db.prepare('SELECT id, revision FROM source_records ORDER BY id').all();
const { ana, family, bookClub, channel } = FIXTURE_JIDS;

describe('WhatsApp messages step', () => {
  it('imports direct and group chats inside the window, and nothing else', async () => {
    const result = await run({ sync: false });
    expect(result.walkComplete).toBe(true);
    // Ana: 8 in the window (a message from 400 days ago is out, one tombstoned before import never becomes a record).
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?', ana)).toBe(7);
    expect(message(ana, 'ana-old')).toBeUndefined();
    expect(message(ana, 'ana-gone')).toBeUndefined();
    expect(message(ana, 'ana-blank')?.body_status).toBe('failed');
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?', family)).toBe(2);
    expect(message(family, 'fam-poll')).toBeUndefined();
    expect(message(family, 'fam-loc')).toBeUndefined();
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?', channel)).toBe(0);
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?', bookClub)).toBe(1200);
    expect(count('SELECT count(*) n FROM whatsapp_reactions')).toBe(1);
    expect(whatsappAccountCoverage(db, spec.sourceAccount.id)).toMatchObject({ walk_completed_at: NOW });
  });

  it("stores a group chat under its subject although wacli's chat list carries a member's name", async () => {
    await run({ sync: false });
    const chat = (jid: string) =>
      db
        .prepare('SELECT kind,name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
        .get(spec.sourceAccount.id, jid);
    expect(chat(family)).toEqual({ kind: 'group', name: 'Family' });
    expect(chat(bookClub)).toEqual({ kind: 'group', name: 'Book club' });
  });

  it('a sync brings a new message, an edit, a reaction removal and a deletion; a quiet re-check changes nothing', async () => {
    await run({ sync: false });
    expect(message(ana, 'ana-2')).toMatchObject({ body: 'Yes, 8pm', edited_at: null });
    await run();
    expect(message(ana, 'ana-3')?.body).toBe('Running 10 min late');
    expect(message(ana, 'ana-2')).toMatchObject({ body: 'Yes, 8:30pm', edited_at: NOW - 1800_000 });
    expect(count('SELECT count(*) n FROM whatsapp_reactions')).toBe(0);
    expect(message(family, 'fam-1')).toMatchObject({
      body: '',
      deleted_at: NOW - 1600_000,
      deletion_reason: 'sender-deleted',
    });
    expect(JSON.stringify(db.prepare('SELECT * FROM whatsapp_messages').all())).not.toContain(
      'Family lunch on Sunday?',
    );
    const before = revisions();
    await run();
    await run({ reconcile: true });
    expect(revisions()).toEqual(before);
  });

  it('pages across the budget without drops or duplicates, and resumes', async () => {
    const first = await run({ sync: false }, {}, { maxCommittedPages: 1 });
    expect(first.yielded).toBe(true);
    for (let i = 0; i < 10 && (await run({ sync: false }, {}, { maxCommittedPages: 1 })).yielded; i++) {
      /* resume */
    }
    expect(count('SELECT count(*) n FROM whatsapp_messages')).toBe(1211);
    expect(
      count(
        'SELECT count(*) n FROM (SELECT chat_jid,message_id FROM whatsapp_messages GROUP BY 1,2 HAVING count(*)>1)',
      ),
    ).toBe(0);
  });

  it('narrowing the window deletes nothing; a new store epoch walks again without duplicates', async () => {
    await run({ sync: false });
    const before = revisions();
    await run({ sync: false, backfillDays: 90 });
    expect(count('SELECT count(*) n FROM whatsapp_messages')).toBe(1211);
    db.prepare("UPDATE whatsapp_stores SET store_epoch='replacement-store' WHERE account_id=?").run(
      spec.sourceAccount.id,
    );
    await run({ sync: false, storeEpoch: 'replacement-store' });
    expect(revisions()).toEqual(before);
  });

  it('reports offline and a held store lock, marks a revoked link, and refuses a drifted schema', async () => {
    await run({ sync: false });
    // The store is imported, but the check is a failure: it never advances the last successful check.
    expect(await run({}, { WACLI_STUB_SCENARIO: 'offline' })).toMatchObject({
      unreachable: true,
      accountOutcomes: [{ state: 'failed', errorCode: 'whatsapp-unreachable' }],
    });
    expect(await run({}, { WACLI_STUB_SCENARIO: 'locked' })).toMatchObject({ yielded: true });
    const before = revisions();
    await expect(run({}, { WACLI_STUB_SCENARIO: 'logged-out' })).rejects.toMatchObject({ code: 'whatsapp-link-lost' });
    expect(whatsappStoreFor(db, spec.sourceAccount.id)?.link_state).toBe('logged-out');
    expect(revisions()).toEqual(before);
  });

  it('refuses a disabled account before touching the helper', async () => {
    setSourceEnabled(db, spec.sourceAccount.id, false);
    await expect(run()).rejects.toThrow('stale-whatsapp-request');
  });
});

describe('WhatsApp store schema drift', () => {
  it('reads no rows from a store at another schema version', async () => {
    const store = createPairingStore(db, NOW);
    const storeDir = join(dir, 'whatsapp', 'stores', store.store_id);
    await new WacliClient({
      binaryPath: 'x',
      storeDir,
      spawnFn: fakeWacli({ WACLI_STUB_SCENARIO: 'schema-drift', WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1' })
        .spawnFn,
    }).pair({});
    const account = activateWhatsapp(db, {
      e164: '+14155552698',
      storeId: store.store_id,
      ownJid: '14155552698@s.whatsapp.net',
      lowerBound: 0,
      now: NOW,
    });
    await expect(
      runWhatsappSpec(
        db,
        { ...spec, sourceAccount: account, storeDir, sync: false },
        { signal: new AbortController().signal, region: 'US', filesRoot: dir, now: () => NOW },
      ),
    ).rejects.toThrow('whatsapp-schema-drift');
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', account.id)).toBe(0);
  });
});

describe('WhatsApp older history', () => {
  it('asks the phone chat by chat, records coverage, and imports what arrives', async () => {
    // Linked with a 24-month window: the stored window start is what history aims for.
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    await run({ sync: false, backfillDays: 730 });
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    const id = spec.sourceAccount.id;
    // Ana answers with three older messages and then "start of history".
    expect(chatCoverage(db, id, ana)).toMatchObject({ state: 'exhausted' });
    expect(count("SELECT count(*) n FROM whatsapp_messages WHERE message_id LIKE 'ana-older-%'")).toBe(3);
    // The Family group chat never answers: retried later with backoff.
    expect(chatCoverage(db, id, family)).toMatchObject({
      state: 'unanswered',
      attempts: 1,
      next_attempt_at: NOW + 15 * 60_000,
    });
    const summary = whatsappHistorySummary(db, id);
    expect(summary.exhausted).toBe(1);
    expect(summary.reached + summary.exhausted + summary.pending + summary.unanswered).toBe(summary.chats);
    // Within the backoff nothing is asked again.
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    expect(chatCoverage(db, id, family)).toMatchObject({ attempts: 1 });
  });

  // Value: protects=Settings says a WhatsApp import is waiting on the phone while it asks for older history (show-import-progress D5); fails_when=the history ask stops noting the wait or never clears it; why_new=the wait noted nothing; seam=none (withRunActivity)
  it('notes the wait on the phone while it asks for older history, and clears it after', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    await run({ sync: false, backfillDays: 730 });
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => run({ step: 'history', backfillDays: 730, historyChats: 10 }),
    );
    const waits = notes.filter((n) => n.slowReason === 'waiting-on-phone');
    expect(waits.length).toBeGreaterThan(0);
    expect(waits[0]).toEqual({ accountId: spec.sourceAccount.id, slowReason: 'waiting-on-phone' });
    const lastWait = notes.lastIndexOf(waits.at(-1)!);
    expect(notes.slice(lastWait + 1).some((n) => n.clearSlow)).toBe(true);
    expect(notes.some((n) => n.span)).toBe(false);
  });

  it('a chat already older than the window is reached without asking', async () => {
    await run({ sync: false });
    await run({ step: 'history', historyChats: 10 });
    expect(chatCoverage(db, spec.sourceAccount.id, ana)).toMatchObject({ state: 'reached' });
  });
});

describe('WhatsApp media downloads', () => {
  it('downloads available media, and reports over-limit and expired media as unavailable', async () => {
    await run({ sync: false });
    await run({ step: 'files' });
    const states = Object.fromEntries(
      (
        db
          .prepare(
            `SELECT m.message_id id, d.state, d.error_code code, d.byte_count bytes FROM whatsapp_attachment_downloads d
      JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id`,
          )
          .all() as Array<{ id: string; state: string; code: string | null; bytes: number | null }>
      ).map((r) => [r.id, [r.state, r.code]]),
    );
    expect(states).toEqual({
      'ana-photo': ['downloaded', null],
      'ana-voice': ['downloaded', null],
      'ana-video': ['unavailable', 'whatsapp-media-over-limit'],
      'ana-expired': ['unavailable', 'whatsapp-media-expired'],
      // Its old small photo was tried automatically, but WhatsApp no longer serves it.
      'book-0000': ['unavailable', 'whatsapp-media-expired'],
    });
    const accountDir = join(dir, 'source-files', 'whatsapp', spec.sourceAccount.id);
    const files = readdirSync(accountDir);
    expect(files).toHaveLength(2);
    expect(files.some((f) => f.includes('.staging') || f.startsWith('.wacli-download'))).toBe(false);
  });

  it('recovers expired older media only after an explicit request, and a later import leaves it alone', async () => {
    await run({ sync: false });
    const id = (
      db
        .prepare(
          "SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='book-0000'",
        )
        .get() as { id: string }
    ).id;
    const state = (): string =>
      (db.prepare('SELECT state FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id) as { state: string })
        .state;
    expect(state()).toBe('pending');
    await run({ step: 'files' });
    expect(state()).toBe('unavailable');
    expect(requestWhatsappFile(db, id, NOW)).toBe(true);
    // One download: the requested file goes before every recent one.
    await run({ step: 'files', maxFileJobs: 1 });
    expect(state()).toBe('downloaded');
    await run({ sync: false });
    expect(state()).toBe('downloaded');
  });

  it('expired media nobody requested is unavailable without asking the phone; explicit recovery asks once', async () => {
    const Database = (await import('better-sqlite3')).default;
    const store = new Database(join(spec.storeDir, 'wacli.db'));
    // Five weeks old: inside the automatic period, past WhatsApp's servers.
    store.prepare("UPDATE messages SET ts=? WHERE msg_id='ana-photo'").run(Math.floor((NOW - 35 * DAY) / 1000));
    store.close();
    await run({ sync: false });
    const id = (
      db
        .prepare(
          "SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='ana-photo'",
        )
        .get() as { id: string }
    ).id;
    const row = () =>
      db.prepare('SELECT state,error_code code FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id);
    await run({ step: 'files' });
    expect(row()).toEqual({ state: 'unavailable', code: 'whatsapp-media-expired' });
    expect(existsSync(join(spec.storeDir, 'media'))).toBe(false);
    expect(requestWhatsappFile(db, id, NOW)).toBe(true);
    await run({ step: 'files', maxFileJobs: 1 });
    expect(row()).toEqual({ state: 'downloaded', code: null });
    const path = (
      db.prepare('SELECT relative_path p FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id) as {
        p: string;
      }
    ).p;
    expect(readFileSync(join(dir, 'source-files', 'whatsapp', path), 'utf8')).toContain('fixture-reuploaded:ana-photo');
  });

  it('asked for media the phone no longer has is unavailable for good; a silent phone leaves it for Retry', async () => {
    await run({ sync: false });
    const id = (
      db
        .prepare(
          "SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='book-0000'",
        )
        .get() as { id: string }
    ).id;
    const row = () =>
      db.prepare('SELECT state,error_code code FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id);
    requestWhatsappFile(db, id, NOW);
    await run({ step: 'files', maxFileJobs: 1 }, { WACLI_STUB_SCENARIO: 'phone-silent' });
    expect(row()).toEqual({ state: 'failed', code: 'whatsapp-phone-no-response' });
    changeWhatsappFile(db, id, 'retry');
    requestWhatsappFile(db, id, NOW);
    await run({ step: 'files', maxFileJobs: 1 }, { WACLI_STUB_SCENARIO: 'phone-gone' });
    expect(row()).toEqual({ state: 'unavailable', code: 'whatsapp-media-not-on-phone' });
    expect(whatsappRetryRefused(db, id)).toBe(true);
    // wacli recorded it gone: the next import keeps the answer.
    await run({ sync: false });
    expect(row()).toEqual({ state: 'unavailable', code: 'whatsapp-media-not-on-phone' });
  });

  it('keeps the downloaded copy of a message later deleted (retained, Deleted at source)', async () => {
    await run({ sync: false });
    await run({ step: 'files' });
    const path = (
      db
        .prepare(
          "SELECT d.relative_path p FROM whatsapp_attachment_downloads d JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='ana-photo'",
        )
        .get() as { p: string }
    ).p;
    const file = join(dir, 'source-files', 'whatsapp', path);
    expect(existsSync(file)).toBe(true);
    const payload = db.prepare("SELECT deleted_at FROM whatsapp_messages WHERE message_id='ana-photo'").get();
    expect(payload).toEqual({ deleted_at: null });
    // Delete it in the store the way wacli records a revoke, then check again.
    const Database = (await import('better-sqlite3')).default;
    const store = new Database(join(spec.storeDir, 'wacli.db'));
    store
      .prepare(
        "UPDATE messages SET revoked=1,deleted_at=?,deletion_reason='whatsapp-revoke',text='' WHERE msg_id='ana-photo'",
      )
      .run(Math.floor(NOW / 1000));
    store.close();
    await run({ sync: false });
    // retain-deleted-source-records: the tombstone keeps the verified copy Brief already holds; only local purge
    // removes it.
    expect(
      db.prepare("SELECT deleted_at IS NOT NULL d FROM whatsapp_messages WHERE message_id='ana-photo'").get(),
    ).toEqual({
      d: 1,
    });
    expect(
      count(
        "SELECT count(*) n FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='ana-photo'",
      ),
    ).toBe(1);
    await run({ step: 'files' });
    expect(existsSync(file)).toBe(true);
  });

  it('a cancelled download goes back to pending and leaves nothing behind; a crash-left staging folder is swept', async () => {
    await run({ sync: false });
    const abort = new AbortController();
    const fake = fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_MEDIA_HANG: '1' });
    const pending = runWhatsappSpec(
      db,
      { ...spec, step: 'files' },
      {
        signal: abort.signal,
        region: 'US',
        filesRoot: join(dir, 'source-files', 'whatsapp'),
        spawnFn: fake.spawnFn,
        now: () => NOW,
      },
    );
    setTimeout(() => abort.abort(), 200);
    await expect(pending).rejects.toBeTruthy();
    expect(count("SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloading'")).toBe(0);
    expect(count("SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='pending'")).toBe(3);
    const accountDir = join(dir, 'source-files', 'whatsapp', spec.sourceAccount.id);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(accountDir, '.brief-transfer-00000000-0000-4000-8000-000000000000.tmp.staging'), {
      recursive: true,
    });
    await run({ step: 'files' });
    expect(readdirSync(accountDir).filter((f) => f.includes('staging') || f.endsWith('.tmp'))).toEqual([]);
    expect(count("SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")).toBe(2);
  });

  it('never sweeps staging folders through a linked account folder', async () => {
    await run({ sync: false });
    const { mkdirSync, symlinkSync } = await import('node:fs');
    const outside = join(dir, 'outside');
    mkdirSync(join(outside, 'keep.staging'), { recursive: true });
    mkdirSync(join(dir, 'source-files', 'whatsapp'), { recursive: true });
    symlinkSync(
      outside,
      join(dir, 'source-files', 'whatsapp', spec.sourceAccount.id),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await run({ step: 'files', maxFileJobs: 1 }).catch(() => undefined);
    expect(existsSync(join(outside, 'keep.staging'))).toBe(true);
  });
});

it('publishes held-chat mutes on no-message and yielded reads without changing any source fingerprints', async () => {
  const { default: Database } = await import('better-sqlite3');
  await run({ sync: false });
  const before = db.prepare('SELECT * FROM source_records ORDER BY id').all();
  const update = (value: unknown) => {
    const store = new Database(join(spec.storeDir, 'wacli.db'));
    try {
      store.prepare('UPDATE chats SET muted_until=? WHERE jid=?').run(value, ana);
    } finally {
      store.close();
    }
  };
  const preference = () =>
    db
      .prepare('SELECT mute_state,mute_until FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
      .get(spec.sourceAccount.id, ana);
  update(-1);
  await run({ sync: false });
  expect(preference()).toEqual({ mute_state: 'permanent', mute_until: null });
  update(Math.floor((NOW + 10000) / 1000));
  await run({ sync: false }, {}, { maxCommittedPages: 1 });
  expect(preference()).toEqual({ mute_state: 'until', mute_until: NOW + 10000 });
  update('unrecognized');
  await run({ sync: false });
  expect(preference()).toEqual({ mute_state: 'until', mute_until: NOW + 10000 });
  update(0);
  await run({ sync: false });
  expect(preference()).toEqual({ mute_state: 'unmuted', mute_until: null });
  expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(before);
  const { publishWhatsappChatPreferences } = await import('../db/whatsapp/whatsappChatPreferences');
  expect(() =>
    publishWhatsappChatPreferences(
      db,
      { ...spec.sourceAccount, generation: spec.sourceAccount.generation + 1 },
      spec.storeEpoch,
      [{ jid: ana, state: 'permanent', until: null }],
      NOW,
    ),
  ).toThrow('stale-whatsapp-request');
  expect(() =>
    publishWhatsappChatPreferences(
      db,
      spec.sourceAccount,
      'old-store',
      [{ jid: ana, state: 'permanent', until: null }],
      NOW,
    ),
  ).toThrow('stale-whatsapp-request');
  expect(preference()).toEqual({ mute_state: 'unmuted', mute_until: null });
});

it('preserves explicitly committed preferences after a later read fails, and refuses abort publication', async () => {
  await run({ sync: false });
  const { WacliStoreReader } = await import('../connectors/whatsapp/store-reader');
  const { publishWhatsappChatPreferences } = await import('../db/whatsapp/whatsappChatPreferences');
  const original = WacliStoreReader.prototype.chatPreferences;
  const spy = vi.spyOn(WacliStoreReader.prototype, 'chatPreferences').mockImplementation(function (
    this: import('../connectors/whatsapp/store-reader').WacliStoreReader,
    after,
    limit,
  ) {
    if (after) throw new Error('metadata-read-failed');
    return original.call(this, after, limit);
  });
  try {
    await expect(run({ sync: false })).rejects.toThrow('metadata-read-failed');
  } finally {
    spy.mockRestore();
  }
  expect(
    db
      .prepare('SELECT mute_state FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
      .pluck()
      .get(spec.sourceAccount.id, ana),
  ).toBe('unmuted');
  expect(() =>
    publishWhatsappChatPreferences(
      db,
      spec.sourceAccount,
      spec.storeEpoch,
      [{ jid: ana, state: 'permanent', until: null }],
      NOW,
      true,
    ),
  ).toThrow('stale-whatsapp-request');
});

it('repairs stored group chat names on a check with no new messages, without changing any record', async () => {
  const { default: Database } = await import('better-sqlite3');
  await run({ sync: false });
  const before = db.prepare('SELECT * FROM source_records ORDER BY id').all();
  const stored = (jid: string) =>
    db
      .prepare('SELECT name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
      .pluck()
      .get(spec.sourceAccount.id, jid);
  const directName = stored(ana);
  const setStored = (jid: string, name: string) =>
    db
      .prepare('UPDATE whatsapp_chats SET name=? WHERE account_id=? AND chat_jid=?')
      .run(name, spec.sourceAccount.id, jid);
  const wacli = (sql: string, ...args: unknown[]) => {
    const store = new Database(join(spec.storeDir, 'wacli.db'));
    try {
      store.prepare(sql).run(...args);
    } finally {
      store.close();
    }
  };
  // As older builds stored them: a member's name, and the chat's own JID.
  setStored(family, 'Ana');
  setStored(bookClub, bookClub);
  wacli('UPDATE groups SET name=NULL WHERE jid=?', bookClub);
  await run({ sync: false });
  expect(stored(family)).toBe('Family');
  expect(stored(bookClub)).toBe('');
  expect(stored(ana)).toBe(directName);
  // A real stored name is kept when wacli no longer has the group chat's row.
  wacli('DELETE FROM groups WHERE jid=?', family);
  await run({ sync: false });
  expect(stored(family)).toBe('Family');
  expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(before);
});

it('publishes group chat names only for the current generation and store, never when aborted, and never to a direct chat', async () => {
  await run({ sync: false });
  const { publishWhatsappGroupNames, clearWhatsappGroupJidNames } = await import('../db/whatsapp/whatsappGroupNames');
  const stored = (jid: string) =>
    db
      .prepare('SELECT name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
      .pluck()
      .get(spec.sourceAccount.id, jid);
  const directName = stored(ana);
  const rows = [{ jid: family, name: 'Renamed' }];
  const stale = { ...spec.sourceAccount, generation: spec.sourceAccount.generation + 1 };
  expect(() => publishWhatsappGroupNames(db, stale, spec.storeEpoch, rows)).toThrow('stale-whatsapp-request');
  expect(() => publishWhatsappGroupNames(db, spec.sourceAccount, 'old-store', rows)).toThrow('stale-whatsapp-request');
  expect(() => publishWhatsappGroupNames(db, spec.sourceAccount, spec.storeEpoch, rows, true)).toThrow(
    'stale-whatsapp-request',
  );
  expect(() => clearWhatsappGroupJidNames(db, stale, spec.storeEpoch)).toThrow('stale-whatsapp-request');
  expect(stored(family)).toBe('Family');
  publishWhatsappGroupNames(db, spec.sourceAccount, spec.storeEpoch, [{ jid: ana, name: 'Not a group chat' }]);
  expect(stored(ana)).toBe(directName);
  publishWhatsappGroupNames(db, spec.sourceAccount, spec.storeEpoch, [{ jid: family, name: '  Renamed  ' }]);
  expect(stored(family)).toBe('Renamed');
});

describe('WhatsApp starred messages (consolidate-inbox-filters)', () => {
  const facts = () =>
    db.prepare('SELECT chat_jid,msg_id FROM whatsapp_starred_messages ORDER BY chat_jid,msg_id').all();
  const known = () => db.prepare('SELECT count(*) FROM whatsapp_starred_state').pluck().get();
  const wacli = async (sql: string, ...args: unknown[]) => {
    const { default: Database } = await import('better-sqlite3');
    const store = new Database(join(spec.storeDir, 'wacli.db'));
    try {
      store.prepare(sql).run(...args);
    } finally {
      store.close();
    }
  };

  it('publishes the store’s starred facts without a message mutation, and keeps them unknown on an older store', async () => {
    await run({ sync: false });
    const before = db.prepare('SELECT * FROM source_records ORDER BY id').all();
    const payloads = db.prepare('SELECT * FROM whatsapp_messages ORDER BY record_id').all();
    // The fixture corpus stars ana-1 (fixture-core.mjs buildStore).
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-1' }]);
    expect(known()).toBe(1);
    await wacli(
      'INSERT INTO starred(chat_jid,msg_id,sender_jid,from_me,starred_at) VALUES(?,?,?,1,?)',
      ana,
      'ana-2',
      ana,
      Math.floor(NOW / 1000),
    );
    await wacli("DELETE FROM starred WHERE msg_id='ana-1'");
    await run({ sync: false });
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-2' }]);
    // wacli stores seconds; Brief keeps milliseconds.
    expect(db.prepare('SELECT starred_at FROM whatsapp_starred_messages').pluck().get()).toBe(
      Math.floor(NOW / 1000) * 1000,
    );
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(before);
    expect(db.prepare('SELECT * FROM whatsapp_messages ORDER BY record_id').all()).toEqual(payloads);
    await wacli('DROP TABLE starred');
    const older = await run({ sync: false });
    expect(older.walkComplete).toBe(true);
    // An older store reports nothing: the last known set stays.
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-2' }]);
  });

  it('leaves the stars unknown when the first store has no starred table', async () => {
    await run({ sync: false }); // creates the store; this run publishes ana-1
    db.prepare('DELETE FROM whatsapp_starred_messages').run();
    db.prepare('DELETE FROM whatsapp_starred_state').run();
    await wacli('DROP TABLE starred');
    await run({ sync: false });
    expect(known()).toBe(0);
    expect(facts()).toEqual([]);
  });

  it('publishes no stars from a run aborted part way through the starred walk', async () => {
    const { WacliStoreReader: Reader } = await import('../connectors/whatsapp/store-reader');
    const read = Reader.prototype.starredMessages;
    const abortedRun = async () => {
      const controller = new AbortController();
      const spy = vi.spyOn(Reader.prototype, 'starredMessages').mockImplementation(function (
        this: import('../connectors/whatsapp/store-reader').WacliStoreReader,
        ...args: Parameters<typeof read>
      ) {
        const page = read.apply(this, args);
        controller.abort();
        return page;
      });
      try {
        await runWhatsappSpec(
          db,
          { ...spec, sync: false },
          {
            signal: controller.signal,
            region: 'US',
            filesRoot: join(dir, 'source-files', 'whatsapp'),
            spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1' }).spawnFn,
            now: () => NOW,
          },
        );
      } finally {
        spy.mockRestore();
      }
    };
    // The first page was read, the walk never finished: the stars stay unknown, never none.
    await expect(abortedRun()).rejects.toThrow();
    expect(known()).toBe(0);
    expect(facts()).toEqual([]);
    await run({ sync: false });
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-1' }]);
    await wacli("DELETE FROM starred WHERE msg_id='ana-1'");
    await expect(abortedRun()).rejects.toThrow();
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-1' }]);
  });

  it('publishes nothing from a walk with malformed rows, says so once without row data, and still imports the messages', async () => {
    await run({ sync: false });
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-1' }]);
    await wacli("DELETE FROM starred WHERE msg_id='ana-1'");
    for (const id of ['ana-2', 'ana-3'])
      await wacli('INSERT INTO starred(chat_jid,msg_id,sender_jid,from_me,starred_at) VALUES(?,?,?,0,0)', ana, id, ana);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await run({ sync: false });
      expect(result.walkComplete).toBe(true);
      const lines = warn.mock.calls.map((args) => args.map(String).join(' ')).filter((l) => l.includes('starred'));
      expect(lines).toEqual(['[whatsapp] starred facts not published: malformed-starred-row n=2']);
      for (const value of [ana, 'ana-2', 'ana-3', ana.split('@')[0]!]) expect(lines[0]).not.toContain(value);
    } finally {
      warn.mockRestore();
    }
    expect(facts()).toEqual([{ chat_jid: ana, msg_id: 'ana-1' }]);
  });
});
