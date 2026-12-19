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
  setChatCoverage,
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

it('skips a direct message replay under a LID but keeps distinct messages and group IDs', async () => {
  await run();
  const lid = '12345678901@lid';
  fake.page.chat(lid, 'Ana', [row(lid, 'ana-1'), row(lid, 'ana-2', { ts: sec(NOW - DAY) }), row(lid, 'fam-1')]);
  await run();
  expect(message(lid, 'fam-1')).toBeDefined();
  expect(message(lid, 'ana-2')).toBeDefined();
  expect(message(lid, 'ana-1')).toBeUndefined();
  expect(message(ANA, 'ana-1')).toBeDefined();
});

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

  // Value: protects=latest accepted edit; fails_when=tied original times restore stale content; why_new=browser edit markers; seam=fake source
  it('keeps the accepted edit on conflicting equal times until a newer edit arrives', async () => {
    const edit = (text: string, offset: number) =>
      fake.page.add(ANA, row(ANA, 'ana-2', { edited: 1, edited_ts: sec(NOW) + offset, text }));
    edit('accepted', 0);
    await run();
    edit('stale', 0);
    await run({ reconcile: true });
    expect(message(ANA, 'ana-2')?.body).toBe('accepted');
    edit('new', 10);
    await run({ reconcile: true });
    expect(message(ANA, 'ana-2')?.body).toBe('new');
  });
  it('refreshes a quiet chat without advancing content progress past a deferred arrival', async () => {
    await run();
    const progress = () =>
      JSON.parse(
        db
          .prepare("SELECT checkpoint_json FROM source_checkpoints WHERE stream_id='whatsapp-web-v1'")
          .pluck()
          .get() as string,
      ).chats[ANA];
    const initial = progress();
    const view = fake.source.view.bind(fake.source);
    // WhatsApp's content mark includes the unread count. A read alone can change it.
    let mark = initial.mark + ':0';
    fake.source.view = () => {
      const reader = view();
      return {
        ...reader,
        pageChats: () =>
          reader.pageChats().map((c) => {
            if (c.jid !== ANA) return c;
            const quiet = {
              ...c,
              mark,
              unreadCount: 0,
              readBoundary: { msgId: 'ana-2', at: sec(NOW) },
              coveredIncomingIds: ['ana-2'],
            };
            delete quiet.readAt;
            return quiet;
          }),
      };
    };
    await run({}, { now: () => NOW + 1000 });
    expect(count('SELECT count(*) n FROM chat_read_observations WHERE read=1')).toBe(1);
    mark = 'deferred-arrival';
    await run({}, { now: () => NOW + 2000 });
    expect(progress()).toMatchObject({ mark: initial.mark, visited: initial.visited });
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
  it('revisits a listed recent gap with no stored span after backoff', async () => {
    const empty = '14555555555@lid';
    fake.page.chat(empty, 'Empty', []);
    await run();
    const view = fake.source.view.bind(fake.source);
    fake.source.view = () => {
      const reader = view();
      return {
        ...reader,
        chatSpans: () => reader.chatSpans().filter((c) => c.chat_jid !== empty),
        pageChats: () => reader.pageChats().map((c) => (c.jid === empty ? { ...c, historyPartial: true } : c)),
      };
    };
    setChatCoverage(db, spec.sourceAccount.id, empty, 'unanswered', {
      oldestAt: null,
      now: NOW,
      errorCode: 'whatsapp-recent-gap',
    });
    const retry = chatCoverage(db, spec.sourceAccount.id, empty)!.next_attempt_at!;
    await run({ step: 'history', historyChats: 10 });
    expect(fake.page.calls).not.toContain('older:' + empty);
    await run({ step: 'history', historyChats: 10 }, { now: () => retry });
    expect(fake.page.calls).toContain('older:' + empty);
  });

  // Value: protects=albums imported before migration 132 get their link; fails_when=no reread, a reread of a chat without
  // media, or a second reread; why_new=messaging-polish D2 backfill; seam=fake page source
  it('upgrade schedules one album reread per chat with media and no album key, once', async () => {
    fake.page.add(ANA, photo(ANA, 'ana-photo', NOW - 2 * DAY));
    await run();
    // The family chat ends its own older-history walk first, so only repairs ask for history below.
    await run({ step: 'history', historyChats: 10 });
    const checkpoint = () =>
      JSON.parse(
        db
          .prepare("SELECT checkpoint_json FROM source_checkpoints WHERE stream_id='whatsapp-web-v1'")
          .pluck()
          .get() as string,
      ) as { albumLinks?: true; chats: Record<string, { historyDue?: number; historyAnchor?: string }> };
    // A first walk reads every chat with the links: it schedules nothing.
    expect(checkpoint().albumLinks).toBe(true);
    expect(checkpoint().chats[ANA]?.historyDue).toBeUndefined();
    // A profile from before migration 132: its checkpoint has no marker, and an earlier walk left an anchor.
    db.prepare(
      "UPDATE source_checkpoints SET checkpoint_json=json_set(json_remove(checkpoint_json,'$.albumLinks'),?,'true_x_ANCHOR') WHERE stream_id='whatsapp-web-v1'",
    ).run('$.chats."' + ANA + '".historyAnchor');
    await run();
    expect(checkpoint().albumLinks).toBe(true);
    expect(checkpoint().chats[ANA]).toMatchObject({ historyDue: NOW, historyReason: 'gap' });
    // The reread starts again at the newest message, so it reaches the albums above the old anchor.
    expect(checkpoint().chats[ANA]?.historyAnchor).toBeUndefined();
    expect(checkpoint().chats[FAMILY]?.historyDue).toBeUndefined();
    fake.page.calls.length = 0;
    await run({ step: 'history', historyChats: 10 });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toEqual(['older:' + ANA]);
    // The reread saw every held message: the repair is done, and a later check schedules nothing again.
    expect(checkpoint().chats[ANA]?.historyDue).toBeUndefined();
    await run();
    fake.page.calls.length = 0;
    await run({ step: 'history', historyChats: 10 });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toEqual([]);
    expect(checkpoint().chats[ANA]?.historyDue).toBeUndefined();
  });

  // Value: protects=the one-time album reread ends (final review I1); fails_when=a chat stays in repair with 1 older-
  // history read each day because a held message never returns; why_new=messaging-polish D2 backfill; seam=fake page
  it('an album reread ends when 1 held message is never returned', async () => {
    fake.page.add(ANA, photo(ANA, 'ana-photo', NOW - 2 * DAY));
    await run();
    await run({ step: 'history', historyChats: 10 });
    const checkpoint = () =>
      JSON.parse(
        db
          .prepare("SELECT checkpoint_json FROM source_checkpoints WHERE stream_id='whatsapp-web-v1'")
          .pluck()
          .get() as string,
      ) as { chats: Record<string, { historyDue?: number; albumReread?: true }> };
    // The phone deleted ana-1 for the user: the page never serves it again, and Brief keeps it.
    const rows = fake.source.view().chatMessages(ANA);
    fake.page.chat(
      ANA,
      'Ana',
      rows.filter((r) => r.msg_id !== 'ana-1'),
    );
    // A profile from before migration 132: the next check schedules the album reread.
    db.prepare(
      "UPDATE source_checkpoints SET checkpoint_json=json_remove(checkpoint_json,'$.albumLinks') WHERE stream_id='whatsapp-web-v1'",
    ).run();
    await run();
    expect(checkpoint().chats[ANA]).toMatchObject({ historyDue: NOW, albumReread: true });
    fake.page.calls.length = 0;
    await run({ step: 'history', historyChats: 10 });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toEqual(['older:' + ANA]);
    // The attempt did not advance: the reread ends, though 1 held message is still missing.
    expect(checkpoint().chats[ANA]?.historyDue).toBeUndefined();
    expect(checkpoint().chats[ANA]?.albumReread).toBeUndefined();
    fake.page.calls.length = 0;
    await run({ step: 'history', historyChats: 10 }, { now: () => NOW + 2 * DAY });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toEqual([]);
  });

  it('requests only as many repairs as the worker can commit before yielding', async () => {
    await run();
    db.prepare(
      "UPDATE source_checkpoints SET checkpoint_json=json_set(checkpoint_json,?,0,?,0) WHERE stream_id='whatsapp-web-v1'",
    ).run('$.chats."' + ANA + '".historyDue', '$.chats."' + FAMILY + '".historyDue');
    fake.page.calls.length = 0;
    const result = await run({ step: 'history', historyChats: 2 }, { maxCommittedPages: 1 });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toHaveLength(1);
    expect(result.moreDue).toBe(true);
  });

  // Value: protects=deep history repair; fails_when=progress triggers a day of backoff; why_new=large chats require more than two pages; seam=fake source
  it('rotates a partially recovered chat and waits only after a stalled read', async () => {
    fake.page.add(ANA, row(ANA, 'ana-3'));
    await run();
    await run({ step: 'history' });
    db.prepare("UPDATE whatsapp_messages SET body='',body_status='failed' WHERE message_id IN ('ana-1','ana-2')").run();
    db.prepare(
      "UPDATE source_checkpoints SET checkpoint_json=json_remove(checkpoint_json,?) WHERE stream_id='whatsapp-web-v1'",
    ).run('$.chats."' + ANA + '".bodiesChecked');
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-3')]);
    await run();
    fake.page.older.set(ANA, [row(ANA, 'ana-2', { text: 'Restored first' })]);
    await run({ step: 'history' });
    expect(message(ANA, 'ana-2')?.body).toBe('Restored first');
    fake.page.older.set(ANA, []);
    fake.page.calls.length = 0;
    await run({ step: 'history' });
    await run({ step: 'history' });
    expect(fake.page.calls.filter((c) => c === 'older:' + ANA)).toHaveLength(1);
  });

  // Value: protects=repair inside reached coverage; fails_when=an old gap stays hidden or loops; why_new=legacy marks; seam=fake page source
  it('fills a legacy gap in reached history once and backs off an unavailable chat', async () => {
    await run();
    await run({ step: 'history' });
    db.prepare(
      "UPDATE source_checkpoints SET checkpoint_json=json_remove(checkpoint_json,?) WHERE stream_id='whatsapp-web-v1'",
    ).run('$.chats."' + ANA + '".bodiesChecked');
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-2', { text: 'Yes, 8pm' })]);
    await run();
    fake.page.unanswered.add(ANA);
    fake.page.calls.length = 0;
    await run({ step: 'history' });
    await run({ step: 'history' });
    expect(fake.page.calls.filter((c) => c === 'older:' + ANA)).toHaveLength(1);
    const repair = () =>
      JSON.parse(
        db
          .prepare("SELECT checkpoint_json FROM source_checkpoints WHERE stream_id='whatsapp-web-v1'")
          .pluck()
          .get() as string,
      ).chats[ANA];
    expect.soft(repair().historyReason).toBe('unavailable');
    const due = repair().historyDue;
    fake.page.unanswered.delete(ANA);
    fake.page.older.set(ANA, [row(ANA, 'ana-1', { text: 'Recovered 👋' })]);
    await expect(
      run(
        { step: 'history' },
        {
          now: () => NOW + 2 * DAY,
          afterAccept: async () => {
            throw new Error('interrupted');
          },
        },
      ),
    ).rejects.toThrow('interrupted');
    expect.soft(repair().historyDue).toBe(due);
    await run({ step: 'history' }, { now: () => NOW + 2 * DAY });
    expect(message(ANA, 'ana-1')?.body).toBe('Recovered 👋');
    const stable = revisions();
    await run({ reconcile: true });
    expect(revisions()).toEqual(stable);
  });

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

  it('reports more eligible history after a bounded batch and excludes backed-off chats', async () => {
    db.prepare('UPDATE whatsapp_account_coverage SET lower_bound=? WHERE account_id=?').run(
      NOW - 730 * DAY,
      spec.sourceAccount.id,
    );
    fake.page.chat(ANA, 'Ana', [row(ANA, 'ana-1')]);
    fake.page.unanswered.add(FAMILY);
    await run({ backfillDays: 730 });
    const request = { step: 'history' as const, backfillDays: 730, historyChats: 1 };
    expect((await run(request)).moreDue).toBe(true);
    expect((await run(request)).moreDue).toBeFalsy();
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toHaveLength(2);
  });

  it('resumes older messages for a listed chat after the worker lost its held rows', async () => {
    await run();
    fake.page.older.set(FAMILY, [row(FAMILY, 'before-restart', { ts: sec(NOW - 20 * DAY) })]);
    const view = fake.source.view.bind(fake.source);
    let cold = true;
    fake.source.view = () => {
      const reader = view();
      if (!cold) return reader;
      cold = false;
      return { ...reader, chatSpans: () => [], pageChats: () => reader.pageChats().filter((c) => c.jid === FAMILY) };
    };
    await run({ step: 'history' });
    expect(fake.page.calls.filter((call) => call.startsWith('older:'))).toEqual(['older:' + FAMILY]);
    expect(message(FAMILY, 'before-restart')).toBeDefined();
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
