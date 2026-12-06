/** Locally observed, account-native identities. Contacts label these identities; they do not create them. */
import type { Db } from '../index';
import { requireChatAccount } from './chatLocalState';
import { contactByIdentity } from '../contacts/recordContacts';
import { withStoredPhoneSql } from '../contacts/phoneSql';
import { cleanText } from '../source/inspectionHelpers';
import { validRecipient, type ChatRecipient, type ChatSource, type SourceConversationRef } from '../../shared/web/chat';
import { contactName } from '../../shared/web/sourceInspection';
import { CHAT_ADAPTERS } from './adapters/index';
import type { RecipientWitness } from './adapters/types';

type Identity = { nativeId: string; kind: ChatRecipient['kind']; label: string; value: string };
function identities(db: Db, source: ChatSource, accountId: string, query: string, nativeId?: string): Identity[] {
  requireChatAccount(db, source, accountId);
  const body = CHAT_ADAPTERS[source].recipientIdentitiesSql;
  return withStoredPhoneSql(db)
    .prepare(
      `WITH known AS (${body}),preferred AS (SELECT *,row_number() OVER(PARTITION BY nativeId,kind ORDER BY CASE WHEN label=nativeId OR label=value THEN 1 ELSE 0 END,priority,lower(label),value) rank FROM known)
    SELECT k.nativeId,k.kind,k.label,k.value FROM preferred k
    LEFT JOIN contact_identity_holders i ON i.identity_kind=CASE WHEN k.kind='slack-user' THEN 'handle' ELSE k.kind END AND i.identity_value IN (k.value,lower(k.value),stored_phone(k.value))
    LEFT JOIN contacts c ON c.id=i.contact_id
    WHERE k.nativeId IS NOT NULL AND k.rank=1 AND ${nativeId !== undefined ? 'k.nativeId=@nativeId' : '(instr(lower(k.label),lower(@query))>0 OR instr(lower(k.nativeId),lower(@query))>0 OR instr(lower(k.value),lower(@query))>0 OR instr(lower(c.display_name),lower(@query))>0)'}
    GROUP BY k.nativeId,k.kind ORDER BY lower(label),k.nativeId LIMIT 20`,
    )
    .all({ accountId, query, ...(nativeId !== undefined ? { nativeId } : {}) }) as Identity[];
}
export function chatRecipientSuggestions(
  db: Db,
  source: ChatSource,
  accountId: string,
  query: string,
  excluded: string[] = [],
): ChatRecipient[] {
  if (!query.trim()) return [];
  if (query.length > 512 || excluded.length > 100) throw new Error('invalid-chat-recipient-query');
  return identities(db, source, accountId, query.trim())
    .filter((r) => !excluded.includes(r.nativeId))
    .map((r) => {
      const contact = contactByIdentity(db, r.value);
      return {
        source,
        accountId,
        nativeId: r.nativeId,
        kind: r.kind,
        label: cleanText(contactName(contact) ?? r.label),
        contactId: contact?.id ?? null,
      };
    });
}
export function requireKnownChatRecipient(db: Db, recipient: ChatRecipient): void {
  canonicalChatRecipient(db, recipient);
}
export function canonicalChatRecipient(db: Db, recipient: ChatRecipient): ChatRecipient {
  const account = requireChatAccount(db, recipient.source, recipient.accountId);
  if (!validRecipient(recipient, account)) throw new Error('chat-recipient-unavailable');
  const held = identities(db, recipient.source, recipient.accountId, '', recipient.nativeId).find(
    (r) => r.kind === recipient.kind,
  );
  if (!held) throw new Error('chat-recipient-unavailable');
  const contact = contactByIdentity(db, held.value);
  return {
    source: recipient.source,
    accountId: account.id,
    nativeId: held.nativeId,
    kind: held.kind,
    label: cleanText(contactName(contact) ?? held.label),
    contactId: contact?.id ?? null,
  };
}
/** Match the complete native member set, never a superset or an ambiguous duplicate. */
export function matchChatRecipients(
  db: Db,
  source: ChatSource,
  accountId: string,
  recipients: ChatRecipient[],
): SourceConversationRef | null {
  requireChatAccount(db, source, accountId);
  if (
    !recipients.length ||
    recipients.length > 100 ||
    new Set(recipients.map((r) => r.nativeId)).size !== recipients.length
  )
    throw new Error('invalid-chat-recipients');
  for (const r of recipients) {
    if (r.source !== source || r.accountId !== accountId) throw new Error('invalid-chat-account');
    requireKnownChatRecipient(db, r);
  }
  // A WhatsApp group with the same people is not authorization to reuse that group.
  if (source === 'whatsapp' && recipients.length > 1) return null;
  const requested = recipients
    .map((r) => r.nativeId)
    .sort()
    .join('\n');
  const adapter = CHAT_ADAPTERS[source];
  const rows = db.prepare(adapter.recipientMembersSql).all(...adapter.recipientMembersArgs(accountId)) as Array<{
    id: string;
    member: string;
  }>;
  const own = new Set(
    db
      .prepare(adapter.recipientOwnSql)
      .pluck()
      .all(...adapter.recipientOwnArgs(accountId)) as string[],
  );
  const candidates = new Map<string, Set<string>>();
  for (const row of rows) {
    if (own.has(row.member)) continue;
    const members = candidates.get(row.id) ?? new Set<string>();
    members.add(row.member);
    candidates.set(row.id, members);
  }
  const matches = [...candidates].filter(([, members]) => [...members].sort().join('\n') === requested);
  return matches.length === 1 ? { source, accountId, nativeConversationId: matches[0]![0] } : null;
}

/** Internal Reader-to-main evidence, never a renderer argument. The record revision
 * fences replacement; native catalog/profile witnesses are re-read by their exact keys. */
export interface ChatRecipientProof {
  recipient: ChatRecipient;
  witness: RecipientWitness;
}
export function prepareChatDraftRecipients(db: Db, recipients: ChatRecipient[]): ChatRecipientProof[] {
  return recipients.map((input) => {
    const recipient = canonicalChatRecipient(db, input);
    const witness = CHAT_ADAPTERS[recipient.source].recipientProof(db, recipient);
    if (!witness) throw new Error('chat-recipient-unavailable');
    return { recipient, witness };
  });
}
/** Bounded exact-key revalidation inside the save transaction. No account-history walk. */
export function validateChatDraftRecipientProof(
  db: Db,
  proof: ChatRecipientProof,
  input: ChatRecipient,
): ChatRecipient {
  const r = proof.recipient,
    w = proof.witness,
    a = requireChatAccount(db, r.source, r.accountId),
    n = r.nativeId;
  if (
    !validRecipient(r, a) ||
    r.source !== input.source ||
    r.accountId !== input.accountId ||
    n !== input.nativeId ||
    r.kind !== input.kind
  )
    throw new Error('chat-recipient-unavailable');
  const held = CHAT_ADAPTERS[r.source].recipientProofValid(db, r, w);
  if (!held) throw new Error('chat-recipient-unavailable');
  return r;
}
