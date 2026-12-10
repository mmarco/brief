/**
 * The WhatsApp driver over a fake page source (add-browser-session-sources D14, task 17.8): the reads that the account's
 * WhatsApp Web page brings, the page walk, group subjects, chat preferences, stars, older history and media downloads,
 * against a real brief.db. The browser source itself runs over fixture pages in whatsappSourceDriver.browser.test.ts.
 */
import { withRunActivity } from '../shared/node/runActivity';
import type { ImportProgressNote } from '../shared/web/importProgress';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../db';
import { setSourceEnabled } from '../db/source/sourceAccounts';
import { recordSetAside, SET_ASIDE_FIRST_WAIT_MS } from '../db/source/sourceSetAside';
import {
  activateWhatsapp,
  whatsappStoreFor,
  chatCoverage,
  whatsappAccountCoverage,
  whatsappHistorySummary,
} from '../db/whatsapp/whatsappAccounts';
import { requestWhatsappFile } from '../db/whatsapp/whatsappFiles';
import { WhatsappError } from '../connectors/whatsapp/errors';
import { fakePage, photo, row } from '../connectors/whatsapp/testing/fakePageSource';
import { runWhatsappSpec, type WhatsappDriverOptions, type WhatsappSourceSpec } from './whatsappSourceDriver';

const NOW = Date.UTC(2026, 8, 20);
const DAY = 86_400_000;
const ANA = '14155551234@s.whatsapp.net';
const FAMILY = '120363000000000001@g.us';
const sec = (ms: number): number => Math.floor(ms / 1000);

let dir: string;
let db: Db;
let spec: WhatsappSourceSpec;
let fake: ReturnType<typeof fakePage>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-driver-'));
  db = open(join(dir, 'brief.db'));
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: NOW - 365 * DAY,
    now: NOW,
  });
  const store = whatsappStoreFor(db, account.id)!;
  spec = {
    kind: 'whatsapp',
    sourceAccount: account,
    storeDir: join(dir, 'whatsapp', 'stores', store.account_id),
    storeEpoch: store.epoch,
    ownJid: '14155552699@s.whatsapp.net',
    backfillDays: 365,
    step: 'messages',
    browser: { endpoint: '', account: { provider: 'whatsapp', accountKey: account.key }, origins: {} as never },
  };
  fake = fakePage();
  fake.page.chat(ANA, 'Ana', [
    row(ANA, 'ana-old', { ts: sec(NOW - 400 * DAY) }),
    row(ANA, 'ana-1'),
    row(ANA, 'ana-2', { text: 'Yes, 8pm' }),
  ]);
  fake.page.chat(FAMILY, 'Ana', [row(FAMILY, 'fam-1', { text: 'Family lunch on Sunday?' })]);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function run(over: Partial<WhatsappSourceSpec> = {}, extra: Partial<WhatsappDriverOptions> = {}) {
  return runWhatsappSpec(
    db,
    { ...spec, ...over },
    {
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: join(dir, 'source-files', 'whatsapp'),
      now: () => NOW,
      source: fake.source,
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
    { body: string; edited_at: number | null; deleted_at: number | null; deletion_reason: string | null } | undefined;
const revisions = () => db.prepare('SELECT id, revision FROM source_records ORDER BY id').all();

// Value: protects=the retry unit of WhatsApp (make-source-imports-resilient D6, 10.4): a due set-aside chat, and the
// chat of a due set-aside message, are read again in the first read of the next check, and only after their wait;
// fails_when=a set-aside item is never read again, or is read again at each check; why_new=make-source-imports-resilient
// 10.4; seam=fake page source
describe('WhatsApp set-aside retry (make-source-imports-resilient 10.4)', () => {
  it('reads a due chat and the chat of a due message again, first, and nothing before the wait ends', async () => {
    const revisits: Array<readonly string[]> = [];
    const sync = fake.source.sync;
    fake.source.sync = (o = {}) => {
      revisits.push(o.revisit ?? []);
      return sync(o);
    };
    // The first check commits the marks of both chats.
    await run();
    recordSetAside(
      db,
      spec.sourceAccount.id,
      [
        { kind: 'chat', key: ANA, code: 'whatsapp-chat-unreadable' },
        {
          kind: 'message',
          key: JSON.stringify([FAMILY, 'fam-1']),
          containerKey: FAMILY,
          code: 'whatsapp-message-unreadable',
        },
      ],
      NOW,
    );
    await run();
    expect(revisits).toEqual([[], []]);
    await run({}, { now: () => NOW + SET_ASIDE_FIRST_WAIT_MS });
    expect(revisits.at(-1)).toEqual([ANA, FAMILY]);
    // The chat that opened leaves the list. The fake view cannot tell which rows it read: the message stays.
    expect(
      db.prepare('SELECT kind FROM source_set_aside_items WHERE account_id=?').pluck().all(spec.sourceAccount.id),
    ).toEqual(['message']);
  });
});

describe('WhatsApp messages step', () => {
  it('reads the page, then walks its view: direct and group chats inside the window', async () => {
    const result = await run();
    expect(result.walkComplete).toBe(true);
    expect(fake.page.calls.slice(0, 3)).toEqual(['sync', 'view', 'close']);
    expect(count('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?', ANA)).toBe(2);
    expect(message(ANA, 'ana-old')).toBeUndefined();
    expect(message(FAMILY, 'fam-1')?.body).toBe('Family lunch on Sunday?');
    expect(whatsappAccountCoverage(db, spec.sourceAccount.id)).toMatchObject({ walk_completed_at: NOW });
  });

  it('stores a group chat under its subject from the page, not under a member name', async () => {
    fake.page.groupNames = [{ jid: FAMILY, name: 'Family' }];
    await run();
    expect(
      db
        .prepare('SELECT kind,name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
        .get(spec.sourceAccount.id, FAMILY),
    ).toEqual({ kind: 'group', name: 'Family' });
  });

  it('the next check brings a new message, an edit and a deletion; a quiet re-check changes nothing', async () => {
    await run();
    fake.page.add(ANA, row(ANA, 'ana-3', { text: 'Running 10 min late' }));
    fake.page.add(ANA, row(ANA, 'ana-2', { text: 'Yes, 8:30pm', edited: 1, edited_ts: sec(NOW - 1800_000) }));
    fake.page.add(FAMILY, row(FAMILY, 'fam-1', { revoked: 1, deleted_at: sec(NOW - 1600_000) }));
    await run();
    expect(message(ANA, 'ana-3')?.body).toBe('Running 10 min late');
    expect(message(ANA, 'ana-2')).toMatchObject({ body: 'Yes, 8:30pm' });
    expect(message(FAMILY, 'fam-1')).toMatchObject({ deleted_at: NOW - 1600_000 });
    const before = revisions();
    await run();
    expect(revisions()).toEqual(before);
  });

  it('refuses a disabled account before reading the page', async () => {
    setSourceEnabled(db, spec.sourceAccount.id, false);
    await expect(run()).rejects.toThrow('stale-whatsapp-request');
    expect(fake.page.calls).toEqual([]);
  });

  it('reports a page that did not load as an unreachable check and keeps what earlier reads brought', async () => {
    await run();
    const sync = fake.source.sync;
    fake.source.sync = async () => {
      throw new WhatsappError('whatsapp-unreachable');
    };
    try {
      expect(await run()).toMatchObject({
        unreachable: true,
        accountOutcomes: [{ state: 'failed', errorCode: 'whatsapp-unreachable' }],
      });
    } finally {
      fake.source.sync = sync;
    }
    expect(count('SELECT count(*) n FROM whatsapp_messages')).toBe(3);
  });
});

describe('WhatsApp stars (consolidate-inbox-filters)', () => {
  const starred = (): number => count('SELECT count(*) n FROM whatsapp_starred_messages');

  it('publishes the starred facts the page shows, and none while the page cannot tell them', async () => {
    await run();
    expect(starred()).toBe(0);
    fake.page.stars = [{ chat_jid: ANA, msg_id: 'ana-1', starred_at: sec(NOW) }];
    await run();
    expect(starred()).toBe(1);
  });

  it('publishes nothing from a walk with a malformed starred row, and still imports the messages', async () => {
    fake.page.stars = [{ chat_jid: ANA, msg_id: '', starred_at: sec(NOW) }];
    await run();
    expect(starred()).toBe(0);
    expect(count('SELECT count(*) n FROM whatsapp_messages')).toBe(3);
  });
});

describe('WhatsApp older history', () => {
  it('asks chat by chat, records coverage, imports what arrives, and backs off a chat that does not answer', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-1'), row(ANA, 'ana-2')]);
    fake.page.older.set(ANA, [
      row(ANA, 'ana-older-1', { ts: sec(NOW - 30 * DAY) }),
      row(ANA, 'ana-older-2', { ts: sec(NOW - 31 * DAY) }),
    ]);
    fake.page.unanswered.add(FAMILY);
    await run({ backfillDays: 730 });
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    const id = spec.sourceAccount.id;
    expect(chatCoverage(db, id, ANA)).toMatchObject({ state: 'exhausted' });
    expect(count("SELECT count(*) n FROM whatsapp_messages WHERE message_id LIKE 'ana-older-%'")).toBe(2);
    expect(chatCoverage(db, id, FAMILY)).toMatchObject({ state: 'unanswered', attempts: 1 });
    // Within the backoff nothing is asked again.
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    expect(chatCoverage(db, id, FAMILY)).toMatchObject({ attempts: 1 });
  });

  // Value: protects=Settings says "waiting for your phone" only for a chat that waits for the phone, and counts a chat
  // whose older history could not be read, or that waits until the user reads it, apart; fails_when=a failed read or an
  // unread chat counts as a wait for the phone; why_new=make-source-imports-resilient 10.5; seam=fake page source
  it('counts a failed older-history read and an unread chat apart from a chat that waits for the phone', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    const DEE = '14155551236@s.whatsapp.net';
    fake.page.chat(DEE, 'Dee', [row(DEE, 'dee-1')]);
    fake.page.unanswered.add(FAMILY);
    const older = fake.source.olderHistory;
    fake.source.olderHistory = async (jid, requests, o) => {
      if (jid === ANA) throw new WhatsappError('whatsapp-chat-unread');
      // The phone gave nothing yet: Brief asks it again later.
      if (jid === DEE) return { requestsSent: 1, messagesAdded: 0, stop: 'no-messages-returned' };
      return older(jid, requests, o);
    };
    await run({ backfillDays: 730 });
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    expect(whatsappHistorySummary(db, spec.sourceAccount.id)).toEqual({
      chats: 3,
      reached: 0,
      exhausted: 0,
      pending: 0,
      unanswered: 1,
      failed: 1,
      unread: 1,
    });
  });

  // Value: protects=Settings says a WhatsApp import is waiting on the phone while it asks for older history (show-import-progress D5); fails_when=the history ask stops noting the wait or never clears it; why_new=the wait noted nothing; seam=none (withRunActivity)
  it('notes the wait on the phone while it asks for older history, and clears it after', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-1')]);
    await run({ backfillDays: 730 });
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => run({ step: 'history', backfillDays: 730, historyChats: 10 }),
    );
    const waits = notes.filter((n) => n.slowReason === 'waiting-on-phone');
    expect(waits[0]).toEqual({ accountId: spec.sourceAccount.id, slowReason: 'waiting-on-phone' });
    expect(notes.slice(notes.lastIndexOf(waits.at(-1)!) + 1).some((n) => n.clearSlow)).toBe(true);
  });

  // Value: protects=a waiting WhatsApp write ends an older-history turn at its next safe point (owner decision
  // 2026-12-08); fails_when=a turn asked to yield still asks the phone for the next chat, loses what the asked chat
  // brought, or does not say that it yielded; why_new=a history turn asked every chat of its dispatch before it yielded
  it('a turn asked to yield asks no next chat, imports what the asked chat brought, and says that it yielded', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-1'), row(ANA, 'ana-2')]);
    fake.page.older.set(ANA, [
      row(ANA, 'ana-older-1', { ts: sec(NOW - 30 * DAY) }),
      row(ANA, 'ana-older-2', { ts: sec(NOW - 31 * DAY) }),
    ]);
    fake.page.older.set(FAMILY, [row(FAMILY, 'fam-older-1', { ts: sec(NOW - 30 * DAY) })]);
    await run({ backfillDays: 730 });
    const id = spec.sourceAccount.id;
    const older = () => fake.page.calls.filter((call) => call.startsWith('older:'));
    // The write waits from the first ask to the phone on.
    const result = await run(
      { step: 'history', backfillDays: 730, historyChats: 10 },
      { yieldAsked: () => older().length > 0 },
    );
    expect(result.yielded).toBe(true);
    expect(older()).toHaveLength(1);
    const asked = older()[0]!.slice('older:'.length);
    const other = asked === ANA ? FAMILY : ANA;
    expect(chatCoverage(db, id, asked)).toMatchObject({ state: 'exhausted' });
    expect(chatCoverage(db, id, other)).toMatchObject({ state: 'pending' });
    expect(count("SELECT count(*) n FROM whatsapp_messages WHERE message_id LIKE '%-older-%'")).toBe(
      asked === ANA ? 2 : 1,
    );
    // The next turn asks the chat that the early end left.
    await run({ step: 'history', backfillDays: 730, historyChats: 10 });
    expect(older()).toEqual([`older:${asked}`, `older:${other}`]);
    expect(count("SELECT count(*) n FROM whatsapp_messages WHERE message_id LIKE '%-older-%'")).toBe(3);
  });

  it('a chat already older than the window is reached without asking', async () => {
    await run();
    await run({ step: 'history', historyChats: 10 });
    expect(chatCoverage(db, spec.sourceAccount.id, ANA)).toMatchObject({ state: 'reached' });
    expect(fake.page.calls).not.toContain(`older:${ANA}`);
  });
});

describe('WhatsApp media downloads', () => {
  const download = (id: string) =>
    db
      .prepare(
        `SELECT d.state, d.error_code code FROM whatsapp_attachment_downloads d JOIN whatsapp_attachments a ON a.id=d.attachment_id
         JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
      )
      .get(id);
  const attachmentId = (id: string): string =>
    (
      db
        .prepare(
          'SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?',
        )
        .get(id) as { id: string }
    ).id;

  it('downloads available media through the page and reports over-limit media as unavailable', async () => {
    fake.page.chat(ANA, 'Ana', [photo(ANA, 'ana-photo', NOW - DAY), photo(ANA, 'ana-video', NOW - DAY)]);
    fake.page.media.set('ana-photo', 'photo-bytes');
    fake.page.overLimit.add('ana-video');
    await run();
    await run({ step: 'files' });
    expect(download('ana-photo')).toEqual({ state: 'downloaded', code: null });
    expect(download('ana-video')).toEqual({ state: 'unavailable', code: 'whatsapp-media-over-limit' });
    const files = readdirSync(join(dir, 'source-files', 'whatsapp', spec.sourceAccount.id));
    expect(files).toHaveLength(1);
    expect(files.some((f) => f.includes('.staging'))).toBe(false);
  });

  it('expired media nobody requested is unavailable without asking the phone; an explicit request asks once', async () => {
    fake.page.chat(ANA, 'Ana', [photo(ANA, 'ana-photo', NOW - 35 * DAY)]);
    fake.page.expired.add('ana-photo');
    await run();
    await run({ step: 'files' });
    expect(download('ana-photo')).toEqual({ state: 'unavailable', code: 'whatsapp-media-expired' });
    expect(fake.page.rerequests).toEqual([]);
    expect(requestWhatsappFile(db, attachmentId('ana-photo'), NOW)).toBe(true);
    await run({ step: 'files', maxFileJobs: 1 });
    expect(download('ana-photo')).toEqual({ state: 'downloaded', code: null });
    expect(fake.page.rerequests).toEqual(['ana-photo']);
    const path = (
      db
        .prepare('SELECT relative_path p FROM whatsapp_attachment_downloads WHERE attachment_id=?')
        .get(attachmentId('ana-photo')) as { p: string }
    ).p;
    expect(readFileSync(join(dir, 'source-files', 'whatsapp', path), 'utf8')).toBe('reuploaded:ana-photo');
  });
});
