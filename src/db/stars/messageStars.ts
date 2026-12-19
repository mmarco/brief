/**
 * Exact-message stars (complete-uat-ws03-chat-threads-stars D4–D6, D9): the ONE owner of `message_stars` (migration
 * 083) and of the effective star every reader shows. Starred (inboxStarEvidence.ts), the attention message-star fact
 * (attentionSourceFacts.ts) and the reader reads (starReads.ts) call this module and never read the table themselves.
 *
 * A row is the user's choice for one record:
 * - `local`: Only in Brief (every source in PR3, and a record retained Deleted at source whatever its source). Unstarring
 *   deletes the row, unless the source's own star would then decide (Gmail, Outlook, Apple Mail, WhatsApp): an
 *   unstarred row stays. On Apple Mail and WhatsApp that row is the Brief-local "not starred" choice
 *   (unify-inbox-stars D2): it stays `local`, nothing is dispatched and no source sighting removes it.
 * - `saving`, `synced`, `not-synced`: a supported source's choice while it is pending, failed or awaiting its first
 *   later observation (D6). Without a row the provider column decides.
 *
 * Main writes the choice (writeWithoutHolding) and dispatches it (src/main/stars/messageStarSync.ts); the backfill
 * worker reports provider observations (`observeProviderStar`); nothing here reaches a provider.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource, type SourceKind } from '../../source/contract';
import { INBOX_TABLE, inboxHeldWhere } from '../inbox/inboxMembership';
import { retainedDeletedSql } from '../source/sourceRecords';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import type { StarOrigin } from '../../shared/web/inboxConversationRef';
import { retainedStarToLocal } from './messageStarLifecycle';
import {
  isStarSource,
  MESSAGE_STAR_BATCH,
  type MessageStarState,
  type StarFailure,
  type StarSource,
  type StarSync,
} from '../../shared/web/messageStars';

// The lifecycle writes live in a leaf module, so the record and account lifecycle owners can call them without
// importing the Inbox membership rules this module reads.
export {
  observeProviderStar,
  removeAccountStars,
  removeRecordStars,
  retainedStarToLocal,
} from './messageStarLifecycle';

/** The record a provider write targets, read from the record's own source table. */
export interface StarTarget {
  recordId: string;
  accountId: string;
  source: SourceKind;
  /** The provider's id of the exact message: Gmail's message id, Outlook's Graph message id, Slack's ts, … */
  nativeMessageId: string;
}

interface StarRow {
  account_id: string;
  source: string;
  starred: number;
  revision: number;
  sync: StarSync;
  sent_revision: number | null;
  failure: StarFailure | null;
  confirmed_at: number | null;
}

/** Each source's id of the exact message, on its typed row. */
const NATIVE_MESSAGE_COLUMN: Record<StarSource, string> = {
  gmail: 'message_id',
  'apple-mail': 'message_id',
  'outlook-mail': 'message_id',
  slack: 'ts',
  whatsapp: 'message_id',
  imessage: 'guid',
  teams: 'message',
};

/**
 * Each source's own acquired message star over its typed row `a`, or null when the source has none: Gmail's STARRED
 * label, Outlook's flag on a held message, Apple Mail's flag and a WhatsApp starred message. Slack's legacy stars are
 * not user-visible and Messages has none.
 */
const PROVIDER_MESSAGE_STAR: Record<StarSource, ((a: string) => string) | null> = {
  gmail: (a) => `${a}.provider_starred=1`,
  'outlook-mail': (a) => `(${a}.provider_starred=1 AND ${a}.held=1)`,
  'apple-mail': (a) => `${a}.flagged=1`,
  whatsapp: (a) =>
    `EXISTS(SELECT 1 FROM whatsapp_starred_messages wsm WHERE wsm.account_id=${a}.account_id AND wsm.chat_jid=${a}.chat_jid AND wsm.msg_id=${a}.message_id)`,
  slack: null,
  imessage: null,
  teams: null,
};

/**
 * The sources whose own star IS the message's effective star when Brief holds no row (message-stars "Effective star
 * and reconciliation"): the supported sync targets (Gmail, Outlook) and, for reads only, Apple Mail and WhatsApp
 * (unify-inbox-stars D2). A row decides over the provider; on Apple Mail and WhatsApp a row is always `local`, so a
 * `starred=0` row is the Brief-local "not starred" choice. Slack and Messages have no provider message star.
 */
const PROVIDER_DECIDES: ReadonlySet<StarSource> = new Set<StarSource>([
  'gmail',
  'outlook-mail',
  'apple-mail',
  'whatsapp',
]);

const ORIGIN: Record<StarSource, StarOrigin | null> = {
  gmail: 'gmail',
  'apple-mail': 'apple-mail',
  'outlook-mail': 'outlook-mail',
  whatsapp: 'whatsapp',
  slack: null,
  imessage: null,
  teams: null,
};

/**
 * SQL, 0 or 1: the effective star of the record `recordIdExpr` of `source` (D6). A row decides by its choice; without
 * one, the provider's own star decides (Gmail, Outlook, Apple Mail, WhatsApp) and Slack and Messages are unstarred. `typedAlias` names the caller's
 * typed row of the same record when it has one, so the provider column is read in place instead of sought again.
 */
export function effectiveMessageStarSql(recordIdExpr: string, source: SourceKind, typedAlias?: string): string {
  if (!isStarSource(source)) return '0';
  const choice = `(SELECT mse.starred FROM message_stars mse WHERE mse.record_id=${recordIdExpr})`;
  const own = PROVIDER_MESSAGE_STAR[source];
  if (!PROVIDER_DECIDES.has(source) || !own) return `coalesce(${choice},0)`;
  const provider = typedAlias
    ? `(${own(typedAlias)})`
    : `(SELECT ${own('msp')} FROM ${INBOX_TABLE[source]} msp WHERE msp.record_id=${recordIdExpr})`;
  return `coalesce(${choice},${provider},0)`;
}

/** SQL: the record `recordIdExpr` holds a Brief star of its own (a starred row not yet the provider's: not `synced`). */
export function briefMessageStarSql(recordIdExpr: string): string {
  return `EXISTS(SELECT 1 FROM message_stars msb WHERE msb.record_id=${recordIdExpr} AND msb.starred=1 AND msb.sync<>'synced')`;
}

/**
 * SQL: the message's star is the provider's own (Gmail, Outlook, Apple Mail, WhatsApp): no row and the provider column
 * starred, or a `synced` starred row (a synced star is the message's source star, not a second one). A `local` row is a
 * Brief choice: starred, it is a Brief star; not starred, it hides the provider's star. '0' for other sources.
 */
export function providerOwnStarSql(recordIdExpr: string, source: SourceKind, typedAlias: string): string {
  if (!isStarSource(source) || !PROVIDER_DECIDES.has(source)) return '0';
  const own = PROVIDER_MESSAGE_STAR[source]!;
  return `CASE WHEN EXISTS(SELECT 1 FROM message_stars msr WHERE msr.record_id=${recordIdExpr})
    THEN EXISTS(SELECT 1 FROM message_stars msr WHERE msr.record_id=${recordIdExpr} AND msr.sync='synced' AND msr.starred=1)
    ELSE ${own(typedAlias)} END`;
}

/**
 * Record ids under `@account` with a row of the given kind: `starred` (any starred row), `brief` (a Brief star: a
 * starred row that is not `synced`), `not-synced`. For `IN (...)` beside the caller's own liveness and group filters.
 */
export function messageStarRowsSql(kind: 'starred' | 'brief' | 'not-synced'): string {
  const where =
    kind === 'starred' ? 'starred=1' : kind === 'brief' ? "starred=1 AND sync<>'synced'" : "sync='not-synced'";
  return `SELECT message_stars.record_id FROM message_stars WHERE message_stars.account_id=@account AND message_stars.${where}`;
}

/**
 * Record ids under `@account` whose effective star is on (D6), for `IN (...)`: for Gmail, Outlook, Apple Mail and
 * WhatsApp the provider's starred messages without a row (their indexes) and every starred row; elsewhere the starred
 * rows. It may name records that are not live: the caller keeps its own liveness and account filters.
 */
export function effectiveStarredRecordsSql(source: SourceKind): string {
  const rows = messageStarRowsSql('starred');
  const noRow = (alias: string): string =>
    `NOT EXISTS(SELECT 1 FROM message_stars x WHERE x.record_id=${alias}.record_id)`;
  if (source === 'gmail')
    return `SELECT s.record_id FROM gmail_messages s INDEXED BY gmail_messages_starred
      WHERE s.account_id=@account AND s.provider_starred=1 AND NOT EXISTS(SELECT 1 FROM message_stars x WHERE x.record_id=s.record_id)
      UNION ALL ${rows}`;
  if (source === 'outlook-mail')
    return `SELECT s.record_id FROM outlook_mail_messages s INDEXED BY outlook_mail_messages_starred
      WHERE s.account_id=@account AND s.provider_starred=1 AND s.held=1 AND NOT EXISTS(SELECT 1 FROM message_stars x WHERE x.record_id=s.record_id)
      UNION ALL ${rows}`;
  if (source === 'apple-mail')
    return `SELECT s.record_id FROM apple_mail_messages s INDEXED BY apple_mail_messages_flagged
      WHERE s.account_id=@account AND s.flagged=1 AND ${noRow('s')} UNION ALL ${rows}`;
  if (source === 'whatsapp')
    // The star table is unaliased so query plans name it.
    return `SELECT w.record_id FROM whatsapp_starred_messages JOIN whatsapp_messages w
      ON w.account_id=whatsapp_starred_messages.account_id AND w.chat_jid=whatsapp_starred_messages.chat_jid
        AND w.message_id=whatsapp_starred_messages.msg_id
      WHERE whatsapp_starred_messages.account_id=@account AND ${noRow('w')} UNION ALL ${rows}`;
  return rows;
}

/**
 * Record ids under `@account` whose provider star a Brief "not starred" choice hides (unify-inbox-stars D2, D6): a
 * `starred=0` row that is not `synced` on a message the provider still reports starred. On Apple Mail and WhatsApp it is
 * the Brief-local opt-out; on Gmail and Outlook a pending or Not synced unstar. Empty for Slack and Messages. For
 * `IN (...)` beside the caller's own liveness and group filters, from the account's few rows (`message_stars_account`).
 */
export function hiddenProviderStarRecordsSql(source: SourceKind): string {
  const own = isStarSource(source) && PROVIDER_DECIDES.has(source) ? PROVIDER_MESSAGE_STAR[source] : null;
  if (!own) return 'SELECT NULL WHERE 0';
  return `SELECT msh.record_id FROM message_stars msh JOIN ${INBOX_TABLE[source as StarSource]} mhp ON mhp.record_id=msh.record_id
    WHERE msh.account_id=@account AND msh.sync IN ('local','saving','not-synced') AND msh.starred=0 AND ${own('mhp')}`;
}

/**
 * The star target of a record, live (and held) or retained Deleted at source (`retained`); null when it is neither or
 * not a mail or chat message. Main reads it inside its write transaction to pick the capability and grant.
 */
export function starTargetOf(db: Db, recordId: string): (StarTarget & { retained: boolean }) | null {
  return targetOf(db, recordId);
}
function targetOf(db: Db, recordId: string): (StarTarget & { retained: boolean }) | null {
  const record = stmt(db, 'SELECT id,account_id,kind,state FROM source_records WHERE id=?').get(recordId) as
    { id: string; account_id: string; kind: SourceKind; state: string } | undefined;
  if (!record || !isStarSource(record.kind)) return null;
  const source = record.kind,
    table = INBOX_TABLE[source],
    column = NATIVE_MESSAGE_COLUMN[source];
  // A live record must be one Inbox can show (held: an Outlook message in a held folder, no Slack system event).
  const live = stmt(
    db,
    `SELECT m.${column} native FROM ${table} m WHERE m.record_id=? AND m.account_id=? AND ${inboxHeldWhere(source)}`,
  ).get(recordId, record.account_id) as { native: string | null } | undefined;
  if (live) return target(record, source, live.native, false);
  const retained = stmt(
    db,
    `SELECT m.${column} native FROM ${table} m WHERE m.record_id=? AND m.account_id=? AND ${retainedDeletedSql('m.record_id')}`,
  ).get(recordId, record.account_id) as { native: string | null } | undefined;
  return retained ? target(record, source, retained.native, true) : null;
}
const target = (
  record: { id: string; account_id: string },
  source: StarSource,
  native: string | null,
  retained: boolean,
): StarTarget & { retained: boolean } => ({
  recordId: record.id,
  accountId: record.account_id,
  source,
  nativeMessageId: native ?? '',
  retained,
});

const readRow = (db: Db, recordId: string): StarRow | undefined =>
  stmt(
    db,
    'SELECT account_id,source,starred,revision,sync,sent_revision,failure,confirmed_at FROM message_stars WHERE record_id=?',
  ).get(recordId) as StarRow | undefined;

/** The source's own star when it decides without a row (Gmail, Outlook, Apple Mail, WhatsApp); false elsewhere. */
function providerDecides(db: Db, t: StarTarget): boolean {
  if (!isStarSource(t.source) || !PROVIDER_DECIDES.has(t.source)) return false;
  const own = PROVIDER_MESSAGE_STAR[t.source]!;
  return (
    (
      stmt(db, `SELECT ${own('m')} v FROM ${INBOX_TABLE[t.source]} m WHERE m.record_id=?`).get(t.recordId) as
        { v: number } | undefined
    )?.v === 1
  );
}

function upsert(
  db: Db,
  t: StarTarget,
  row: { starred: boolean; revision: number; sync: StarSync; failure: StarFailure | null; now: number },
): void {
  stmt(
    db,
    `INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,failure,updated_at)
     VALUES(@record,@account,@source,@starred,@revision,@sync,@failure,@now)
     ON CONFLICT(record_id) DO UPDATE SET starred=@starred,revision=@revision,sync=@sync,failure=@failure,updated_at=@now`,
  ).run({
    record: t.recordId,
    account: t.accountId,
    source: t.source,
    starred: row.starred ? 1 : 0,
    revision: row.revision,
    sync: row.sync,
    failure: row.failure,
    now: row.now,
  });
}

const inTransaction = <T>(db: Db, run: () => T): T => (db.inTransaction ? run() : db.transaction(run).immediate());

/**
 * The user's Star or Unstar of one record (D5 step 1), at the next revision. `native` is the source's capability
 * (STAR_CAPABILITY): a native source starts `saving` when `granted` (the account allows star sync), else
 * `not-synced`/`consent`; any other source, and a record retained Deleted at source, is `local`. Refuses a record
 * that is neither live and held nor retained (`message-star-target-missing`) and an account pending deletion
 * (`inbox-account-removing`). Writes no provider and never touches favorites, conversation stars or read state.
 */
export function setMessageStar(
  db: Db,
  recordId: string,
  starred: boolean,
  native: boolean,
  now: number,
  granted = true,
): { revision: number; sync: StarSync } {
  return inTransaction(db, () => {
    const t = targetOf(db, recordId);
    requireSource(t, 'message-star-target-missing');
    requireSource(!phaseHidden(getSourceConnection(db, t.accountId).phase), 'inbox-account-removing');
    const revision = (readRow(db, recordId)?.revision ?? 0) + 1;
    if (!native || t.retained) {
      // Without a row the provider's own star would decide (Gmail, Outlook, Apple Mail, WhatsApp): an unstar of a
      // provider-starred message stays a row with starred=0, the Brief-local "not starred" choice (unify-inbox-stars D2).
      if (!starred && !providerDecides(db, t)) {
        stmt(db, 'DELETE FROM message_stars WHERE record_id=?').run(recordId);
        return { revision, sync: 'local' };
      }
      upsert(db, t, { starred, revision, sync: 'local', failure: null, now });
      return { revision, sync: 'local' };
    }
    const sync: StarSync = granted ? 'saving' : 'not-synced';
    upsert(db, t, { starred, revision, sync, failure: granted ? null : 'consent', now });
    return { revision, sync };
  });
}

/**
 * Retry (D5): a `not-synced` choice is sent again once, at its own revision: `saving` when the source is native and
 * the account allows star sync, `not-synced`/`consent` when it does not, `local` for an Only in Brief source or a
 * record retained Deleted at source. Null, with nothing written, when there is nothing to retry.
 */
export function retryMessageStar(
  db: Db,
  recordId: string,
  native: boolean,
  now: number,
  granted = true,
): { revision: number; sync: StarSync } | null {
  return inTransaction(db, () => {
    const row = readRow(db, recordId);
    if (!row || row.sync !== 'not-synced') return null;
    const t = targetOf(db, recordId);
    requireSource(t, 'message-star-target-missing');
    requireSource(!phaseHidden(getSourceConnection(db, t.accountId).phase), 'inbox-account-removing');
    const sync: StarSync = !native || t.retained ? 'local' : granted ? 'saving' : 'not-synced';
    upsert(db, t, {
      starred: row.starred === 1,
      revision: row.revision,
      sync,
      failure: sync === 'not-synced' ? 'consent' : null,
      now,
    });
    return { revision: row.revision, sync };
  });
}

/** The account of the record's `saving` row, read only (MessageStarSync waits for that account's write slot); null without one. */
export function savingStarAccount(db: Db, recordId: string): string | null {
  return (
    (stmt(db, "SELECT account_id FROM message_stars WHERE record_id=? AND sync='saving'").pluck().get(recordId) as
      string | undefined) ?? null
  );
}

/**
 * Hand a `saving` row's newest choice to a writer (main's MessageStarSync), in one transaction with its target read
 * from the record's source table: marks `sent_revision`. Null when there is nothing to send: no `saving` row; a record
 * gone (`not-synced`/`gone`) or retained Deleted at source (local, D9); an account pending deletion
 * (`not-synced`/`removing`) or disconnected (`not-synced`/`consent`).
 */
export function beginStarDispatch(
  db: Db,
  recordId: string,
  now = Date.now(),
): (StarTarget & { revision: number; starred: boolean }) | null {
  return inTransaction(db, () => {
    const row = readRow(db, recordId);
    if (!row || row.sync !== 'saving') return null;
    const t = targetOf(db, recordId);
    if (!t) {
      endSaving(db, recordId, 'gone', now);
      return null;
    }
    if (t.retained) {
      retainedStarToLocal(db, recordId, now);
      return null;
    }
    const connection = getSourceConnection(db, t.accountId);
    if (phaseHidden(connection.phase) || connection.enabled !== 1) {
      endSaving(db, recordId, phaseHidden(connection.phase) ? 'removing' : 'consent', now);
      return null;
    }
    stmt(db, 'UPDATE message_stars SET sent_revision=? WHERE record_id=?').run(row.revision, recordId);
    return {
      recordId: t.recordId,
      accountId: t.accountId,
      source: t.source,
      nativeMessageId: t.nativeMessageId,
      revision: row.revision,
      starred: row.starred === 1,
    };
  });
}

function endSaving(db: Db, recordId: string, failure: StarFailure, now: number): void {
  stmt(db, "UPDATE message_stars SET sync='not-synced',failure=?,updated_at=? WHERE record_id=? AND sync='saving'").run(
    failure,
    now,
    recordId,
  );
}

/**
 * The provider confirmed revision `revision` (D5): the row is `synced` when that is still the newest choice. Returns
 * true when a newer choice was made meanwhile: the row stays `saving` and the caller sends one more write. A result for
 * a row no longer `saving` (failed, repaired, removed) changes nothing.
 */
export function finishStarDispatch(db: Db, recordId: string, revision: number, now: number): boolean {
  return inTransaction(db, () => {
    const row = readRow(db, recordId);
    if (!row || row.sync !== 'saving') return false;
    if (row.revision > revision) {
      stmt(db, 'UPDATE message_stars SET sent_revision=?,updated_at=? WHERE record_id=?').run(revision, now, recordId);
      return true;
    }
    stmt(
      db,
      "UPDATE message_stars SET sync='synced',sent_revision=?,failure=NULL,confirmed_at=?,updated_at=? WHERE record_id=?",
    ).run(row.revision, now, now, recordId);
    return false;
  });
}

/**
 * A write failed (D5): the choice stays, `not-synced` with its fixed code; never rolled back, never retried here.
 * The revision is deliberately ignored: a failed write marks the row's NEWEST choice `not-synced` too, even one made
 * while it was in flight, because nothing is resent automatically after a failure (the follow-up write for a newer
 * choice is sent only after a successful finish, finishStarDispatch); the user's Retry sends the newest choice once.
 */
export function failStarDispatch(db: Db, recordId: string, _revision: number, failure: StarFailure, now: number): void {
  inTransaction(db, () => endSaving(db, recordId, failure, now));
}

/** Boot (D5): a write interrupted by quit or a crash is `not-synced`/`interrupted`; nothing is sent until Retry. */
export function repairInterruptedStars(db: Db, now: number): number {
  return stmt(
    db,
    "UPDATE message_stars SET sync='not-synced',failure='interrupted',updated_at=? WHERE sync='saving'",
  ).run(now).changes;
}

/**
 * Each record's star as the Star control shows it (≤ MESSAGE_STAR_BATCH ids, in order). A record that is not a
 * message, or unknown, reads unstarred with no origin.
 */
export function messageStarStates(db: Db, recordIds: readonly string[]): MessageStarState[] {
  requireSource(recordIds.length <= MESSAGE_STAR_BATCH, 'invalid-message-star-request');
  if (!recordIds.length) return [];
  const ids = JSON.stringify(recordIds);
  const rows = new Map(
    (
      db
        .prepare(
          `SELECT j.value id,r.kind source,a.account_key,ms.starred,ms.sync,ms.failure FROM json_each(?) j
           LEFT JOIN source_records r ON r.id=j.value LEFT JOIN source_accounts a ON a.id=r.account_id
           LEFT JOIN message_stars ms ON ms.record_id=j.value`,
        )
        .all(ids) as Array<{
        id: string;
        source: string | null;
        account_key: string | null;
        starred: number | null;
        sync: StarSync | null;
        failure: StarFailure | null;
      }>
    ).map((r) => [r.id, r]),
  );
  // Each source's own star, one statement per source present.
  const own = new Map<string, boolean>();
  const sources = new Set(
    [...rows.values()].map((r) => r.source).filter((s): s is StarSource => !!s && isStarSource(s)),
  );
  for (const source of sources) {
    const star = PROVIDER_MESSAGE_STAR[source];
    if (!star) continue;
    for (const r of db
      .prepare(
        `SELECT m.record_id id,(${star('m')}) v FROM ${INBOX_TABLE[source]} m WHERE m.record_id IN (SELECT value FROM json_each(?))`,
      )
      .all(ids) as Array<{ id: string; v: number }>)
      own.set(r.id, r.v === 1);
  }
  return recordIds.map((recordId) => {
    const r = rows.get(recordId);
    const source = r?.source && isStarSource(r.source) ? r.source : null;
    const provider = own.get(recordId) === true;
    const hasRow = r?.sync != null;
    return {
      recordId,
      ...(source === 'gmail' && r?.failure === 'consent' && r.account_key ? { accountKey: r.account_key } : {}),
      starred: hasRow ? r.starred === 1 : !!source && PROVIDER_DECIDES.has(source) && provider,
      sync: hasRow ? r.sync! : 'provider',
      failure: hasRow ? (r.failure ?? null) : null,
      providerOrigin: source && provider ? ORIGIN[source] : null,
    };
  });
}
