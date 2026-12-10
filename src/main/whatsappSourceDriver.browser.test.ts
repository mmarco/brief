/**
 * The WhatsApp driver with the browser source client (add-browser-session-sources D5, D9 step 4, D14, task 9.3):
 * fixture pages of WhatsApp Web in a test Chromium, no helper and no store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { activateWhatsapp, whatsappStoreFor } from '../db/whatsapp/whatsappAccounts';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { attachBrowser, type AttachedBrowser, type Page } from '../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../shared/node/browser-session/errors';
import { startTestChromium, type TestChromium } from '../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../shared/node/browser-session/testing/fixturePageServer';
import { createWhatsappBrowserClient, heldWhatsappPage } from '../connectors/whatsapp/browser/client';
import {
  createWhatsappWebFixture,
  type WhatsappWebFixture,
} from '../connectors/whatsapp/browser/__fixtures__/whatsappWeb';
import { runWhatsappSpec, type WhatsappSourceSpec } from './whatsappSourceDriver';
import { WHATSAPP_WEB_STREAM } from '../connectors/whatsapp/web-connector';
import { effectiveMessageStarSql } from '../db/stars/messageStars';

const NOW = Date.now();
const DAY = 86_400_000;
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
const DEE = '15550005555@s.whatsapp.net';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let workDir: string;
let fixture: WhatsappWebFixture;
let paired: string | null;
let corrupt: boolean;
/** The page has another form of the chat model's mute, or of a message's star: Brief cannot read them. */
let noMute: boolean;
let noStar: boolean;
/** The chat list's chat model holds no loaded messages, or their stars in another form. */
let noLoaded: boolean;
let badLoaded: boolean;
let page: Page;
let db: Db;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => {
      const reply = await fixture.route(request);
      if (reply && corrupt && request.path.startsWith('/__fixture/wa/open'))
        return {
          ...reply,
          // A row whose React property `msg` has no key: its `data-id` alone is the bare id.
          body: String(reply.body).replace(/data-fixture-msg="[^"]*"/g, 'data-fixture-msg="{}"'),
        };
      if (reply && noMute) return { ...reply, body: String(reply.body).replace(/ data-fixture-mute="[^"]*"/g, '') };
      if (reply && noLoaded)
        return { ...reply, body: String(reply.body).replace(/ data-fixture-msgs=\\?"[^"\\]*\\?"/g, '') };
      if (reply && badLoaded && !request.path.startsWith('/__fixture/wa/open'))
        return {
          ...reply,
          body: String(reply.body).replace(/&#34;star&#34;:(true|false)/g, '&#34;star&#34;:&#34;x&#34;'),
        };
      if (reply && noStar && request.path.startsWith('/__fixture/wa/open'))
        return {
          ...reply,
          body: String(reply.body).replace(/&#34;star&#34;:(true|false)/g, '&#34;star&#34;:&#34;x&#34;'),
        };
      if (reply || request.provider !== 'whatsapp') return reply;
      return {
        type: 'text/html',
        body: '<!doctype html><canvas aria-label="Scan this QR code to link a device!"></canvas>',
      };
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-driver-browser-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  paired = '15550001234';
  corrupt = false;
  noMute = false;
  noStar = false;
  noLoaded = false;
  badLoaded = false;
  fixture = createWhatsappWebFixture({ number: () => paired, now: NOW });
  page = (await browser.newPage()).page;
  db = open(':memory:');
  workDir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-driver-work-'));
  return async () => {
    db.close();
    rmSync(workDir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

/** Makes a new binding, as a first sign-in on the browser path does: a new epoch and generation. */
function bind() {
  return activateWhatsapp(db, {
    e164: '+15550001234',
    rebind: true,
    ownJid: '15550001234@s.whatsapp.net',
    lowerBound: NOW - 365 * DAY,
    now: NOW,
  });
}

function harness(options: { chatsPerRead?: number; freshHeld?: boolean } = {}) {
  const account = bind();
  const spec = (over: Partial<WhatsappSourceSpec> = {}): WhatsappSourceSpec => {
    const store = whatsappStoreFor(db, account.id)!;
    const generation = getSourceConnection(db, account.id).generation;
    return {
      kind: 'whatsapp',
      sourceAccount: { ...account, generation },
      storeDir: join(workDir, 'work'),
      storeEpoch: store.epoch,
      ownJid: '15550001234@s.whatsapp.net',
      backfillDays: 365,
      step: 'messages',
      browser: {
        endpoint: '',
        account: { provider: 'whatsapp', accountKey: account.key },
        origins: server.origins('whatsapp'),
      },
      ...over,
    };
  };
  const run = (
    over: Partial<WhatsappSourceSpec> = {},
    hooks: { afterAccept?: () => Promise<void> } = {},
    budget: { maxCommittedPages?: number } = {},
  ) => {
    const s = spec(over);
    return runWhatsappSpec(db, s, {
      ...budget,
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: join(workDir, 'files'),
      ...(hooks.afterAccept ? { afterAccept: hooks.afterAccept } : {}),
      ...(options.chatsPerRead === undefined ? {} : { chatsPerRead: options.chatsPerRead }),
      source: createWhatsappBrowserClient(page, {
        origins: server.origins('whatsapp'),
        pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
        signal: new AbortController().signal,
        ownJid: '15550001234@s.whatsapp.net',
        loadTimeoutMs: 5_000,
        ...(options.freshHeld ? {} : { held: heldWhatsappPage(s.sourceAccount.id, s.sourceAccount.generation) }),
      }),
    });
  };
  return { account, run };
}

const count = (chat: string): number =>
  (db.prepare('SELECT count(*) n FROM whatsapp_messages WHERE chat_jid=?').get(chat) as { n: number }).n;
const message = (chat: string, id: string) =>
  db
    .prepare(
      `SELECT m.body, m.deleted_at, m.deletion_reason, r.state FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
       WHERE m.chat_jid=? AND m.message_id=?`,
    )
    .get(chat, id) as
    { body: string; deleted_at: number | null; deletion_reason: string | null; state: string } | undefined;
const total = (): number => (db.prepare('SELECT count(*) n FROM whatsapp_messages').get() as { n: number }).n;

describe.skipIf(process.platform === 'win32')('the WhatsApp driver with the browser source client (task 9.3)', () => {
  it('imports direct and group chats, and no Channel, status update, call event or poll', async () => {
    const h = harness();
    const result = await h.run();
    expect(result.walkComplete).toBe(true);
    expect(count(ANA)).toBe(3);
    expect(count(FAMILY)).toBe(2);
    expect(count(DEE)).toBe(1);
    expect(total()).toBe(6);
    expect(message(ANA, 'ANA3')).toBeUndefined();
    expect(message(FAMILY, 'FAM3')).toBeUndefined();
    expect(message(ANA, 'ANA1')?.body).toBe('Dinner at 8?');
  }, 60_000);

  it('a missing chat or message deletes nothing; a validated marker labels the held record Deleted at source', async () => {
    const h = harness();
    await h.run();
    // Dee's chat leaves the page, and 1 of Ana's messages is no longer shown.
    fixture.chats.splice(
      fixture.chats.findIndex((c) => c.jid === '15550005555@c.us'),
      1,
    );
    const ana = fixture.chat('15550002222@c.us');
    ana.messages.splice(
      ana.messages.findIndex((m) => m.id === 'ANA4'),
      1,
    );
    // WhatsApp shows "This message was deleted" on ANA1, and a marker on a message Brief never held.
    ana.messages[0]!.deleted = true;
    fixture.add('15550002222@c.us', { id: 'ANA5', at: NOW, deleted: true });
    // The real chat list has no chat id in its markup: the page has updated when Dee's row is gone.
    await page.waitForFunction(
      `![...document.querySelectorAll('#pane-side [data-testid="cell-frame-title"] span[title]')].some((e) => e.title === 'Dee')`,
    );
    await h.run();
    expect(message(DEE, 'DEE1')?.state).toBe('live');
    expect(message(ANA, 'ANA4')?.body).toBe('See you');
    expect(message(ANA, 'ANA1')).toMatchObject({ body: '', deletion_reason: 'sender-deleted' });
    expect(message(ANA, 'ANA1')?.deleted_at).not.toBeNull();
    expect(message(ANA, 'ANA5')).toBeUndefined();
  }, 60_000);

  it('a new generation walks again, and held records of the earlier generation stay', async () => {
    const h = harness();
    await h.run();
    const before = getSourceConnection(db, h.account.id).generation;
    // Sign in again on a new binding: WhatsApp Web now shows only the newest message of each chat.
    bind();
    expect(getSourceConnection(db, h.account.id).generation).toBeGreaterThan(before);
    for (const chat of fixture.chats) chat.messages.splice(0, chat.messages.length - 1);
    await page.reload();
    const result = await h.run();
    expect(result.walkComplete).toBe(true);
    expect(total()).toBe(6);
    expect(message(ANA, 'ANA1')?.state).toBe('live');
  }, 60_000);

  it('reads an acknowledged outgoing message after a restart when its chat list mark did not change', async () => {
    fixture.add('15550002222@c.us', { id: 'ANAACK', at: NOW, text: 'On my way', fromMe: true, pending: true });
    const h = harness({ freshHeld: true });
    const checkpoint = () =>
      JSON.parse(
        db
          .prepare('SELECT checkpoint_json FROM source_checkpoints WHERE stream_id=?')
          .pluck()
          .get(WHATSAPP_WEB_STREAM) as string,
      ) as { chats: Record<string, { mark: string; pendingAck?: boolean }> };

    await h.run();
    expect(message(ANA, 'ANAACK')).toBeUndefined();
    const mark = checkpoint().chats[ANA]?.mark;
    expect(checkpoint().chats[ANA]?.pendingAck).toBe(true);
    const before = fixture.opened().get('15550002222@c.us') ?? 0;

    fixture.acknowledge();
    await page.reload();
    await h.run();
    expect(fixture.opened().get('15550002222@c.us')).toBe(before + 1);
    expect(message(ANA, 'ANAACK')).toBeDefined();
    expect(checkpoint().chats[ANA]).toMatchObject({ mark });
    expect(checkpoint().chats[ANA]?.pendingAck).toBeUndefined();
  }, 60_000);

  it('a changed page gives Brief needs an update and stores nothing', async () => {
    const h = harness();
    corrupt = true;
    await expect(h.run()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(total()).toBe(0);
  }, 60_000);

  it('a lost session gives Sign-in needed and keeps every record', async () => {
    const h = harness();
    await h.run();
    paired = null;
    await page.reload();
    await expect(h.run()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(total()).toBe(6);
  }, 60_000);

  it('a check reads its due chats in small batches and commits each batch before it opens the next chat', async () => {
    // The real account (2026-12-06): 241 due chats, 50 opened before the first commit took more than 5 minutes, and
    // a yield of the page ended each run before its import, so WhatsApp added nothing in 4 runs.
    const h = harness({ chatsPerRead: 1 });
    const openedAtCommit: number[] = [];
    const result = await h.run(
      {},
      {
        afterAccept: async () => {
          openedAtCommit.push(fixture.opened().size);
        },
      },
    );
    expect(total()).toBe(6);
    // The first chat's batch commits while only 1 chat is open; the walk completes after the last batch only.
    expect(openedAtCommit.slice(0, 2)).toEqual([1, 1]);
    expect(result.walkComplete).toBe(true);
  }, 60_000);

  it('the first walk completes only when no due chat is left, not with an older-history import', async () => {
    // The real account (2026-12-06): an older-history request after the first batch imported the held reads and
    // marked the walk complete with 73 of 295 chats read.
    const h = harness({ chatsPerRead: 1 });
    const phase = () =>
      db
        .prepare("SELECT json_extract(checkpoint_json,'$.phase') FROM source_checkpoints WHERE stream_id=?")
        .pluck()
        .get(WHATSAPP_WEB_STREAM);
    // A dispatch with a page budget reads 1 batch and says that more chats are due.
    const first = await h.run({}, {}, { maxCommittedPages: 25 });
    expect(first.moreDue).toBe(true);
    expect(first.walkComplete).toBe(false);
    const history = await h.run({ step: 'history' });
    expect(history.walkComplete).toBe(false);
    expect(phase()).toBe('walk');
    const rest = await h.run();
    expect(rest.walkComplete).toBe(true);
    expect(phase()).toBe('done');
    expect(total()).toBe(6);
  }, 60_000);

  it('progress commits with the records of each chat and resumes after a stop without opening a chat again', async () => {
    const h = harness();
    let accepted = 0;
    await expect(
      h.run(
        {},
        {
          afterAccept: async () => {
            accepted += 1;
            // The start batch and the first chat's batch are committed; then the run stops.
            if (accepted === 2) throw new Error('stopped');
          },
        },
      ),
    ).rejects.toThrow('stopped');
    const first = total();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(6);
    const opened = new Map(fixture.opened());
    await h.run();
    expect(total()).toBe(6);
    // No chat opens again: the committed chat (the newest, Dee) has its mark, and the others were read by this worker
    // with the same chat list entry, so the run imports what was read (a run that gave the page to another source).
    expect(fixture.opened()).toEqual(opened);
  }, 60_000);

  const muteOf = (chat: string) =>
    db.prepare('SELECT mute_state state, mute_until until FROM whatsapp_chats WHERE chat_jid=?').get(chat) as {
      state: string | null;
      until: number | null;
    };
  const stars = (): string[] =>
    db.prepare('SELECT msg_id FROM whatsapp_starred_messages ORDER BY msg_id').pluck().all() as string[];
  const starsKnown = (): boolean => !!db.prepare('SELECT 1 FROM whatsapp_starred_state').get();

  it('stores each chat mute that the chat list shows; an expired mute is not muted', async () => {
    const until = Math.floor((NOW + 2 * DAY) / 1000);
    fixture.chat('15550002222@c.us').muteExpiration = until;
    fixture.chat('120363001@g.us').muteExpiration = -1;
    fixture.chat('15550005555@c.us').muteExpiration = Math.floor((NOW - DAY) / 1000);
    const h = harness();
    await h.run();
    expect(muteOf(ANA)).toEqual({ state: 'until', until: until * 1000 });
    expect(muteOf(FAMILY)).toEqual({ state: 'permanent', until: null });
    expect(muteOf(DEE)).toEqual({ state: 'unmuted', until: null });
    // The user unmutes Ana's chat in WhatsApp: the next check stores it.
    fixture.mute('15550002222@c.us', 0);
    await page.reload();
    await h.run();
    expect(muteOf(ANA)).toEqual({ state: 'unmuted', until: null });
  }, 60_000);

  it('a mute that the page does not show in a known form leaves the stored mute, and is never "not muted"', async () => {
    noMute = true;
    fixture.chat('120363001@g.us').muteExpiration = -1;
    const h = harness();
    await h.run();
    expect(muteOf(FAMILY)).toEqual({ state: null, until: null });
    noMute = false;
    await page.reload();
    await h.run();
    expect(muteOf(FAMILY)).toEqual({ state: 'permanent', until: null });
    noMute = true;
    fixture.mute('120363001@g.us', 0);
    await page.reload();
    await h.run();
    expect(muteOf(FAMILY)).toEqual({ state: 'permanent', until: null });
  }, 60_000);

  it('stores the stars of the messages it reads, and a star added or removed at the next read of that chat', async () => {
    fixture.chat('15550002222@c.us').messages.find((m) => m.id === 'ANA2')!.starred = true;
    fixture.chat('120363001@g.us').messages.find((m) => m.id === 'FAM1')!.starred = true;
    const h = harness();
    await h.run();
    expect(stars()).toEqual(['ANA2', 'FAM1']);
    expect(starsKnown()).toBe(true);
    // In WhatsApp the user unstars ANA2 and stars ANA4; then a new message arrives, so the check reads the chat again.
    fixture.star('15550002222@c.us', 'ANA2', false);
    fixture.star('15550002222@c.us', 'ANA4', true);
    fixture.add('15550002222@c.us', { id: 'ANA6', at: NOW, text: 'On my way', senderName: 'Ana' });
    await page.reload();
    await h.run();
    expect(stars()).toEqual(['ANA4', 'FAM1']);
    // The stars feature shows them: the effective star of each held record.
    const shown = (id: string) =>
      db
        .prepare(
          `SELECT ${effectiveMessageStarSql('m.record_id', 'whatsapp')} FROM whatsapp_messages m WHERE m.message_id=?`,
        )
        .pluck()
        .get(id);
    expect([shown('ANA2'), shown('ANA4'), shown('FAM1'), shown('ANA1')]).toEqual([0, 1, 1, 0]);
  }, 60_000);

  it('a star that the page does not show in a known form changes no stored star, and stars stay unknown', async () => {
    noStar = true;
    badLoaded = true;
    fixture.chat('15550002222@c.us').messages.find((m) => m.id === 'ANA2')!.starred = true;
    const h = harness();
    await h.run();
    expect(total()).toBe(6);
    expect(stars()).toEqual([]);
    expect(starsKnown()).toBe(false);
  }, 60_000);

  // Value: protects=a star changed in a quiet chat reaches Brief from the chat list's loaded messages, with no chat
  // opened; fails_when=the star waits for the chat's next message, or the read opens the chat
  it('a star added in a quiet chat reaches Brief at the next chat list read, and no chat opens', async () => {
    const h = harness();
    await h.run();
    expect(stars()).toEqual([]);
    const opened = new Map(fixture.opened());
    fixture.star('15550002222@c.us', 'ANA2', true);
    await page.reload();
    await h.run();
    expect(stars()).toEqual(['ANA2']);
    expect(new Map(fixture.opened())).toEqual(opened);
  }, 60_000);

  it('a star removed in a quiet chat is removed at the next chat list read', async () => {
    fixture.chat('15550002222@c.us').messages.find((m) => m.id === 'ANA2')!.starred = true;
    const h = harness();
    await h.run();
    expect(stars()).toEqual(['ANA2']);
    const opened = new Map(fixture.opened());
    fixture.star('15550002222@c.us', 'ANA2', false);
    await page.reload();
    await h.run();
    expect(stars()).toEqual([]);
    expect(new Map(fixture.opened())).toEqual(opened);
  }, 60_000);

  it('a loaded message that Brief does not hold gets no star, also after a restart of the worker', async () => {
    const h = harness();
    await h.run();
    // A restarted worker holds no read of any chat: the list's stars apply to held records only.
    const generation = getSourceConnection(db, h.account.id).generation;
    heldWhatsappPage(h.account.id, generation).chats.clear();
    fixture.star('15550002222@c.us', 'ANA3', true); // a call event: never imported
    fixture.star('15550002222@c.us', 'ANA4', true);
    await page.reload();
    await h.run();
    expect(message(ANA, 'ANA3')).toBeUndefined();
    expect(stars()).toEqual(['ANA4']);
  }, 60_000);

  it('loaded messages that the chat model does not show in a known form change no stored star', async () => {
    fixture.chat('15550002222@c.us').messages.find((m) => m.id === 'ANA2')!.starred = true;
    const h = harness();
    await h.run();
    expect(stars()).toEqual(['ANA2']);
    fixture.star('15550002222@c.us', 'ANA2', false);
    noLoaded = true;
    await page.reload();
    await h.run();
    expect(stars()).toEqual(['ANA2']);
    noLoaded = false;
    badLoaded = true;
    await page.reload();
    await h.run();
    expect(stars()).toEqual(['ANA2']);
  }, 60_000);
});
