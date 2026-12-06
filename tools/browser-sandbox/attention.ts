import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import {
  attentionSection,
  MESSAGE_ATTENTION_DEFAULTS,
  type AttentionLevel,
  type AttentionPolicy,
  type AttentionBucket,
  type AttentionPreviewItem,
} from '../../src/shared/web/attention';
import type { InboxConversationRow } from '../../src/shared/web/inboxConversations';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';
import { contactPolicy } from './contactPolicy';
import { visibleRecords } from './records';

export function effectiveBucket(
  ws: SandboxWorkspace,
  rt: SandboxRuntime,
  row: InboxConversationRow,
  priorityMatch: boolean,
  done: boolean,
) {
  const contact = row.representative.who?.contact?.id;
  const conversation = rt.read<Record<string, AttentionLevel>>('conversationAttention', {})[row.key];
  const personal = contact ? contactPolicy(ws, rt, contact).level : undefined;
  const type = row.representative.label?.startsWith('#') ? 'group' : 'direct';
  const rule = rt
    .read<AttentionPolicy>('attentionPolicy', { revision: 1, messages: [] })
    .messages.find((m) => m.type === type);
  const messageLevel = rule?.overrides[row.conversation.source] ?? rule?.level ?? MESSAGE_ATTENTION_DEFAULTS[type];
  return attentionSection({
    levels: [conversation, personal, messageLevel].filter((level): level is AttentionLevel => level !== undefined),
    incoming: row.representative.direction !== 'outgoing',
    answered: false,
    done,
    priorityMatch,
  });
}
export function attentionHandlers(ws: SandboxWorkspace, rt: SandboxRuntime, api: PreviewHandlers): PreviewHandlers {
  const levels = () => rt.read<Record<string, AttentionLevel>>('conversationAttention', {});
  const key = (v: InboxConversationRow['conversation']) =>
    ws.conversations.find(
      (r) =>
        r.conversation.source === v.source &&
        r.conversation.accountId === v.accountId &&
        r.conversation.identity.id === v.identity.id,
    )?.key;
  function members(k: string) {
    const ids = new Set((ws.conversationMessages[k] ?? []).flatMap((id) => ws.recordContacts[id] ?? []));
    return ws.contacts
      .filter((c) => ids.has(c.id))
      .map((c) => ({ id: c.id, label: c.displayName, origin: 'held' as const }));
  }
  async function sections() {
    return Promise.all(
      (['attention', 'caught-up', 'muted'] as const).map(async (bucket) => ({
        bucket,
        page: await api.listInboxConversations!({ mode: 'prioritized', bucket, limit: 50 }),
      })),
    );
  }
  return {
    listAttentionConversations: (req) => {
      const all = ws.conversations.filter(
        (r) =>
          r.conversation.source === req.source &&
          r.conversation.accountId === req.accountId &&
          visibleRecords(ws, rt).some((i) => i.id === r.targetId),
      );
      const start = Number(req.cursor) || 0,
        end = start + (req.limit ?? 50);
      return {
        rows: all.slice(start, end).map((r) => ({
          conversation: r.conversation,
          label: r.representative.label ?? r.representative.title ?? r.representative.from ?? 'Conversation',
          origin: 'held',
          attention: {
            level: levels()[r.key] ?? null,
            origin: levels()[r.key] ? 'explicit' : 'none',
            capability: 'known',
            nextChangeAt: null,
          },
          capabilities: { messageStar: 'known', conversationStar: 'known', mute: 'known' },
          messageCount: r.messageCount,
          incomplete: false,
          membersOrigin: 'held',
          membersComplete: false,
          memberCount: members(r.key).length,
        })),
        nextCursor: end < all.length ? String(end) : null,
        generation: '1',
        incomplete: false,
      };
    },
    listAttentionConversationMembers: (req) => {
      const all = members(key(req.conversation) ?? ''),
        start = Number(req.cursor) || 0,
        end = start + (req.limit ?? 50);
      return {
        rows: all.slice(start, end),
        nextCursor: end < all.length ? String(end) : null,
        generation: '1',
        complete: false,
      };
    },
    setConversationAttention: ({ conversation, level }) => {
      const k = key(conversation);
      if (!k) throw Error('Missing conversation');
      const v = levels();
      if (level) v[k] = level;
      else delete v[k];
      rt.write('conversationAttention', v);
      rt.emit('onInboxLocalChanged', {
        kind: 'attention-conversation',
        sequence: Date.now(),
        accountIds: [conversation.accountId],
      });
      rt.emit('onSourceDataChanged', { accountId: conversation.accountId, sequence: Date.now() });
    },
    attentionPreview: async (req) => {
      const groups = await sections(),
        counts = { 'caught-up': 0, attention: 0, muted: 0 },
        items: AttentionPreviewItem[] = [];
      for (const { bucket, page } of groups) {
        counts[bucket] = page.messageCount;
        for (const row of page.rows)
          items.push({
            id: row.targetId,
            source: row.conversation.source,
            accountId: row.conversation.accountId,
            senderName: row.representative.from ?? 'Contact',
            snippet: row.representative.preview,
            at: row.representative.timestamp ?? ws.now,
            bucket,
          });
      }
      const start = Number(req.cursor) || 0,
        shown = req.ids ? items.filter((i) => req.ids!.includes(i.id)) : items;
      return {
        windowStart: ws.now - 7 * 86400000,
        counts,
        buckets: items.map((i) => [i.id, i.bucket] as [string, AttentionBucket]),
        capped: false,
        items: shown.slice(start, start + req.limit),
        nextCursor: start + req.limit < shown.length ? String(start + req.limit) : null,
      };
    },
    inboxAttentionCounts: async (req) => {
      const groups = await sections();
      return (await api.inboxAccountCounts!(req?.unread ? { unread: true } : {}))
        .filter((a) => (!req?.source || a.source === req.source) && (!req?.accountId || a.accountId === req.accountId))
        .map((a) => {
          const count = (bucket: AttentionBucket) =>
            groups
              .find((g) => g.bucket === bucket)!
              .page.rows.filter((r) => r.conversation.accountId === a.accountId)
              .reduce((n, r) => n + (req?.unread ? r.unreadCount : r.messageCount), 0);
          return {
            ...a,
            count: count('attention'),
            caughtUp: count('caught-up'),
            muted: count('muted'),
            generation: '1',
          };
        });
    },
  };
}
