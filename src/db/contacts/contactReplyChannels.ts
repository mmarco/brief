/**
 * A Contact's reply channels (add-contact-ask-and-reply D148): one entry per source account Brief can write to the
 * Contact on, through that source's existing explicit writer. A reader read; nothing here writes.
 *
 * Only the identities the Contact holds count (`contact_identity_holders`, so a shared identity lists for each
 * holder), and only accounts that are enabled and not being disconnected or deleted:
 *
 *   Slack     the held `im` whose `dm_user_id` is one of the Contact's `slack:<team>:<user>` handles; else nothing,
 *             since Brief never starts a Slack conversation.
 *   WhatsApp  the held direct chat (`HELD_DIRECT_SQL`), else the most recently used phone.
 *   iMessage  the held direct chat with its service, else an approved address: `imessage` for an email address,
 *             and for a phone the service its newest message used, else `imessage`.
 *   Mail      Gmail, Apple Mail and Outlook: the most recently used email address. Whether the account can
 *             compose is main's fact; the renderer intersects these with `composeAccounts`.
 *
 * Where a channel has several addresses it takes the one the user chose, else one with a held conversation, else
 * the one either person used most recently (in that account, then anywhere). `lastUsedAt` is the newest record
 * either person sent on the address in that account.
 */
import { legacyPhoneForms, phoneLabel } from '../../shared/node/phone';
import type { Db } from '../index';
import {
  CONTACT_REPLY_SOURCES,
  type ContactReplyChannel,
  type ContactReplySource,
  type ContactReplyStep,
} from '../../shared/web/types/contacts';
import { slackAccount } from '../slack/slackAccounts';
import { whatsappStoreFor } from '../whatsapp/whatsappAccounts';
import type { SourceConversationRef } from '../../shared/web/chat';
import { resolveContactId } from './contactClustering';
import { HIDDEN_PHASES_SQL } from '../source/sourceAccounts';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { requireChatAccount } from '../chat/chatLocalState';
import { linkedContactHoldersSql } from '../ask/chatContactLinkStore';

export {
  clearContactReplyDraft,
  deleteAccountReplyChannels,
  deleteContactReplyChannels,
  setContactReplyChannel,
} from './contactReplyChannelStore';

const MAIL_SOURCES: ReadonlySet<ContactReplySource> = new Set(['gmail', 'apple-mail', 'outlook-mail']);

type IdentityKind = 'email' | 'phone' | 'handle';
interface Identity {
  kind: IdentityKind;
  value: string;
}
interface Account {
  id: string;
  source: ContactReplySource;
  label: string;
}
interface Choice {
  address: string;
  draftRef: string | null;
  chosenAt: number;
}
/** One address a channel could write to, with the conversation Brief holds for it there. */
interface Candidate {
  address: string;
  label: string;
  conversation: SourceConversationRef | null;
  imessageService?: 'imessage' | 'sms';
}

/**
 * Every channel Brief can write to this Contact on, chosen first, then the most recently used. `savedChoices: false`
 * reads the channels alone, for the hot-read probe on a profile older than migration 087 (no choices table).
 */
export function contactReplyChannels(
  db: Db,
  requestedId: string,
  opts: { savedChoices?: boolean } = {},
): ContactReplyChannel[] {
  const contactId = resolveContactId(db, requestedId);
  const identities = db
    .prepare(
      `SELECT identity_kind kind,identity_value value FROM contact_identity_holders
  WHERE contact_id=? AND identity_kind IN ('email','phone','handle') ORDER BY identity_kind,identity_value`,
    )
    .all(contactId) as Identity[];
  if (!identities.length) return [];
  const used = usage(db, contactId);
  const choices = opts.savedChoices === false ? new Map<string, Choice>() : savedChoices(db, contactId);
  const channels: ContactReplyChannel[] = [];
  for (const account of enabledAccounts(db)) {
    const candidates = candidatesOf(db, account, identities);
    if (!candidates.length) continue;
    const choice = choices.get(`${account.source}\n${account.id}`);
    const picked = pick(candidates, account.id, choice?.address, used);
    const step = stepOf(db, account);
    channels.push({
      source: account.source,
      accountId: account.id,
      accountLabel: account.label,
      address: picked.address,
      label: picked.label,
      conversation: picked.conversation,
      ...(picked.imessageService ? { imessageService: picked.imessageService } : {}),
      lastUsedAt: used.inAccount.get(`${account.id}\n${picked.address}`) ?? null,
      chosenAt: choice?.chosenAt ?? null,
      draftRef: choice && choice.address === picked.address ? choice.draftRef : null,
      ...(step ? { step } : {}),
    });
  }
  return channels.sort(
    (a, b) =>
      descNullsLast(a.chosenAt, b.chosenAt) ||
      descNullsLast(a.lastUsedAt, b.lastUsedAt) ||
      CONTACT_REPLY_SOURCES.indexOf(a.source) - CONTACT_REPLY_SOURCES.indexOf(b.source) ||
      a.accountId.localeCompare(b.accountId),
  );
}

/**
 * What the account needs before it can send, from its one account row: the same facts the account's coverage
 * summary reports (`sessionLost`, `linkLost`), without reading the whole summary on every Contact page.
 */
function stepOf(db: Db, account: Account): ContactReplyStep | null {
  if (account.source === 'slack') return slackAccount(db, account.id)?.session_lost_at ? 'slack-session-lost' : null;
  if (account.source === 'whatsapp')
    return whatsappStoreFor(db, account.id)?.link_state === 'logged-out' ? 'whatsapp-link-lost' : null;
  return null;
}

const descNullsLast = (a: number | null, b: number | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;

/** The accounts a reply can go through: enabled, and not being disconnected or deleted. */
function enabledAccounts(db: Db): Account[] {
  return db
    .prepare(
      `SELECT a.id,a.source,COALESCE(NULLIF(trim(a.label),''),a.account_key) label FROM source_accounts a
  JOIN source_connections c ON c.account_id=a.id
  WHERE a.source IN (${CONTACT_REPLY_SOURCES.map(() => '?').join(',')}) AND c.enabled=1 AND c.phase NOT IN ${HIDDEN_PHASES_SQL}
  ORDER BY a.source,a.id`,
    )
    .all(...CONTACT_REPLY_SOURCES) as Account[];
}

/** The user's choices for this Contact and any Contact merged into it; the newest per source account wins. */
function savedChoices(db: Db, contactId: string): Map<string, Choice> {
  const rows = db
    .prepare(
      `${linkedContactHoldersSql('?')}
  SELECT source,account_id,address,draft_ref,chosen_at FROM contact_reply_channels
  WHERE contact_id IN (SELECT id FROM holders) ORDER BY chosen_at ASC`,
    )
    .all(contactId) as Array<{
    source: string;
    account_id: string;
    address: string;
    draft_ref: string | null;
    chosen_at: number;
  }>;
  return new Map(
    rows.map((r) => [
      `${r.source}\n${r.account_id}`,
      { address: r.address, draftRef: r.draft_ref, chosenAt: r.chosen_at },
    ]),
  );
}

/** When each of the Contact's addresses was last used: per account, and anywhere. */
function usage(db: Db, contactId: string): { inAccount: Map<string, number>; anywhere: Map<string, number> } {
  const rows = db
    .prepare(
      `SELECT r.account_id,p.identity_value value,MAX(p.source_timestamp) at
  FROM source_participant_identifiers p
  JOIN contact_identity_holders i ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value AND i.contact_id=?
  JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
  JOIN source_connections c ON c.account_id=r.account_id
  WHERE p.self=0 AND p.resource=0 AND p.source_timestamp IS NOT NULL AND ${sourceEligibleSql('r', 'c', 'active', db)}
  GROUP BY r.account_id,p.identity_value`,
    )
    .all(contactId) as Array<{ account_id: string; value: string; at: number }>;
  const inAccount = new Map<string, number>(),
    anywhere = new Map<string, number>();
  for (const r of rows) {
    inAccount.set(`${r.account_id}\n${r.value}`, r.at);
    anywhere.set(r.value, Math.max(anywhere.get(r.value) ?? r.at, r.at));
  }
  return { inAccount, anywhere };
}

/**
 * The address a channel writes to: the user's choice while the Contact still holds it, else one with a held
 * conversation, else the most recently used in this account, then anywhere, then the first in order.
 */
function pick(
  candidates: readonly Candidate[],
  accountId: string,
  chosen: string | undefined,
  used: { inAccount: Map<string, number>; anywhere: Map<string, number> },
): Candidate {
  const saved = candidates.find((c) => c.address === chosen);
  if (saved) return saved;
  const ranked = [...candidates].sort(
    (a, b) =>
      Number(b.conversation !== null) - Number(a.conversation !== null) ||
      descNullsLast(
        used.inAccount.get(`${accountId}\n${a.address}`) ?? null,
        used.inAccount.get(`${accountId}\n${b.address}`) ?? null,
      ) ||
      descNullsLast(used.anywhere.get(a.address) ?? null, used.anywhere.get(b.address) ?? null) ||
      a.address.localeCompare(b.address),
  );
  return ranked[0]!;
}

function candidatesOf(db: Db, account: Account, identities: readonly Identity[]): Candidate[] {
  if (MAIL_SOURCES.has(account.source))
    return identities
      .filter((i) => i.kind === 'email')
      .map((i) => ({ address: i.value, label: i.value, conversation: null }));
  if (account.source === 'slack') return slackCandidates(db, account, identities);
  if (account.source === 'whatsapp') {
    const phones = identities.filter((i) => i.kind === 'phone');
    if (!phones.length) return [];
    const held = heldDirect(db, 'whatsapp', account.id, phones);
    return phones.map((i) => ({
      address: i.value,
      label: phoneLabel(i.value),
      conversation: held.get(i.value)?.ref ?? null,
    }));
  }
  return imessageCandidates(db, account, identities);
}

/** Slack: only a held DM with one of the Contact's handles in this workspace. */
function slackCandidates(db: Db, account: Account, identities: readonly Identity[]): Candidate[] {
  const team = db.prepare('SELECT team_id FROM slack_accounts WHERE account_id=?').pluck().get(account.id) as
    string | undefined;
  if (team === undefined) return [];
  // Handle identities are stored lower-cased (`slack:t0abc:u1abc`); Slack's own ids are upper-case.
  const prefix = `slack:${team}:`.toLowerCase();
  const users = new Map(
    identities
      .filter((i) => i.kind === 'handle' && i.value.toLowerCase().startsWith(prefix))
      .map((i) => [i.value.slice(prefix.length).toLowerCase(), i.value]),
  );
  if (!users.size) return [];
  const ims = db
    .prepare(
      `SELECT c.conversation_id,c.dm_user_id,lower(c.dm_user_id) user_key,c.name,p.display_name,p.real_name,p.handle
  FROM slack_conversations c LEFT JOIN slack_profiles p ON p.account_id=c.account_id AND p.user_id=c.dm_user_id
  WHERE c.account_id=? AND c.kind='im' AND lower(c.dm_user_id) IN (${[...users.keys()].map(() => '?').join(',')})
  ORDER BY c.conversation_id`,
    )
    .all(account.id, ...users.keys()) as Array<{
    conversation_id: string;
    dm_user_id: string;
    user_key: string;
    name: string;
    display_name: string | null;
    real_name: string | null;
    handle: string | null;
  }>;
  return ims.map((im) => {
    // The person's Slack name in the order the recipient picker labels them (`recipientIdentitiesSql`): display name
    // (Slack's @-name), real name, then a stored handle, else the DM's own name. A canonical identity handle
    // (`slack:<team>:<user>`, what Brief's mapper stores) or the bare user id is no name.
    const name = [im.display_name, im.real_name, im.handle, im.name]
      .map((n) => n?.trim())
      .find((n) => n && n.toLowerCase() !== im.user_key && !n.toLowerCase().startsWith('slack:'));
    return {
      address: users.get(im.user_key)!,
      label: `@${name ?? im.dm_user_id}`,
      conversation: { source: 'slack', accountId: account.id, nativeConversationId: im.conversation_id },
    };
  });
}

/** iMessage: phones and email addresses, each in its held direct chat or as an approved address. */
function imessageCandidates(db: Db, account: Account, identities: readonly Identity[]): Candidate[] {
  const addresses = identities.filter((i) => i.kind === 'phone' || i.kind === 'email');
  if (!addresses.length) return [];
  const held = heldDirect(db, 'imessage', account.id, addresses);
  // The newest message the number took part in, by its stored value or an older form of it (the
  // `imessage_participant_self` index).
  const lastService = db
    .prepare(
      `SELECT m.service FROM imessage_message_participants p JOIN imessage_messages m ON m.record_id=p.record_id
  WHERE p.value IN (SELECT value FROM json_each(?)) AND p.is_self=0 AND m.account_id=? ORDER BY m.timestamp DESC LIMIT 1`,
    )
    .pluck();
  return addresses.map((i) => {
    const chat = held.get(i.value);
    const service = chat
      ? chat.service
      : i.kind === 'phone'
        ? (lastService.get(JSON.stringify([i.value, ...legacyPhoneForms(i.value)]), account.id) as string | undefined)
        : undefined;
    return {
      address: i.value,
      label: i.kind === 'phone' ? phoneLabel(i.value) : i.value,
      conversation: chat?.ref ?? null,
      imessageService: imessageServiceOf(service),
    };
  });
}

/** Messages' service name as a Send's: SMS (and RCS) are not iMessage. */
const imessageServiceOf = (service: string | undefined): 'imessage' | 'sms' =>
  service !== undefined && /^(sms|rcs)$/i.test(service) ? 'sms' : 'imessage';

/**
 * One statement per account: the direct chats (`kind='direct'` / `is_group=0`) whose only member other than the
 * user is one of the Contact's addresses, found from the address through the member value indexes. The user's own
 * members are the ones the account's store or a self participant names (the `*_participant_native`/`_self` indexes).
 * An address held in two such chats is ambiguous and has none. This is `matchChatRecipients`' one-to-one rule for a
 * single recipient, restricted to direct chats: a group that happens to hold only the two of them is not the chat
 * with the person, and running that function per native id would enumerate the whole account each time. CROSS JOIN
 * keeps the Contact's few identities as the outer loop (SQLite otherwise scans the account's members first).
 */
const HELD_DIRECT_SQL: Record<'whatsapp' | 'imessage', string> = {
  whatsapp: `SELECT json_extract(f.value,'$[0]') address,min(c.chat_jid) id,count(DISTINCT c.chat_jid) n,NULL service
  FROM json_each(@forms) f
  CROSS JOIN whatsapp_chat_members cm ON cm.value=json_extract(f.value,'$[2]') AND cm.account_id=@accountId AND cm.kind='phone'
  JOIN whatsapp_chats c ON c.account_id=cm.account_id AND c.chat_jid=cm.chat_jid AND c.kind='direct'
  WHERE json_extract(f.value,'$[1]')='phone'
  AND NOT EXISTS(SELECT 1 FROM whatsapp_chat_members o WHERE o.account_id=cm.account_id AND o.chat_jid=cm.chat_jid AND o.jid<>cm.jid
    AND NOT EXISTS(SELECT 1 FROM whatsapp_stores s WHERE s.account_id=o.account_id AND (s.own_jid=o.jid OR s.own_lid=o.jid))
    AND NOT EXISTS(SELECT 1 FROM whatsapp_message_participants me JOIN whatsapp_messages mm ON mm.record_id=me.record_id
      WHERE me.jid=o.jid AND me.is_self=1 AND mm.account_id=o.account_id))
  GROUP BY 1`,
  imessage: `SELECT json_extract(f.value,'$[0]') address,min(c.chat_guid) id,count(DISTINCT c.chat_guid) n,min(c.service) service
  FROM json_each(@forms) f
  CROSS JOIN imessage_chat_members cm ON cm.account_id=@accountId AND cm.value=json_extract(f.value,'$[2]') AND cm.kind=json_extract(f.value,'$[1]')
  JOIN imessage_chats c ON c.account_id=cm.account_id AND c.chat_guid=cm.chat_guid AND c.is_group=0
  WHERE NOT EXISTS(SELECT 1 FROM imessage_chat_members o WHERE o.account_id=cm.account_id AND o.chat_guid=cm.chat_guid AND o.value<>cm.value
    AND NOT EXISTS(SELECT 1 FROM imessage_message_participants me JOIN imessage_messages mm ON mm.record_id=me.record_id
      WHERE me.value=o.value AND me.is_self=1 AND mm.account_id=o.account_id))
  GROUP BY 1`,
};

/**
 * The values a source row may hold for each of the Contact's addresses, as `[address, kind, value]`: the address
 * itself and, for a phone, its older forms (`legacyPhoneForms`, the formatter's own rule), so a chat member or
 * participant written before a re-key still meets the identity through the value index, as `stored_phone()` would.
 */
function sourceForms(addresses: readonly Identity[]): Array<[string, IdentityKind, string]> {
  return addresses.flatMap((i) =>
    [i.value, ...(i.kind === 'phone' ? legacyPhoneForms(i.value) : [])].map((value): [string, IdentityKind, string] => [
      i.value,
      i.kind,
      value,
    ]),
  );
}

/** A lookup that found the account changing under it (a Disconnect began after the account was listed). */
const CHAT_LOOKUP_ERRORS = new Set([
  'chat-account-removing',
  'chat-recipient-unavailable',
  'invalid-chat-account',
  // The account itself went (`getSourceAccount`/`getSourceConnection`): the same race, one step further.
  'unknown-account',
  'disabled-account',
]);

/**
 * The held direct conversations with the Contact on a WhatsApp or iMessage account, by the Contact's address. A
 * lookup refused for the account counts as no held chat there, so one account never fails the whole read.
 */
function heldDirect(
  db: Db,
  source: 'whatsapp' | 'imessage',
  accountId: string,
  addresses: readonly Identity[],
): Map<string, { ref: SourceConversationRef; service: string | undefined }> {
  const held = new Map<string, { ref: SourceConversationRef; service: string | undefined }>();
  try {
    requireChatAccount(db, source, accountId);
    const rows = db
      .prepare(HELD_DIRECT_SQL[source])
      .all({ accountId, forms: JSON.stringify(sourceForms(addresses)) }) as Array<{
      address: string;
      id: string;
      n: number;
      service: string | null;
    }>;
    for (const r of rows)
      if (r.n === 1)
        held.set(r.address, {
          ref: { source, accountId, nativeConversationId: r.id },
          service: r.service ?? undefined,
        });
  } catch (error) {
    if (!(error instanceof Error && CHAT_LOOKUP_ERRORS.has(error.message))) throw error;
    held.clear();
  }
  return held;
}
