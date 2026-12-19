/** Acquired preferences at their original target. Never use conversation star aggregation for a message fact. */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { SourceAttentionFacts } from '../../shared/web/attention';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE } from './inboxMembership';
import { whatsappStarredKnown } from '../whatsapp/whatsappStarred';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { OUTLOOK_HELD_SQL } from '../outlook-mail/outlookMail';
import { effectiveMessageStarSql, messageStarStates } from '../stars/messageStars';
import { conversationStarOptOutSql } from '../chat/conversationStarOptOuts';

/** Corpus counterpart of the bounded adapter. Alias m is a held source message;
 * the enclosing query owns account/removal fences and binds attentionNow.
 * `messageStar` is the message's effective exact-message star (complete-uat-ws03 D10; unify-inbox-stars D2; its one
 * owner is src/db/stars/messageStars.ts): a Brief choice, else the provider's own star (Gmail, Outlook, Apple Mail,
 * WhatsApp), so a Brief-local "not starred" choice gives a known false. Slack and Messages have no provider message
 * star and stay unknown without a Brief star. A record-keyed Brief mail star still counts. Slack's `conversationStar`
 * is its starred conversation without a Brief-local opt-out (D3); unacquired preferences stay unknown. */
export function sourceAttentionSql(source: InboxSource): {
  messageStar: string;
  conversationStar: string;
  localStar: string;
  muteActive: string;
  nextChangeAt: string;
} {
  const facts = {
    messageStar: 'NULL',
    conversationStar: 'NULL',
    localStar: '0',
    muteActive: 'NULL',
    nextChangeAt: 'NULL',
  };
  const native = INBOX_NATIVE_COLUMN[source];
  const star = effectiveMessageStarSql('m.record_id', source, 'm');
  if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail') {
    const localRecord = `EXISTS(SELECT 1 FROM inbox_mail_stars ms WHERE ms.account_id=m.account_id AND ms.identity_kind='record' AND ms.identity_id=m.record_id)`;
    facts.messageStar = `(${star}=1 OR ${localRecord})`;
    facts.localStar = `EXISTS(SELECT 1 FROM inbox_mail_stars cs WHERE cs.account_id=m.account_id AND cs.identity_kind='native' AND cs.identity_id=m.${native})`;
    if (source === 'gmail')
      facts.muteActive = `CASE WHEN nullif(m.thread_id,'') IS NULL THEN NULL
      WHEN EXISTS(SELECT 1 FROM gmail_muted_threads gm WHERE gm.account_id=m.account_id AND gm.native_thread_id=m.thread_id) THEN 1
      WHEN EXISTS(SELECT 1 FROM gmail_mute_state gs JOIN source_connections c ON c.account_id=gs.account_id
        WHERE gs.account_id=m.account_id AND gs.generation=CAST(c.generation AS TEXT)) THEN 0
      ELSE NULL END`;
  } else {
    // The canonical key is JSON.stringify(['conversation', source, accountId, nativeId]).
    // Seek its unique index for each message instead of scanning every favorite in the account.
    facts.localStar = `EXISTS(SELECT 1 FROM chat_favorites cf WHERE cf.target_key=json_array('conversation','${source}',m.account_id,m.${native}))`;
    if (source === 'slack') {
      const preference = `FROM slack_conversations sc WHERE sc.account_id=m.account_id AND sc.conversation_id=m.${native} AND sc.preferences_acquired_at IS NOT NULL`;
      const optedOut = conversationStarOptOutSql(source, 'sc.account_id', 'sc.conversation_id');
      facts.conversationStar = `(SELECT sc.starred=1 AND NOT ${optedOut} ${preference})`;
      facts.muteActive = `(SELECT sc.muted ${preference})`;
    } else if (source === 'whatsapp') {
      // The effective star already reads WhatsApp's own star; it is known once the account's stars were acquired.
      facts.messageStar = `CASE WHEN ${star}=1 THEN 1 WHEN EXISTS(SELECT 1 FROM whatsapp_starred_state ws WHERE ws.account_id=m.account_id)
        THEN 0 ELSE NULL END`;
      facts.muteActive = `(SELECT CASE WHEN wc.mute_state='permanent' THEN 1 WHEN wc.mute_state='unmuted' THEN 0
        WHEN wc.mute_state='until' AND wc.mute_until IS NOT NULL THEN wc.mute_until>@attentionNow ELSE NULL END
        FROM whatsapp_chats wc WHERE wc.account_id=m.account_id AND wc.chat_jid=m.chat_jid)`;
      facts.nextChangeAt = `(SELECT wc.mute_until FROM whatsapp_chats wc WHERE wc.account_id=m.account_id AND wc.chat_jid=m.chat_jid
        AND wc.mute_state='until' AND wc.mute_until>@attentionNow)`;
    }
    // Slack and Messages have no message star of their own: only a Brief star is known, else it stays unknown.
    if (source === 'slack' || source === 'imessage' || source === 'teams')
      facts.messageStar = `CASE WHEN ${star}=1 THEN 1 ELSE NULL END`;
  }
  return facts;
}

export function sourceAttentionFacts(
  db: Db,
  ref: InboxConversationRef,
  recordId: string,
  now: number,
): SourceAttentionFacts {
  const facts: SourceAttentionFacts = {
    source: ref.source,
    accountId: ref.accountId,
    nativeTarget: ref.identity.id,
    identityKind: ref.identity.kind,
    messageStar: null,
    conversationStar: null,
    muteActive: null,
    capabilities: { messageStar: 'unsupported', conversationStar: 'unsupported', mute: 'unsupported' },
    origins: [],
    nextChangeAt: null,
  };
  const native = INBOX_NATIVE_COLUMN[ref.source];
  const record = stmt(
    db,
    `SELECT m.* FROM ${INBOX_TABLE[ref.source]} m
    JOIN source_records r ON r.id=m.record_id
    JOIN source_connections c ON c.account_id=m.account_id
    WHERE m.record_id=? AND m.account_id=? AND r.state='live'${ref.source === 'outlook-mail' ? ` AND ${OUTLOOK_HELD_SQL}` : ''}
      AND c.phase NOT IN ('deleting','disconnecting')
      AND ${ref.identity.kind === 'native' ? `m.${native}=?` : `nullif(m.${native},'') IS NULL AND m.record_id=?`}`,
  ).get(recordId, ref.accountId, ref.identity.id) as Record<string, unknown> | undefined;
  if (!record) return facts;
  // The message's effective exact-message star (complete-uat-ws03 D10; unify-inbox-stars D2), as the corpus SQL reads
  // it: a Brief choice, else the provider's own star. `briefStar` is a Brief message star (a starred row that is not the
  // provider's: not `provider`, not `synced`); `own` is the provider's star that no Brief choice replaced.
  const star = messageStarStates(db, [recordId])[0]!;
  const briefStar = star.starred && star.sync !== 'provider' && star.sync !== 'synced';
  const own = star.starred && !briefStar;

  if (ref.source === 'gmail' || ref.source === 'apple-mail' || ref.source === 'outlook-mail') {
    facts.messageStar = own || briefStar;
    facts.capabilities.messageStar = 'known';
    if (own) facts.origins.push(ref.source);
    if (briefStar) facts.origins.push('brief');
    const local = stmt(
      db,
      `SELECT 1 FROM inbox_mail_stars
      WHERE account_id=? AND identity_kind='record' AND identity_id=?`,
    ).get(ref.accountId, recordId);
    if (local) {
      facts.messageStar = true;
      if (!facts.origins.includes('brief')) facts.origins.push('brief');
    }
    if (ref.source === 'gmail' && ref.identity.kind === 'native') {
      const positive = stmt(db, 'SELECT 1 FROM gmail_muted_threads WHERE account_id=? AND native_thread_id=?').get(
        ref.accountId,
        ref.identity.id,
      );
      const complete = stmt(
        db,
        `SELECT 1 FROM gmail_mute_state gs JOIN source_connections c ON c.account_id=gs.account_id
         WHERE gs.account_id=? AND gs.generation=CAST(c.generation AS TEXT)`,
      ).get(ref.accountId);
      facts.capabilities.mute = positive || complete ? 'known' : 'unknown';
      facts.muteActive = positive ? true : complete ? false : null;
    }
  } else if (ref.source === 'slack') {
    // Slack's star without a Brief-local opt-out of this account's conversation (unify-inbox-stars D3).
    const preference = stmt(
      db,
      `SELECT sc.starred AND NOT ${conversationStarOptOutSql('slack', 'sc.account_id', 'sc.conversation_id')} starred,
        sc.muted,sc.preferences_acquired_at FROM slack_conversations sc WHERE sc.account_id=? AND sc.conversation_id=?`,
    ).get(ref.accountId, ref.identity.id) as
      { starred: number; muted: number; preferences_acquired_at: number | null } | undefined;
    const known = preference?.preferences_acquired_at != null;
    facts.capabilities.conversationStar = known ? 'known' : 'unknown';
    facts.capabilities.mute = known ? 'known' : 'unknown';
    if (known && preference) {
      facts.conversationStar = preference.starred === 1;
      facts.muteActive = preference.muted === 1;
      if (facts.conversationStar) facts.origins.push('slack');
    }
  } else if (ref.source === 'whatsapp') {
    const known = whatsappStarredKnown(db, ref.accountId);
    facts.capabilities.messageStar = known ? 'known' : 'unknown';
    if (known) {
      // The effective star (D2): WhatsApp's own star unless a Brief choice replaced it.
      facts.messageStar = star.starred;
      if (own) facts.origins.push('whatsapp');
    }
    const mute = stmt(
      db,
      `SELECT mute_state,mute_until FROM whatsapp_chats
      WHERE account_id=? AND chat_jid=?`,
    ).get(ref.accountId, ref.identity.id) as { mute_state: string | null; mute_until: number | null } | undefined;
    const muteKnown =
      mute?.mute_state === 'unmuted' ||
      mute?.mute_state === 'permanent' ||
      (mute?.mute_state === 'until' && mute.mute_until !== null);
    facts.capabilities.mute = muteKnown ? 'known' : 'unknown';
    if (muteKnown && mute) {
      facts.muteActive =
        mute.mute_state === 'permanent' ||
        (mute.mute_state === 'until' && mute.mute_until !== null && mute.mute_until > now);
      if (mute.mute_state === 'until' && mute.mute_until !== null && mute.mute_until > now)
        facts.nextChangeAt = mute.mute_until;
    }
  }
  // A chat's Brief star counts as its exact-message star (Slack and Messages have none of their own).
  if ((ref.source === 'slack' || ref.source === 'imessage' || ref.source === 'whatsapp') && briefStar) {
    facts.messageStar = true;
    facts.origins.push('brief');
  }
  return facts;
}
