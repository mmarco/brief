import type { Db } from '../index';
import type { DmHeadingParticipant, SourceConversationRef } from '../../shared/web/chat';
import type { SlackParty, SlackParticipant } from '../../source/contract';
import { chatLabel, contactBySlackIdentity, recordContacts } from '../contacts/recordContacts';
import { contactName } from '../../shared/web/sourceInspection';
import { cleanText } from '../source/inspectionHelpers';
import { slackCatalogMembers } from '../../shared/node/slackCatalogMembers';
import { parseSlackAccountKey } from '../slack/slackAccounts';
import { firstName, GROUP_FIRST_NAMES } from '../searchPlace';
/** Provider Chat labels only: current verified Contacts, then the exact account's held Slack names. */
export function slackChatLabel(
  db: Db,
  ref: SourceConversationRef,
  catalog: { label: string; kind: string },
  heading?: { participants?: DmHeadingParticipant[]; tail?: string },
): string {
  const fallback = cleanText(catalog.label || ref.nativeConversationId);
  if (catalog.kind !== 'im' && catalog.kind !== 'mpim') return fallback;
  const identityLabel = (text: string): boolean => text.toLowerCase() === ref.nativeConversationId.toLowerCase();
  const labelIds = fallback.trim().split(/[\s,;]+/),
    memberLabel = labelIds.every((id) => /^[UWB][A-Z0-9]+$/.test(id));
  const generatedGroup = catalog.kind === 'mpim' && /^(?:mpdm|mdmm)-/i.test(fallback);
  if (catalog.kind === 'mpim' && !generatedGroup && !identityLabel(fallback) && !memberLabel) return fallback;
  const account = db.prepare('SELECT user_id,team_id FROM slack_accounts WHERE account_id=?').get(ref.accountId) as
    { user_id: string; team_id: string } | undefined;
  const retainedKey = account
    ? undefined
    : (
        db.prepare("SELECT account_key FROM source_accounts WHERE id=? AND source='slack'").get(ref.accountId) as
          { account_key: string } | undefined
      )?.account_key;
  const retainedIdentity = retainedKey ? parseSlackAccountKey(retainedKey) : null;
  const selfId = account?.user_id ?? retainedIdentity?.userId;
  const teamId = account?.team_id ?? retainedIdentity?.teamId;
  if (!selfId || !teamId) return fallback;
  const facts = db
    .prepare('SELECT dm_user_id,member_ids_json FROM slack_conversations WHERE account_id=? AND conversation_id=?')
    .get(ref.accountId, ref.nativeConversationId) as { dm_user_id: string | null; member_ids_json: string | null };
  const dm = facts.dm_user_id;
  const catalogIds = facts.member_ids_json === null ? null : slackCatalogMembers(JSON.parse(facts.member_ids_json));
  const message = db
    .prepare(
      `SELECT m.record_id,m.members_json,m.participants_json FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=? AND m.conversation_id=? AND m.system=0 ORDER BY m.ts DESC,m.record_id DESC LIMIT 1`,
    )
    .get(ref.accountId, ref.nativeConversationId) as
    { record_id: string; members_json: string; participants_json: string } | undefined;
  const contacts = message ? recordContacts(db, [message.record_id]).get(message.record_id) : undefined;
  const members = new Map<string, SlackParty>();
  if (message) {
    const participants = JSON.parse(message.participants_json) as SlackParticipant[];
    const self = new Set([selfId, ...participants.filter((p) => p.self).map((p) => p.party.userId)]);
    for (const p of [
      ...(JSON.parse(message.members_json) as SlackParty[]),
      ...participants.filter((p) => !p.self).map((p) => p.party),
    ]) {
      if (!self.has(p.userId)) {
        const old = members.get(p.userId);
        if (!old || (!old.name && p.name)) members.set(p.userId, p);
      }
    }
  }
  if (catalogIds !== null) {
    const recorded = new Map(members);
    members.clear();
    for (const id of catalogIds)
      if (id !== selfId)
        members.set(
          id,
          recorded.get(id) ?? {
            userId: id,
            value: `slack:${teamId}:${id}`,
            name: null,
            bot: id.startsWith('B'),
          },
        );
  }
  if (
    catalog.kind === 'mpim' &&
    !generatedGroup &&
    !identityLabel(fallback) &&
    !labelIds.every((id) => id === selfId || members.has(id))
  )
    return fallback;
  const resolvedContacts = new Map<string, DmHeadingParticipant['contact']>();
  const name = (id: string): string => {
    const party = members.get(id),
      value = party?.value ?? `slack:${teamId}:${id}`;
    const contact = contactBySlackIdentity(db, value) ?? contacts?.contactOf(value) ?? null;
    resolvedContacts.set(id, contact);
    const verified = contactName(contact);
    if (verified) return verified;
    const profile = db
      .prepare(
        `SELECT p.display_name,p.real_name,p.handle,p.title FROM slack_profiles p JOIN source_records r ON r.id=p.record_id AND r.state='live'
      WHERE p.account_id=? AND p.user_id=?`,
      )
      .get(ref.accountId, id) as
      { display_name: string | null; real_name: string | null; handle: string; title: string | null } | undefined;
    for (const text of [profile?.display_name, profile?.real_name, profile?.handle, profile?.title, party?.name]) {
      const label = text ? cleanText(text).trim() : '';
      if (label && label.toLowerCase() !== id.toLowerCase() && label.toLowerCase() !== value.toLowerCase())
        return label;
    }
    return id;
  };
  if (catalog.kind === 'im') {
    const id =
      catalogIds !== null
        ? (members.keys().next().value as string | undefined)
        : dm && dm !== selfId
          ? dm
          : (members.keys().next().value as string | undefined);
    if (!id) return fallback;
    // Reuse the direct-chat rule only with this exact counterpart's projected parties.
    const exact = contacts
      ? {
          ...contacts,
          parties: contacts.parties.filter(
            (p) => p.self || p.value === (members.get(id)?.value ?? `slack:${teamId}:${id}`),
          ),
        }
      : undefined;
    const localName = name(id);
    const fallbackIdentity =
      identityLabel(fallback) ||
      fallback.toLowerCase() === id.toLowerCase() ||
      fallback.toLowerCase() === (members.get(id)?.value ?? `slack:${teamId}:${id}`).toLowerCase();
    const label =
      chatLabel(exact, { kind: 'direct', name: null }, localName === id && !fallbackIdentity ? fallback : localName) ??
      fallback;
    if (heading)
      heading.participants = [
        {
          identity: members.get(id)?.value ?? `slack:${teamId}:${id}`,
          text: label,
          contact: resolvedContacts.get(id) ?? null,
        },
      ];
    return label;
  }
  const ids = [...members.keys()];
  if (!ids.length) return generatedGroup ? ref.nativeConversationId : fallback;
  const labels = ids.slice(0, GROUP_FIRST_NAMES).map((id) => firstName(name(id)));
  const tail = ids.length > labels.length ? ` +${ids.length - labels.length}` : '';
  if (heading) {
    heading.participants = ids.slice(0, GROUP_FIRST_NAMES).map((id, index) => ({
      identity: members.get(id)?.value ?? `slack:${teamId}:${id}`,
      text: labels[index] ?? id,
      contact: resolvedContacts.get(id) ?? null,
    }));
    if (tail) heading.tail = tail;
  }
  return `${labels.join(', ')}${tail}`;
}
export function slackDiscussion(
  db: Db,
  ref: SourceConversationRef,
  parentId: string,
): { clause: string; args: string[]; parentImported: boolean; incomplete: boolean } {
  const parent = db
    .prepare('SELECT reply_count FROM slack_messages WHERE account_id=? AND conversation_id=? AND ts=?')
    .get(ref.accountId, ref.nativeConversationId, parentId) as { reply_count: number } | undefined;
  const held = db
    .prepare('SELECT count(*) FROM slack_messages WHERE account_id=? AND conversation_id=? AND thread_ts=? AND ts<>?')
    .pluck()
    .get(ref.accountId, ref.nativeConversationId, parentId, parentId) as number;
  return {
    clause: '(m.ts=? OR m.thread_ts=?)',
    args: [parentId, parentId],
    parentImported: !!parent,
    incomplete: !parent || held < parent.reply_count,
  };
}
