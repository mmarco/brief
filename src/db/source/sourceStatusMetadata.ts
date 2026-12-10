/** Corpus-dependent Settings reads. Production calls these only in retrieval. */
import type { Db } from '../index';
import { stmt } from '../statements';
import { whatsappHistorySummary } from '../whatsapp/whatsappAccounts';
import { slackReclaimable } from '../slack/slackFiles';
import { sourceSetAsideCounts } from './sourceSetAsideReads';
import type { AccountStatusFacts, SourceStatusFacts, WhatsappHistory } from '../../shared/web/sourceStatusMetadata';
export interface StatusAccount {
  id: string;
  source: string;
  generation: number;
}
export function statusAccounts(db: Db): StatusAccount[] {
  return stmt(
    db,
    'SELECT a.id,a.source,c.generation FROM source_accounts a JOIN source_connections c ON c.account_id=a.id ORDER BY a.id',
  ).all() as StatusAccount[];
}
export function accountStatusFacts(db: Db, account: StatusAccount): AccountStatusFacts {
  const liveRecords = (
    stmt(db, "SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(account.id) as {
      n: number;
    }
  ).n;
  const records =
    account.source === 'whatsapp'
      ? (stmt(db, 'SELECT count(*) n FROM whatsapp_messages WHERE account_id=?').get(account.id) as { n: number }).n
      : account.source === 'apple-calendar'
        ? (stmt(db, 'SELECT count(*) n FROM apple_calendar_events WHERE account_id=?').get(account.id) as { n: number })
            .n
        : // Slack: messages only; profile cards are not Content (D117).
          account.source === 'slack'
          ? (stmt(db, 'SELECT count(*) n FROM slack_messages WHERE account_id=?').get(account.id) as { n: number }).n
          : liveRecords;
  const setAside = sourceSetAsideCounts(db, account.id, account.source);
  return {
    liveRecords,
    records,
    generation: account.generation,
    ...(account.source === 'slack' ? { slackReclaim: slackReclaimable(db, account.id, Date.now()) } : {}),
    ...(Object.keys(setAside).length ? { setAside } : {}),
  };
}
export async function readSourceStatusFacts(db: Db, yieldRead: () => Promise<void>): Promise<SourceStatusFacts> {
  const facts: SourceStatusFacts = {};
  for (const a of statusAccounts(db)) {
    await yieldRead();
    facts[a.id] = accountStatusFacts(db, a);
  }
  return facts;
}
export function readWhatsappHistory(db: Db, accountId?: string): WhatsappHistory {
  const accounts = stmt(
    db,
    `SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
  WHERE a.source='whatsapp' AND c.phase!='deleting' ${accountId === undefined ? '' : 'AND a.id=?'}`,
  ).all(...(accountId === undefined ? [] : [accountId])) as { id: string }[];
  return Object.fromEntries(accounts.map((a) => [a.id, whatsappHistorySummary(db, a.id)]));
}
/** A missing snapshot is unavailable, never a zero count for a new account. */
export function statusRecordCount(facts: SourceStatusFacts, id: string, live = false): number {
  const value = facts[id];
  if (!value) throw new Error('source-status-unavailable');
  return live ? value.liveRecords : value.records;
}
