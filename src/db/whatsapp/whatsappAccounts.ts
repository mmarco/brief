/**
 * WhatsApp accounts and their Brief-owned wacli stores (add-whatsapp-source).
 *
 * An account is the paired phone number, keyed `whatsapp:<E.164>`. Several
 * run side by side: activating one never touches another (`activateAccount`).
 * Nothing here enables an account on its own; activateWhatsapp runs only after
 * an explicit Add WhatsApp account or Link again whose pairing named the
 * number.
 *
 * whatsapp_stores binds an account to the private store directory Brief runs
 * wacli against. `store_epoch` changes whenever a NEW store backs the account
 * (reconnect after a Disconnect deleted the old one), which is what makes the
 * walk's row cursor start over: row ids belong to one store.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { requireSource } from '../../source/contract';
import { recordChatUnreadStart } from '../inbox/chatUnreadStarts';

export const WHATSAPP_KEY_PREFIX = 'whatsapp:';
export interface WhatsappSourceAccount {
  id: string;
  key: string;
  generation: number;
}
export type WhatsappLinkState = 'pairing' | 'linked' | 'logged-out';
export interface WhatsappStoreRow {
  store_id: string;
  account_id: string | null;
  store_epoch: string;
  own_jid: string | null;
  own_lid: string | null;
  link_state: WhatsappLinkState;
  created_at: number;
  linked_at: number | null;
}
export type ChatCoverageState = 'pending' | 'reached' | 'exhausted' | 'unanswered';

/** `whatsapp:+14155552671` from an E.164 number. */
export function whatsappAccountKey(e164: string): string {
  requireSource(/^\+\d{6,16}$/.test(e164), 'invalid-whatsapp-number');
  return `${WHATSAPP_KEY_PREFIX}${e164}`;
}
/** The number an account key names. */
export function whatsappNumber(accountKey: string): string {
  return accountKey.startsWith(WHATSAPP_KEY_PREFIX) ? accountKey.slice(WHATSAPP_KEY_PREFIX.length) : accountKey;
}

export function whatsappAccounts(db: Db): SourceAccount[] {
  return stmt(
    db,
    "SELECT * FROM source_accounts WHERE source='whatsapp' ORDER BY account_key",
  ).all() as SourceAccount[];
}
export function enabledWhatsappAccounts(db: Db): SourceAccount[] {
  return whatsappAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
export function whatsappAccountByKey(db: Db, key: string): SourceAccount | undefined {
  return stmt(db, "SELECT * FROM source_accounts WHERE source='whatsapp' AND account_key=?").get(key) as
    SourceAccount | undefined;
}

// ─── stores ────────────────────────────────────────────────────────────────

/** A new store directory about to pair; no account yet. */
export function createPairingStore(db: Db, now: number): WhatsappStoreRow {
  const row: WhatsappStoreRow = {
    store_id: randomUUID(),
    account_id: null,
    store_epoch: randomUUID(),
    own_jid: null,
    own_lid: null,
    link_state: 'pairing',
    created_at: now,
    linked_at: null,
  };
  stmt(
    db,
    'INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,own_lid,link_state,created_at,linked_at) VALUES(?,?,?,?,?,?,?,?)',
  ).run(
    row.store_id,
    row.account_id,
    row.store_epoch,
    row.own_jid,
    row.own_lid,
    row.link_state,
    row.created_at,
    row.linked_at,
  );
  return row;
}
export function whatsappStore(db: Db, storeId: string): WhatsappStoreRow | undefined {
  return stmt(db, 'SELECT * FROM whatsapp_stores WHERE store_id=?').get(storeId) as WhatsappStoreRow | undefined;
}
export function whatsappStoreFor(db: Db, accountId: string): WhatsappStoreRow | undefined {
  return stmt(db, 'SELECT * FROM whatsapp_stores WHERE account_id=?').get(accountId) as WhatsappStoreRow | undefined;
}
/**
 * Stores bound to no account: left pairing by a crash or a cancelled pairing,
 * or replaced by a new link and not yet removed. Boot unlinks and removes them.
 */
export function unboundWhatsappStores(db: Db): WhatsappStoreRow[] {
  return stmt(
    db,
    'SELECT * FROM whatsapp_stores WHERE account_id IS NULL ORDER BY created_at',
  ).all() as WhatsappStoreRow[];
}
/** Forget a store row (its directory is gone, or the pairing was abandoned). */
export function forgetWhatsappStore(db: Db, storeId: string): void {
  stmt(db, 'DELETE FROM whatsapp_stores WHERE store_id=?').run(storeId);
}
/**
 * WhatsApp revoked the store a worker was reading. Scoped to that store's
 * epoch: a late report from a replaced store never marks a new link lost.
 */
export function markWhatsappLinkLost(db: Db, accountId: string, storeEpoch: string): void {
  stmt(db, "UPDATE whatsapp_stores SET link_state='logged-out' WHERE account_id=? AND store_epoch=?").run(
    accountId,
    storeEpoch,
  );
}

/**
 * Enable the account for `e164` and bind `storeId` to it, after a pairing that
 * named that number. An account already backed by another store keeps its
 * records; the new store gets a new epoch. The old store is unbound, not
 * forgotten: its row stays until its directory (session keys and mirror) is
 * gone, so a crash before removal leaves it for boot's cleanup
 * (unboundWhatsappStores). Refused while the account's deletion is pending.
 */
export function activateWhatsapp(
  db: Db,
  o: { e164: string; storeId: string; ownJid: string; ownLid?: string; lowerBound: number; now: number },
): WhatsappSourceAccount {
  return db
    .transaction(() => {
      const store = whatsappStore(db, o.storeId);
      requireSource(store, 'unknown-whatsapp-store');
      requireSource(
        !o.ownLid || (/^[0-9]+@lid$/.test(o.ownLid) && (!store.own_lid || store.own_lid === o.ownLid)),
        'whatsapp-own-lid-conflict',
      );
      const key = whatsappAccountKey(o.e164);
      const { account, connection } = activateAccount(db, 'whatsapp', key, o.e164, 'whatsapp-cleanup-pending');
      requireSource(store.account_id === null || store.account_id === account.id, 'whatsapp-store-bound-elsewhere');
      const previous = whatsappStoreFor(db, account.id);
      const newStore = !!previous && previous.store_id !== o.storeId;
      if (newStore) stmt(db, 'UPDATE whatsapp_stores SET account_id=NULL WHERE store_id=?').run(previous.store_id);
      // A new store fences every run still reading the old one, as Disconnect does: its next write fails the generation check.
      const live = newStore ? setSourceEnabled(db, account.id, true) : connection;
      stmt(
        db,
        "UPDATE whatsapp_stores SET account_id=?,own_jid=?,own_lid=COALESCE(?,own_lid),link_state='linked',linked_at=? WHERE store_id=?",
      ).run(account.id, o.ownJid, o.ownLid ?? null, o.now, o.storeId);
      // Linking again with a wider window: chats that reached the old start must ask for the newly included history.
      const before = whatsappAccountCoverage(db, account.id)?.lower_bound;
      const widened = before != null && o.lowerBound < before;
      if (widened) reopenChatCoverage(db, account.id, o.now);
      // A new store walks again, and a wider window reaches further: neither is complete until that walk finishes.
      if (newStore || widened)
        stmt(db, 'UPDATE whatsapp_account_coverage SET walk_completed_at=NULL WHERE account_id=?').run(account.id);
      stmt(
        db,
        `INSERT INTO whatsapp_account_coverage(account_id,lower_bound) VALUES(?,?)
      ON CONFLICT(account_id) DO UPDATE SET lower_bound=excluded.lower_bound`,
      ).run(account.id, o.lowerBound);
      // The first link fixes the account's unread start (chatUnreadStarts.ts); a relink of the same number keeps it.
      recordChatUnreadStart(db, account.id, o.now);
      return { id: account.id, key: account.account_key, generation: live.generation };
    })
    .immediate();
}

/** Helper-authenticated own LID, accepted only for the still-linked exact account and store epoch. */
export function captureWhatsappOwnLid(
  db: Db,
  input: { accountId: string; accountGeneration: number; storeBinding: string; accountJid: string; linkedLid: string },
): boolean {
  if (!/^[1-9][0-9]{5,15}@s\.whatsapp\.net$/.test(input.accountJid) || !/^[0-9]+@lid$/.test(input.linkedLid))
    return false;
  return db
    .transaction(() => {
      const connection = getSourceConnection(db, input.accountId);
      const store = whatsappStoreFor(db, input.accountId);
      if (
        !connection.enabled ||
        connection.phase !== 'idle' ||
        connection.generation !== input.accountGeneration ||
        !store ||
        store.link_state !== 'linked' ||
        store.store_epoch !== input.storeBinding ||
        store.own_jid !== input.accountJid
      )
        return false;
      if (store.own_lid) return store.own_lid === input.linkedLid;
      return (
        stmt(
          db,
          'UPDATE whatsapp_stores SET own_lid=? WHERE store_id=? AND account_id=? AND store_epoch=? AND own_jid=? AND own_lid IS NULL',
        ).run(input.linkedLid, store.store_id, input.accountId, input.storeBinding, input.accountJid).changes === 1
      );
    })
    .immediate();
}

export interface WhatsappAccountCoverage {
  account_id: string;
  lower_bound: number | null;
  walk_completed_at: number | null;
  last_success_at: number | null;
}
export function whatsappAccountCoverage(db: Db, accountId: string): WhatsappAccountCoverage | undefined {
  return stmt(db, 'SELECT * FROM whatsapp_account_coverage WHERE account_id=?').get(accountId) as
    WhatsappAccountCoverage | undefined;
}
/** A walk finished: fenced by generation so a disconnected import cannot claim completion. */
export function finishWhatsappWalk(db: Db, accountId: string, generation: number, now: number): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    stmt(
      db,
      `INSERT INTO whatsapp_account_coverage(account_id,walk_completed_at,last_success_at) VALUES(?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET walk_completed_at=coalesce(walk_completed_at,excluded.walk_completed_at),last_success_at=excluded.last_success_at`,
    ).run(accountId, now, now);
  }).immediate();
}

// ─── older history per chat ────────────────────────────────────────────────

export interface ChatCoverageRow {
  account_id: string;
  chat_jid: string;
  state: ChatCoverageState;
  oldest_at: number | null;
  attempts: number;
  next_attempt_at: number | null;
  error_code: string | null;
  updated_at: number;
}
/** Backoff after an unanswered request: 15 min, 1 h, 6 h, then daily. */
export const HISTORY_BACKOFF_MS = [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000] as const;

export function chatCoverage(db: Db, accountId: string, chatJid: string): ChatCoverageRow | undefined {
  return stmt(db, 'SELECT * FROM whatsapp_chat_coverage WHERE account_id=? AND chat_jid=?').get(accountId, chatJid) as
    ChatCoverageRow | undefined;
}
/** Record where a chat's history stands. `reached` and `exhausted` stay unless the window widens. */
export function setChatCoverage(
  db: Db,
  accountId: string,
  chatJid: string,
  state: ChatCoverageState,
  o: { oldestAt: number | null; now: number; errorCode?: string | null },
): void {
  const prior = chatCoverage(db, accountId, chatJid);
  const attempts = state === 'unanswered' ? (prior?.attempts ?? 0) + 1 : 0;
  const delay = HISTORY_BACKOFF_MS[Math.min(attempts, HISTORY_BACKOFF_MS.length) - 1] ?? 0;
  stmt(
    db,
    `INSERT INTO whatsapp_chat_coverage(account_id,chat_jid,state,oldest_at,attempts,next_attempt_at,error_code,updated_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(account_id,chat_jid) DO UPDATE SET state=excluded.state,oldest_at=excluded.oldest_at,attempts=excluded.attempts,
    next_attempt_at=excluded.next_attempt_at,error_code=excluded.error_code,updated_at=excluded.updated_at`,
  ).run(
    accountId,
    chatJid,
    state,
    o.oldestAt,
    attempts,
    state === 'unanswered' ? o.now + delay : null,
    o.errorCode ?? null,
    o.now,
  );
}
/** A widened window reopens every chat that had stopped short of the old one. */
export function reopenChatCoverage(db: Db, accountId: string, now: number): void {
  stmt(
    db,
    "UPDATE whatsapp_chat_coverage SET state='pending',attempts=0,next_attempt_at=NULL,updated_at=? WHERE account_id=? AND state='reached'",
  ).run(now, accountId);
}
export interface HistorySummary {
  chats: number;
  reached: number;
  exhausted: number;
  pending: number;
  unanswered: number;
}
export function whatsappHistorySummary(db: Db, accountId: string): HistorySummary {
  const rows = stmt(db, 'SELECT state, count(*) n FROM whatsapp_chat_coverage WHERE account_id=? GROUP BY state').all(
    accountId,
  ) as Array<{ state: ChatCoverageState; n: number }>;
  const by = Object.fromEntries(rows.map((r) => [r.state, r.n])) as Partial<Record<ChatCoverageState, number>>;
  const summary = {
    reached: by.reached ?? 0,
    exhausted: by.exhausted ?? 0,
    pending: by.pending ?? 0,
    unanswered: by.unanswered ?? 0,
  };
  return { chats: summary.reached + summary.exhausted + summary.pending + summary.unanswered, ...summary };
}
