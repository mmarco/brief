import type { Db } from '..';
import type { WhatsappRecipientProof } from '../../shared/web/whatsappSend';

const directJid = (value: string): boolean => /^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(value);

/** Match only current exact-account direct catalog facts against verified PN/LID aliases. */
export function findVerifiedWhatsappDirect(db: Db, accountId: string, proof: WhatsappRecipientProof): string | null {
  if (proof.accountId !== accountId) return null;
  const aliases = [...new Set(proof.verifiedAliases)];
  if (
    !aliases.length ||
    aliases.length > 2 ||
    !aliases.includes(proof.verifiedJid) ||
    aliases.some((alias) => !directJid(alias))
  )
    throw new Error('whatsapp-recipient-conflict');
  const slots = aliases.map(() => '?').join(',');
  const rows = db
    .prepare(
      `
    SELECT chat_jid FROM whatsapp_chats WHERE account_id=? AND kind='direct' AND chat_jid IN (${slots})
    UNION
    SELECT c.chat_jid FROM whatsapp_chats c JOIN whatsapp_chat_members m
      ON m.account_id=c.account_id AND m.chat_jid=c.chat_jid
    WHERE c.account_id=? AND c.kind='direct' AND m.jid IN (${slots})
    LIMIT 2
  `,
    )
    .all(accountId, ...aliases, accountId, ...aliases) as Array<{ chat_jid: string }>;
  if (rows.length > 1) throw new Error('whatsapp-recipient-conflict');
  return rows[0]?.chat_jid ?? null;
}
