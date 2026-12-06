import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { whatsappStoreFor } from './whatsappAccounts';
import type { WhatsappGroupCreationResult } from '../../shared/web/whatsappSend';

export interface WhatsappCreatedGroupFact extends WhatsappGroupCreationResult {
  accountId: string;
  accountGeneration: number;
  storeBinding: string;
  name: string;
  receivedAt: number;
}

/** A native created-group receipt is a catalog fact even with zero messages. */
export function publishWhatsappCreatedGroup(db: Db, fact: WhatsappCreatedGroupFact): void {
  db.transaction(() => {
    const connection = getSourceConnection(db, fact.accountId);
    const store = whatsappStoreFor(db, fact.accountId);
    if (
      !connection.enabled ||
      connection.generation !== fact.accountGeneration ||
      !store ||
      store.link_state !== 'linked' ||
      store.store_epoch !== fact.storeBinding ||
      !/^\d+@g\.us$/.test(fact.groupJid) ||
      !fact.name.trim() ||
      !Number.isSafeInteger(fact.receivedAt) ||
      fact.receivedAt < 0 ||
      !fact.members.length ||
      new Set(fact.members.map((member) => member.jid)).size !== fact.members.length
    )
      throw new Error('whatsapp-send-group-catalog-invalid');
    const result = JSON.stringify({ groupJid: fact.groupJid, members: fact.members });
    const prior = db
      .prepare(
        `SELECT result_json FROM whatsapp_created_group_catalog
      WHERE account_id=? AND group_jid=?`,
      )
      .get(fact.accountId, fact.groupJid) as { result_json: string } | undefined;
    if (prior) {
      if (prior.result_json !== result) throw new Error('whatsapp-send-group-catalog-changed');
      return;
    }
    db.prepare(
      `INSERT INTO whatsapp_created_group_catalog(account_id,group_jid,name,result_json,created_at)
      VALUES(?,?,?,?,?)`,
    ).run(fact.accountId, fact.groupJid, fact.name, result, fact.receivedAt);
    db.prepare(
      `INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,'group',?)
      ON CONFLICT(account_id,chat_jid) DO NOTHING`,
    ).run(fact.accountId, fact.groupJid, fact.name);
    const insert = db.prepare(`INSERT OR IGNORE INTO whatsapp_chat_members
      (account_id,chat_jid,ordinal,jid,kind,value,name) VALUES(?,?,?,?,?,?,NULL)`);
    fact.members
      .filter((member) => member.state === 'added')
      .forEach((member, index) => {
        const digits = member.jid.split('@')[0]!;
        const phone = /^\d+$/.test(digits);
        insert.run(
          fact.accountId,
          fact.groupJid,
          index,
          member.jid,
          phone ? 'phone' : 'handle',
          phone ? `+${digits}` : member.jid,
        );
      });
  }).immediate();
}

export function whatsappCreatedGroupCatalog(
  db: Db,
  accountId: string,
  groupJid: string,
): { name: string; members: string[] } | null {
  const row = db
    .prepare(
      `SELECT name,result_json FROM whatsapp_created_group_catalog
    WHERE account_id=? AND group_jid=?`,
    )
    .get(accountId, groupJid) as { name: string; result_json: string } | undefined;
  if (!row) return null;
  const result = JSON.parse(row.result_json) as WhatsappGroupCreationResult;
  return {
    name: row.name,
    members: result.members.filter((member) => member.state === 'added').map((member) => member.jid),
  };
}
