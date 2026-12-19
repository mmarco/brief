/**
 * Messages and WhatsApp unread starts (complete-uat-ws02-inbox-unread-attention D1, D3): one fixed start per account,
 * recorded at its first activation as activation − 7 days, and never moved again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../imessage/imessageAccounts';
import { activateWhatsapp } from '../whatsapp/whatsappAccounts';
import { beginSourceDisconnect, finishSourceAccountDeletion } from '../source/sourceRetention';
import { getSourceConnection } from '../source/sourceAccounts';
import { CHAT_UNREAD_SEED_MS, chatUnreadStartsOf, recordChatUnreadStart } from './chatUnreadStarts';
import { indexAll, seedRecord } from '../rag/testing';
import { readStateParams, setRecordRead, UNREAD_SQL } from './recordReadState';
import { inboxAccountCounts } from './inboxMembership';
import { inboxFilterCounts } from './inboxFilterCounts';
import { listInboxConversations } from './inboxConversations';
import { listInboxSource } from '../source/sourceInspection';
import { listRecords } from '../recordListing';
import { countRecords } from '../recordCounts';

const T = Date.UTC(2026, 9, 1, 12);
const DAY = 86_400_000;

let db: Db;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T);
  db = open(':memory:');
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

const startOf = (accountId: string) => chatUnreadStartsOf(db, [accountId]).get(accountId);
const rows = () =>
  db.prepare('SELECT account_id,starts_at,origin,recorded_at FROM chat_unread_starts ORDER BY account_id').all();
const imessage = (now: number) => activateImessage(db, IMESSAGE_FIXTURE_STORE, now - 365 * DAY, now);
const whatsapp = (e164: string, now: number) =>
  activateWhatsapp(db, {
    e164,
    rebind: true,
    ownJid: `${e164.slice(1)}@s.whatsapp.net`,
    lowerBound: now - 365 * DAY,
    now,
  });

describe('chat unread starts', () => {
  // Value: protects=REV-35's seed: the first activation fixes the start at activation − 7 days, once; fails_when=a later activation moves it, or the start is not recorded at all; why_new=durable unread replaces the rolling window; seam=activateImessage/activateWhatsapp
  it('activation records the start once', () => {
    expect(CHAT_UNREAD_SEED_MS).toBe(604_800_000);
    const im = imessage(T);
    const wa = whatsapp('+14155552671', T);
    imessage(T + 10 * DAY);
    whatsapp('+14155552671', T + 10 * DAY);
    expect(startOf(im.id)).toBe(T - 7 * DAY);
    expect(startOf(wa.id)).toBe(T - 7 * DAY);
    expect(rows()).toEqual(
      [im.id, wa.id]
        .sort()
        .map((account_id) => ({ account_id, starts_at: T - 7 * DAY, origin: 'connect', recorded_at: T })),
    );
  });

  // Value: protects=REV-36: Reimport, a keep-Disconnect and reconnect, and a same-number relink never move the start; fails_when=any re-activation path reseeds; why_new=durable unread; seam=activation
  it('Reimport, keep-Disconnect reconnect and same-number WhatsApp relink keep the start', () => {
    const im = imessage(T);
    const wa = whatsapp('+14155552671', T);
    // Reimport is the same action as Connect.
    expect(imessage(T + DAY).id).toBe(im.id);
    // Disconnect keeping data, then reconnect.
    beginSourceDisconnect(db, 'imessage', 'keep');
    expect(getSourceConnection(db, im.id).enabled).toBe(0);
    expect(imessage(T + 20 * DAY).id).toBe(im.id);
    // The same number on a new pairing store keeps its account id.
    expect(whatsapp('+14155552671', T + 30 * DAY).id).toBe(wa.id);
    expect([startOf(im.id), startOf(wa.id)]).toEqual([T - 7 * DAY, T - 7 * DAY]);
    expect(rows()).toHaveLength(2);
  });

  // Value: protects=D3 (user decision 2026-10-19: never reseed): account Delete keeps the start and a reconnect reuses it; fails_when=chat_unread_starts joins ACCOUNT_STATE_TABLES or reconnect inserts a new start; why_new=Review Focus "Delete then reconnect"; seam=beginSourceDisconnect -> finishSourceAccountDeletion
  it('account Delete keeps the start and reconnect reuses it', () => {
    const im = imessage(T);
    beginSourceDisconnect(db, 'imessage', 'delete');
    finishSourceAccountDeletion(db, 'imessage', im.id);
    expect(getSourceConnection(db, im.id).phase).toBe('idle');
    expect(startOf(im.id)).toBe(T - 7 * DAY);
    const again = imessage(T + 40 * DAY);
    expect(again.id).toBe(im.id);
    expect(startOf(again.id)).toBe(T - 7 * DAY);
    expect(rows()).toEqual([{ account_id: im.id, starts_at: T - 7 * DAY, origin: 'connect', recorded_at: T }]);
  });

  // Value: protects=spec "Delete and reconnect never reseed" for a WhatsApp number: account Delete keeps the number's start and linking the same number again reuses it; fails_when=WhatsApp's retention or activation removes or reseeds the start; why_new=task 2 review (finding 3); seam=beginSourceDisconnect -> finishSourceAccountDeletion -> activateWhatsapp
  it('WhatsApp account Delete keeps the start and linking the same number again reuses it', () => {
    const wa = whatsapp('+14155552671', T);
    beginSourceDisconnect(db, 'whatsapp', 'delete');
    finishSourceAccountDeletion(db, 'whatsapp', wa.id);
    expect(getSourceConnection(db, wa.id).phase).toBe('idle');
    expect(startOf(wa.id)).toBe(T - 7 * DAY);
    const again = whatsapp('+14155552671', T + 40 * DAY);
    expect(again.id).toBe(wa.id);
    expect(startOf(again.id)).toBe(T - 7 * DAY);
    expect(rows()).toEqual([{ account_id: wa.id, starts_at: T - 7 * DAY, origin: 'connect', recorded_at: T }]);
  });

  // Value: protects=a start belongs to one account: a different WhatsApp number is a new account with its own start; fails_when=starts are keyed by source rather than account; why_new=durable unread; seam=activateWhatsapp
  it('a different WhatsApp number gets its own start', () => {
    const first = whatsapp('+14155552671', T);
    const second = whatsapp('+14155552672', T + 5 * DAY);
    expect(second.id).not.toBe(first.id);
    expect(startOf(first.id)).toBe(T - 7 * DAY);
    expect(startOf(second.id)).toBe(T + 5 * DAY - 7 * DAY);
  });

  // Value: protects=Review Focus "A missing start row must bind +∞": an account without a row has no default-unread message, never a rolling window; fails_when=the lookup falls back to now − 7 d; why_new=durable unread; seam=none
  it('a missing row maps to MAX_SAFE_INTEGER', () => {
    const im = imessage(T);
    const starts = chatUnreadStartsOf(db, [im.id, 'no-such-account']);
    expect(starts.get(im.id)).toBe(T - 7 * DAY);
    expect(starts.get('no-such-account')).toBe(Number.MAX_SAFE_INTEGER);
    expect(chatUnreadStartsOf(db, []).size).toBe(0);
    // Recording again is ignored.
    recordChatUnreadStart(db, im.id, T + 99 * DAY);
    expect(startOf(im.id)).toBe(T - 7 * DAY);
  });
});

describe('an account without an unread start', () => {
  // Value: protects=Review Focus "A missing start row must bind +∞" at every reader, not only the lookup map: the SQL fallback in chatUnreadStartSql reads no default-unread message, and a Brief unread choice still counts; fails_when=the SQL fallback becomes a rolling window, 0 or NULL-unsafe; why_new=task 2 review (finding 1); seam=the seed's start row deleted
  it('reads none of its messages unread by default anywhere, and a Brief unread choice still counts', async () => {
    const incoming = (key: string, timestamp: number) =>
      seedRecord(db, 'whatsapp', key, {
        edit: (p) => {
          if (p.source === 'whatsapp') {
            p.timestamp = timestamp;
            p.direction = 'incoming';
          }
        },
      });
    const recent = incoming('recent', T - 60_000);
    const older = incoming('older', T - 20 * DAY);
    const account = recent.account_id;
    // seedRecord gives the account a start as activation would; remove it: the race before activation commits.
    db.prepare('DELETE FROM chat_unread_starts WHERE account_id=?').run(account);
    await indexAll(db);
    const unreadSql = () =>
      db
        .prepare(
          `SELECT m.record_id id,${UNREAD_SQL.whatsapp} unread FROM whatsapp_messages m WHERE m.account_id=@account ORDER BY id`,
        )
        .all(readStateParams(account));
    const read = () => ({
      sql: unreadSql(),
      counts: inboxAccountCounts(db, { unread: true }).find((c) => c.accountId === account)?.count,
      filters: inboxFilterCounts(db, T).find((c) => c.accountId === account)?.unread,
      page: listInboxConversations(db, { source: 'whatsapp', accountId: account, unread: true, limit: 25 }, T)
        .messageCount,
      list: listInboxSource(db, { source: 'whatsapp', accountId: account, unread: true, limit: 50 }, T).rows.map(
        (r) => r.id,
      ),
      records: listRecords(db, { unread: true, sources: ['whatsapp'], limit: 50 }).records.map((r) => r.recordId),
      counted: countRecords(db, { unread: true, sources: ['whatsapp'] }, 'source', 20, 'UTC').total,
    });
    expect(read()).toEqual({
      sql: [
        { id: older.id, unread: 0 },
        { id: recent.id, unread: 0 },
      ],
      counts: 0,
      filters: 0,
      page: 0,
      list: [],
      records: [],
      counted: 0,
    });
    // A Brief unread choice wins without a start.
    setRecordRead(db, older.id, false, T);
    expect(read()).toEqual({
      sql: [
        { id: older.id, unread: 1 },
        { id: recent.id, unread: 0 },
      ],
      counts: 1,
      filters: 1,
      page: 1,
      list: [older.id],
      records: [older.id],
      counted: 1,
    });
  });
});
