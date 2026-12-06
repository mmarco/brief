/** Account-owned acquired Chat evidence. Missing/current-revision mismatch means unknown. */
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { slackAccount, type SlackSourceAccount } from './slackAccounts';
import { requireSource } from '../../source/contract';
import { SLACK_CHAT_MENTION_POLICY } from '../../shared/node/slackChatMentions';
import { SLACK_HELD_DISCUSSION_SQL } from './slackThreads';
export interface SlackChatMentionFact {
  nativeKey: string;
  inputHash: string;
  mask: number;
}
export function slackChatMentionSequence(db: Db, accountId: string): number {
  return (
    (db.prepare('SELECT change_sequence FROM slack_chat_mention_progress WHERE account_id=?').pluck().get(accountId) as
      number | undefined) ?? 0
  );
}
export function fenceSlackChatMentions(db: Db, account: SlackSourceAccount, epoch: string): void {
  const connection = getSourceConnection(db, account.id);
  requireSource(
    connection.enabled &&
      connection.generation === account.generation &&
      slackAccount(db, account.id)?.store_epoch === epoch,
    'stale-slack-request',
  );
}
/** Participates in caller transaction, <=50 lookups/writes. Only exact accepted inputs qualify. */
function writeFacts(db: Db, account: SlackSourceAccount, facts: readonly SlackChatMentionFact[], now: number): number {
  let changed = 0;
  const lookup =
    db.prepare(`SELECT r.id,r.revision,r.input_hash,m.conversation_id,m.ts FROM source_records r JOIN slack_messages m ON m.record_id=r.id
    WHERE r.account_id=? AND r.native_key=? AND r.state='live'`);
  const put =
    db.prepare(`INSERT INTO slack_chat_mentions(record_id,account_id,conversation_id,ts,revision,input_hash,broadcast_mask,policy,acquired_at)
    VALUES(@id,@account,@conversation_id,@ts,@revision,@input_hash,@mask,@policy,@now) ON CONFLICT(record_id) DO UPDATE SET
    revision=excluded.revision,input_hash=excluded.input_hash,broadcast_mask=excluded.broadcast_mask,policy=excluded.policy,acquired_at=excluded.acquired_at
    WHERE slack_chat_mentions.revision<>excluded.revision OR slack_chat_mentions.input_hash<>excluded.input_hash OR slack_chat_mentions.broadcast_mask<>excluded.broadcast_mask OR slack_chat_mentions.policy<>excluded.policy`);
  for (const fact of facts) {
    requireSource(Number.isInteger(fact.mask) && fact.mask >= 0 && fact.mask <= 7, 'invalid-chat-mention-mask');
    const row = lookup.get(account.id, fact.nativeKey) as
      { id: string; revision: number; input_hash: string; conversation_id: string; ts: string } | undefined;
    if (row?.input_hash !== fact.inputHash) continue;
    changed += put.run({
      ...row,
      account: account.id,
      mask: fact.mask,
      policy: SLACK_CHAT_MENTION_POLICY,
      now,
    }).changes;
  }
  return changed;
}
export function publishSlackChatMentions(
  db: Db,
  account: SlackSourceAccount,
  epoch: string,
  facts: readonly SlackChatMentionFact[],
  now: number,
): void {
  for (let start = 0; start < facts.length; start += 50)
    db.transaction(() => {
      fenceSlackChatMentions(db, account, epoch);
      db.prepare(
        `INSERT INTO slack_chat_mention_progress(account_id,epoch,policy,signature) VALUES(?,?,?,'') ON CONFLICT(account_id) DO NOTHING`,
      ).run(account.id, epoch, SLACK_CHAT_MENTION_POLICY);
      const changed = writeFacts(db, account, facts.slice(start, start + 50), now);
      if (changed)
        db.prepare('UPDATE slack_chat_mention_progress SET change_sequence=change_sequence+1 WHERE account_id=?').run(
          account.id,
        );
    }).immediate();
}
export interface SlackChatMentionTarget {
  id: string;
  native_key: string;
  conversation_id: string;
  ts: string;
  input_hash: string;
}
/** A single keyset allowance per existing check, including terminal unresolved legacy rows. */
export function reconcileSlackChatMentions(
  db: Db,
  account: SlackSourceAccount,
  epoch: string,
  signature: string,
  acquire: (target: SlackChatMentionTarget) => SlackChatMentionFact | null,
  now: number,
): number {
  return db
    .transaction(() => {
      fenceSlackChatMentions(db, account, epoch);
      const old = db.prepare('SELECT * FROM slack_chat_mention_progress WHERE account_id=?').get(account.id) as
        { epoch: string; policy: number; signature: string; after_id: string; complete: number } | undefined;
      const sameOwner = old?.epoch === epoch && old.policy === SLACK_CHAT_MENTION_POLICY;
      const same = sameOwner && old.signature === signature;
      if (same && old.complete) return 0;
      // Finish an in-progress keyset even when a busy helper changes. Retain its
      // starting signature so the next completed pass rechecks the changed store.
      const continuing = sameOwner && !old.complete;
      const after = same || continuing ? old.after_id : '';
      const scanSignature = continuing ? old.signature : signature;
      const targets = db
        .prepare(
          `SELECT r.id,r.native_key,r.input_hash,m.conversation_id,m.ts FROM source_records r JOIN slack_messages m ON m.record_id=r.id
      WHERE r.account_id=? AND r.state='live' AND r.id>? ORDER BY r.id LIMIT 50`,
        )
        .all(account.id, after) as SlackChatMentionTarget[];
      const facts = targets.flatMap((target) => {
        const fact = acquire(target);
        return fact ? [fact] : [];
      });
      fenceSlackChatMentions(db, account, epoch);
      const changed = writeFacts(db, account, facts, now);
      db.prepare(
        `INSERT INTO slack_chat_mention_progress(account_id,epoch,policy,signature,after_id,complete,change_sequence) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET epoch=excluded.epoch,policy=excluded.policy,signature=excluded.signature,after_id=excluded.after_id,complete=excluded.complete,
      change_sequence=slack_chat_mention_progress.change_sequence+excluded.change_sequence`,
      ).run(
        account.id,
        epoch,
        SLACK_CHAT_MENTION_POLICY,
        scanSignature,
        targets.at(-1)?.id ?? after,
        targets.length < 50 ? 1 : 0,
        changed ? 1 : 0,
      );
      return targets.length;
    })
    .immediate();
}
export function slackChatMentionCoverage(
  db: Db,
  accountId: string,
): { accountId: string; unknown: number; pending: boolean } {
  const unknown = db
    .prepare(
      `SELECT count(*) FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    LEFT JOIN slack_chat_mentions f ON f.record_id=r.id AND f.revision=r.revision AND f.input_hash=r.input_hash AND f.policy=?
    WHERE m.account_id=? AND m.system=0 AND ${SLACK_HELD_DISCUSSION_SQL} AND f.record_id IS NULL`,
    )
    .pluck()
    .get(SLACK_CHAT_MENTION_POLICY, accountId) as number;
  const complete = db
    .prepare('SELECT complete FROM slack_chat_mention_progress WHERE account_id=?')
    .pluck()
    .get(accountId);
  return { accountId, unknown, pending: unknown > 0 && complete === 0 };
}
