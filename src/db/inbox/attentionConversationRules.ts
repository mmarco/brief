/** Local conversation choices replace only their inherited conversation layer. */
import type { ConversationAttention, ConversationAttentionInput } from '../../shared/web/attention';
import type {
  AttentionConversationPage,
  AttentionConversationRow,
  AttentionConversationMembersPage,
  PreferenceCapabilities,
} from '../../shared/web/attention';
import { ATTENTION_LEVELS, type AttentionLevel } from '../../shared/web/attention';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import type { Db } from '../index';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, isInboxSource } from './inboxMembership';
import { isChatSource } from '../../shared/web/chat';
import { stmt } from '../statements';
import { sourceAttentionSql } from './attentionSourceFacts';
import { sourceAttentionFacts } from './attentionSourceFacts';
import { visibleInboxAccounts } from './inboxMembership';
import { encodeChatCursor, decodeChatCursor } from '../_cursor';
import { createHash } from 'node:crypto';

/** Outlook Mail's held rule (a folder Brief holds), as setMailStar and the Inbox reads apply it; other sources add nothing. */
const outlookHeld = (source: string, alias = 'm'): string => (source === 'outlook-mail' ? ` AND ${alias}.held=1` : '');

// Keep the small catalog identity map free of Chat reader imports: main's Inbox
// write boundary loads this module before the Chat adapter graph initializes.
const CATALOG = {
  imessage: { table: 'imessage_chats', native: 'chat_guid', label: "coalesce(nullif(display_name,''),identifier)" },
  whatsapp: { table: 'whatsapp_chats', native: 'chat_jid', label: 'name' },
  slack: { table: 'slack_conversations', native: 'conversation_id', label: 'name' },
  teams: { table: 'teams_conversations', native: 'conversation', label: 'name' },
} as const;

export function conversationAttentionSql(source: ConversationAttentionInput['source']): {
  level: string;
  override: string;
} {
  const facts = sourceAttentionSql(source),
    native = INBOX_NATIVE_COLUMN[source];
  // A Teams conversation rule has one owner, teams_conversation_attention (unify-teams-shared-surfaces D6), which the
  // Teams conversation controls and the shared rule writes both use.
  const override =
    source === 'teams'
      ? `(SELECT ta.attention FROM teams_conversation_attention ta WHERE ta.account_id=m.account_id AND ta.conversation=m.${native})`
      : `(SELECT ao.attention FROM attention_conversation_overrides ao JOIN source_accounts sa
    ON sa.id=m.account_id AND sa.source=ao.source AND sa.account_key=ao.account_key
    WHERE ao.source='${source}' AND ao.identity_kind=CASE WHEN nullif(m.${native},'') IS NULL THEN 'record' ELSE 'native' END
    AND ao.native_conversation_id=coalesce(nullif(m.${native},''),m.record_id))`;
  return {
    override,
    level: `(CASE WHEN ${override} IS NOT NULL THEN ${override}
    WHEN ${facts.muteActive}=1 THEN 'never' WHEN ${facts.conversationStar}=1 OR ${facts.localStar}=1
    THEN 'always' ELSE NULL END)`,
  };
}

/** The account key a conversation choice is stored under; refuses an invalid ref, a wrong source or a removing account. */
export function accountKey(db: Db, ref: InboxConversationRef): string {
  requireSource(
    isInboxSource(ref.source) &&
      !!ref.identity?.id &&
      (ref.identity.kind === 'native' || ref.identity.kind === 'record'),
    'invalid-attention-conversation',
  );
  const account = getSourceAccount(db, ref.accountId);
  requireSource(account.source === ref.source, 'attention-account-mismatch');
  requireSource(!phaseHidden(getSourceConnection(db, ref.accountId).phase), 'attention-account-removing');
  return account.account_key;
}

/**
 * Whether Brief holds a live record of the conversation: a native id's rows, or the one record of a record identity.
 * Call `accountKey(db, ref)` first: it validates the ref's source, account and identity, which this check trusts.
 */
export function hasHeldConversationRow(db: Db, ref: InboxConversationRef): boolean {
  const table = INBOX_TABLE[ref.source],
    column = INBOX_NATIVE_COLUMN[ref.source];
  return !!stmt(
    db,
    `SELECT 1 FROM ${table} m JOIN source_records r ON r.id=m.record_id
    WHERE m.account_id=? AND r.state='live'${outlookHeld(ref.source)} AND ${
      ref.identity.kind === 'native' ? `m.${column}=?` : `nullif(m.${column},'') IS NULL AND m.record_id=?`
    } LIMIT 1`,
  ).get(ref.accountId, ref.identity.id);
}

export function conversationAttentionOverride(db: Db, ref: InboxConversationRef): AttentionLevel | null {
  const key = accountKey(db, ref);
  if (ref.source === 'teams')
    return ref.identity.kind === 'native'
      ? ((
          stmt(db, 'SELECT attention FROM teams_conversation_attention WHERE account_id=? AND conversation=?').get(
            ref.accountId,
            ref.identity.id,
          ) as { attention: AttentionLevel } | undefined
        )?.attention ?? null)
      : null;
  const row = stmt(
    db,
    `SELECT attention FROM attention_conversation_overrides
    WHERE source=? AND account_key=? AND identity_kind=? AND native_conversation_id=?`,
  ).get(ref.source, key, ref.identity.kind, ref.identity.id) as { attention: AttentionLevel } | undefined;
  return row?.attention ?? null;
}

export function setConversationAttention(
  db: Db,
  ref: InboxConversationRef,
  level: AttentionLevel | null,
  now: number,
): void {
  requireSource(level === null || ATTENTION_LEVELS.includes(level), 'invalid-attention-level');
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-attention-time');
  db.transaction(() => {
    const key = accountKey(db, ref);
    const held = hasHeldConversationRow(db, ref);
    const catalog =
      !held && isChatSource(ref.source) && ref.identity.kind === 'native'
        ? stmt(
            db,
            `SELECT 1 FROM ${CATALOG[ref.source].table}
        WHERE account_id=? AND ${CATALOG[ref.source].native}=?`,
          ).get(ref.accountId, ref.identity.id)
        : undefined;
    requireSource(held || catalog, 'attention-conversation-missing');
    if (ref.source === 'teams') {
      requireSource(ref.identity.kind === 'native', 'attention-conversation-missing');
      if (level === null)
        stmt(db, 'DELETE FROM teams_conversation_attention WHERE account_id=? AND conversation=?').run(
          ref.accountId,
          ref.identity.id,
        );
      else
        stmt(
          db,
          `INSERT INTO teams_conversation_attention(account_id,conversation,attention,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(account_id,conversation) DO UPDATE SET attention=excluded.attention,updated_at=excluded.updated_at
          WHERE teams_conversation_attention.attention<>excluded.attention`,
        ).run(ref.accountId, ref.identity.id, level, now);
      return;
    }
    const parameters = [ref.source, key, ref.identity.kind, ref.identity.id];
    if (level === null) {
      stmt(
        db,
        `DELETE FROM attention_conversation_overrides
        WHERE source=? AND account_key=? AND identity_kind=? AND native_conversation_id=?`,
      ).run(...parameters);
    } else {
      stmt(
        db,
        `INSERT INTO attention_conversation_overrides
        (source,account_key,identity_kind,native_conversation_id,attention,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(source,account_key,identity_kind,native_conversation_id)
        DO UPDATE SET attention=excluded.attention,updated_at=excluded.updated_at
        WHERE attention_conversation_overrides.attention<>excluded.attention`,
      ).run(...parameters, level, now);
    }
  }).immediate();
}

export function resolveConversationAttention(input: ConversationAttentionInput, now: number): ConversationAttention {
  if (input.override !== null)
    return { level: input.override, origin: 'explicit', capability: 'known', nextChangeAt: null };
  const nextChangeAt = input.nextChangeAt !== null && input.nextChangeAt > now ? input.nextChangeAt : null;
  const expired = input.nextChangeAt !== null && input.nextChangeAt <= now;
  if (input.capabilities.mute === 'known' && input.sourceMute === true && !expired)
    return { level: 'never', origin: 'source-mute', capability: 'known', nextChangeAt };
  if (input.capabilities.conversationStar === 'known' && input.sourceStar === true)
    return { level: 'always', origin: 'source-star', capability: 'known', nextChangeAt };
  if (input.localStar) return { level: 'always', origin: 'local-star', capability: 'known', nextChangeAt };
  const capabilities = [input.capabilities.mute, input.capabilities.conversationStar];
  const capability = capabilities.includes('unknown')
    ? 'unknown'
    : capabilities.includes('known')
      ? 'known'
      : 'unsupported';
  return { level: null, origin: 'none', capability, nextChangeAt };
}

/** The rule manager's source/account page includes acquired catalog targets even without messages. */
export function listAttentionConversations(
  db: Db,
  request: { source: ConversationAttentionInput['source']; accountId: string; limit?: number; cursor?: string },
  now = Date.now(),
): AttentionConversationPage {
  const limit = request.limit ?? 50;
  requireSource(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50, 'invalid-attention-limit');
  requireSource(isInboxSource(request.source), 'invalid-inbox-source');
  requireSource(
    visibleInboxAccounts(db).some((account) => account.id === request.accountId && account.source === request.source),
    'inbox-account-removing',
  );
  const state = stmt(
    db,
    `SELECT coalesce(g.revision,0) revision,c.generation,c.phase
    FROM source_connections c LEFT JOIN inbox_attention_accounts g ON g.account_id=c.account_id
    WHERE c.account_id=?`,
  ).get(request.accountId);
  const crossed =
    request.source === 'whatsapp'
      ? stmt(
          db,
          `SELECT max(mute_until) boundary FROM whatsapp_chats
      WHERE account_id=? AND mute_state='until' AND mute_until<=?`,
        ).get(request.accountId, now)
      : null;
  const generation = createHash('sha256')
    .update(JSON.stringify(['attention-conversations', request.source, request.accountId, state, crossed]))
    .digest('hex');
  const scope = `attention-conversations:${generation}`;
  const position = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  const offset = position ? Number(position.order) : 0;
  requireSource(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1_000_000, 'invalid-attention-cursor');
  const source = request.source;
  const native = INBOX_NATIVE_COLUMN[source];
  const catalog = isChatSource(source) ? CATALOG[source] : null;
  const catalogSql = catalog
    ? `SELECT 'native' kind,c.${catalog.native} nativeId,
       coalesce(nullif(${catalog.label},''),c.${catalog.native}) label,
       1 catalog,NULL recordId FROM ${catalog.table} c WHERE c.account_id=@accountId
       UNION ALL`
    : '';
  const rows = stmt(
    db,
    `WITH targets AS (
    ${catalogSql}
    SELECT CASE WHEN nullif(m.${native},'') IS NULL THEN 'record' ELSE 'native' END kind,
      coalesce(nullif(m.${native},''),m.record_id) nativeId,
      coalesce(nullif(m.${native},''),m.record_id) label,0 catalog,m.record_id recordId
    FROM ${INBOX_TABLE[source]} m JOIN source_records sr ON sr.id=m.record_id AND sr.state='live'
    WHERE m.account_id=@accountId ${source === 'slack' ? 'AND m.system=0' : ''}${outlookHeld(source)}
  ), grouped AS (
    SELECT kind,nativeId,coalesce(max(CASE WHEN catalog=1 THEN label END),max(label)) label,
      max(catalog) catalog,count(recordId) messageCount,min(recordId) recordId
    FROM targets GROUP BY kind,nativeId
  ) SELECT * FROM grouped ORDER BY lower(label),kind,nativeId LIMIT @take OFFSET @offset`,
  ).all({ accountId: request.accountId, take: limit + 1, offset }) as Array<{
    kind: 'native' | 'record';
    nativeId: string;
    label: string;
    catalog: number;
    messageCount: number;
    recordId: string | null;
  }>;
  const page = rows.slice(0, limit);
  const result: AttentionConversationRow[] = page.map((row) => {
    const conversation: InboxConversationRef = {
      source,
      accountId: request.accountId,
      identity: { kind: row.kind, id: row.nativeId },
    };
    const facts = row.recordId ? sourceAttentionFacts(db, conversation, row.recordId, now) : null;
    const capabilities: PreferenceCapabilities = facts?.capabilities ?? {
      messageStar: 'unsupported',
      conversationStar: 'unsupported',
      mute: 'unsupported',
    };
    let sourceStar = facts?.conversationStar ?? null;
    let sourceMute = facts?.muteActive ?? null;
    let nextChangeAt = facts?.nextChangeAt ?? null;
    if (!facts && source === 'slack') {
      const acquired = stmt(
        db,
        `SELECT starred,muted,preferences_acquired_at FROM slack_conversations
        WHERE account_id=? AND conversation_id=?`,
      ).get(request.accountId, row.nativeId) as
        { starred: number; muted: number; preferences_acquired_at: number | null } | undefined;
      capabilities.conversationStar = acquired?.preferences_acquired_at == null ? 'unknown' : 'known';
      capabilities.mute = capabilities.conversationStar;
      if (acquired?.preferences_acquired_at != null) {
        sourceStar = acquired.starred === 1;
        sourceMute = acquired.muted === 1;
      }
    } else if (!facts && source === 'whatsapp') {
      const acquired = stmt(
        db,
        `SELECT mute_state,mute_until FROM whatsapp_chats
        WHERE account_id=? AND chat_jid=?`,
      ).get(request.accountId, row.nativeId) as { mute_state: string | null; mute_until: number | null } | undefined;
      capabilities.mute = acquired?.mute_state ? 'known' : 'unknown';
      if (acquired?.mute_state) {
        sourceMute =
          acquired.mute_state === 'permanent' ||
          (acquired.mute_state === 'until' && acquired.mute_until !== null && acquired.mute_until > now);
        nextChangeAt =
          acquired.mute_state === 'until' && acquired.mute_until !== null && acquired.mute_until > now
            ? acquired.mute_until
            : null;
      }
    }
    const localStar =
      source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail'
        ? row.kind === 'native' &&
          !!stmt(
            db,
            `SELECT 1 FROM inbox_mail_stars WHERE account_id=? AND identity_kind='native' AND identity_id=?`,
          ).get(request.accountId, row.nativeId)
        : !!stmt(
            db,
            `SELECT 1 FROM chat_favorites WHERE source=? AND account_id=? AND kind='conversation' AND conversation_id=?`,
          ).get(source, request.accountId, row.nativeId);
    const attention = resolveConversationAttention(
      {
        source,
        accountId: request.accountId,
        nativeTarget: row.nativeId,
        identityKind: row.kind,
        override: conversationAttentionOverride(db, conversation),
        sourceMute,
        sourceStar,
        localStar,
        capabilities,
        nextChangeAt,
      },
      now,
    );
    const roster =
      source === 'slack' && row.catalog
        ? (stmt(
            db,
            `SELECT member_count,members_acquired_at FROM slack_conversations
          WHERE account_id=? AND conversation_id=?`,
          ).get(request.accountId, row.nativeId) as
            { member_count: number | null; members_acquired_at: number | null } | undefined)
        : undefined;
    return {
      conversation,
      label: row.label,
      origin: row.catalog ? 'catalog' : 'held',
      attention,
      capabilities,
      messageCount: row.messageCount,
      incomplete: attention.capability === 'unknown',
      membersOrigin: row.catalog ? 'native' : 'held',
      membersComplete: roster?.members_acquired_at != null,
      memberCount: roster?.member_count ?? null,
    };
  });
  return {
    rows: result,
    nextCursor: rows.length > limit ? encodeChatCursor(scope, String(offset + limit), 'offset') : null,
    generation,
    incomplete: result.some((row) => row.incomplete),
  };
}

/** A separate bounded roster read keeps catalog pages small. Held parties are only historical witnesses. */
export function listAttentionConversationMembers(
  db: Db,
  request: { conversation: InboxConversationRef; limit?: number; cursor?: string },
): AttentionConversationMembersPage {
  const { conversation: ref } = request;
  const limit = request.limit ?? 50;
  requireSource(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50, 'invalid-attention-limit');
  accountKey(db, ref);
  const current = stmt(
    db,
    `SELECT coalesce(g.revision,0) revision,c.generation,c.phase,
    (SELECT revision FROM inbox_attention_policy WHERE id=1) policy
    FROM source_connections c LEFT JOIN inbox_attention_accounts g ON g.account_id=c.account_id
    WHERE c.account_id=?`,
  ).get(ref.accountId);
  const generation = createHash('sha256')
    .update(JSON.stringify(['attention-members', ref, current]))
    .digest('hex');
  const scope = `attention-members:${generation}`;
  const position = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  const offset = position ? Number(position.order) : 0;
  requireSource(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1_000_000, 'invalid-attention-cursor');
  const native = INBOX_NATIVE_COLUMN[ref.source];
  const catalog = isChatSource(ref.source) && ref.identity.kind === 'native' ? CATALOG[ref.source] : null;
  const catalogExists =
    catalog &&
    stmt(
      db,
      `SELECT 1 FROM ${catalog.table}
    WHERE account_id=? AND ${catalog.native}=?`,
    ).get(ref.accountId, ref.identity.id);
  const heldExists = stmt(
    db,
    `SELECT 1 FROM ${INBOX_TABLE[ref.source]} m
    JOIN source_records sr ON sr.id=m.record_id AND sr.state='live'
    WHERE m.account_id=?${outlookHeld(ref.source)} AND ${ref.identity.kind === 'native' ? `m.${native}=?` : `nullif(m.${native},'') IS NULL AND m.record_id=?`}
    LIMIT 1`,
  ).get(ref.accountId, ref.identity.id);
  requireSource(catalogExists || heldExists, 'attention-conversation-missing');
  let complete = false;
  let query: string | null = null;
  const args: Array<string | number> = [ref.accountId, ref.identity.id, limit + 1, offset];
  if (ref.source === 'slack' && catalog) {
    const state = stmt(
      db,
      `SELECT members_acquired_at FROM slack_conversations
      WHERE account_id=? AND conversation_id=?`,
    ).get(ref.accountId, ref.identity.id) as { members_acquired_at: number | null } | undefined;
    if (state?.members_acquired_at != null) {
      complete = true;
      query = `SELECT j.value id,coalesce(nullif(sp.display_name,''),nullif(sp.real_name,''),sp.handle,j.value) label,
        'native' origin FROM slack_conversations sc,json_each(sc.member_ids_json) j
        LEFT JOIN slack_profiles sp ON sp.account_id=sc.account_id AND sp.user_id=j.value
        WHERE sc.account_id=? AND sc.conversation_id=? ORDER BY j.key LIMIT ? OFFSET ?`;
    }
  } else if (ref.source === 'imessage' && catalog) {
    query = `SELECT handle id,value label,'native' origin FROM imessage_chat_members
      WHERE account_id=? AND chat_guid=? ORDER BY ordinal LIMIT ? OFFSET ?`;
  } else if (ref.source === 'whatsapp' && catalog) {
    query = `SELECT jid id,coalesce(nullif(name,''),value,jid) label,'native' origin FROM whatsapp_chat_members
      WHERE account_id=? AND chat_jid=? ORDER BY ordinal LIMIT ? OFFSET ?`;
  }
  if (!query) {
    query = `SELECT DISTINCT p.identity_value id,p.identity_value label,'held' origin
      FROM ${INBOX_TABLE[ref.source]} m JOIN source_records sr ON sr.id=m.record_id AND sr.state='live'
      JOIN source_participant_identifiers p ON p.record_id=m.record_id AND p.source_revision=sr.revision
      WHERE m.account_id=?${outlookHeld(ref.source)} AND ${ref.identity.kind === 'native' ? `m.${native}=?` : `nullif(m.${native},'') IS NULL AND m.record_id=?`}
        AND p.self=0 AND p.resource=0 ORDER BY p.identity_value LIMIT ? OFFSET ?`;
  }
  const rows = stmt(db, query).all(...args) as Array<{ id: string; label: string; origin: 'native' | 'held' }>;
  return {
    rows: rows.slice(0, limit),
    nextCursor: rows.length > limit ? encodeChatCursor(scope, String(offset + limit), 'offset') : null,
    generation,
    complete,
  };
}
