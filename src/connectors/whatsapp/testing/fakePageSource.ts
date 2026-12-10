/**
 * A fake WhatsApp page source for driver and module tests (add-browser-session-sources D14, task 17.8): one chat list,
 * the reads of each sync, older history and media on request. Nothing here opens a page.
 */
import { writeFileSync } from 'node:fs';
import { WhatsappError } from '../errors';
import type { WhatsappMessageRow } from '../rows';
import type { WhatsappPageChat, WhatsappSourceClient, WhatsappSourceView } from '../source-client';

export const FAKE_PAGE_NOW = Date.UTC(2026, 8, 20);
const NOW = FAKE_PAGE_NOW;
const sec = (ms: number): number => Math.floor(ms / 1000);

export function row(chat: string, id: string, over: Partial<WhatsappMessageRow> = {}): WhatsappMessageRow {
  const group = chat.endsWith('@g.us');
  return {
    rowid: 0,
    chat_jid: chat,
    chat_kind: group ? 'group' : 'dm',
    chat_name: group ? 'Family' : 'Ana',
    msg_id: id,
    sender_jid: group ? '14155551235@s.whatsapp.net' : chat,
    sender_name: group ? 'Ben' : 'Ana',
    ts: sec(NOW - 60_000),
    from_me: 0,
    text: `text of ${id}`,
    quoted_msg_id: null,
    is_forwarded: 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: null,
    media_caption: null,
    filename: null,
    mime_type: null,
    downloadable: 0,
    file_length: null,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: 0,
    edited_ts: 0,
    is_poll: 0,
    ...over,
  };
}
export const photo = (chat: string, id: string, ts: number, bytes = 9): WhatsappMessageRow =>
  row(chat, id, {
    ts: sec(ts),
    text: null,
    media_type: 'image',
    media_caption: 'a photo',
    mime_type: 'image/jpeg',
    downloadable: 1,
    file_length: bytes,
  });

/** A fake page source: one chat list, the reads of each sync, older history and media on request. */
export function fakePage() {
  const chats = new Map<string, { name: string; kind: 'dm' | 'group'; rows: WhatsappMessageRow[]; mark: string }>();
  const read = new Map<string, number>();
  let reads = 0;
  const page = {
    calls: [] as string[],
    groupNames: [] as Array<{ jid: string; name: string | null }>,
    preferences: [] as Array<{ jid: string; mutedUntil: number | null }>,
    stars: null as Array<{ chat_jid: string; msg_id: string; starred_at: number }> | null,
    older: new Map<string, WhatsappMessageRow[]>(),
    unanswered: new Set<string>(),
    media: new Map<string, string>(),
    expired: new Set<string>(),
    overLimit: new Set<string>(),
    rerequests: [] as string[],
    chat(jid: string, name: string, rows: WhatsappMessageRow[]) {
      chats.set(jid, { name, kind: jid.endsWith('@g.us') ? 'group' : 'dm', rows, mark: `m${rows.length}` });
    },
    add(jid: string, r: WhatsappMessageRow) {
      const c = chats.get(jid)!;
      c.rows = [...c.rows.filter((x) => x.msg_id !== r.msg_id), r];
      c.mark = `m${c.rows.length}:${r.msg_id}:${r.edited_ts}:${r.revoked}`;
    },
  };
  const all = (): WhatsappMessageRow[] => [...chats.values()].flatMap((c) => c.rows);
  const view = (): WhatsappSourceView => ({
    close: () => void page.calls.push('close'),
    ownLid: () => null,
    chatSpans: () =>
      [...chats.entries()].map(([jid, c]) => ({
        chat_jid: jid,
        oldest: Math.min(...c.rows.map((r) => r.ts)),
        newest: Math.max(...c.rows.map((r) => r.ts)),
      })),
    chatPreferences: (after) =>
      page.preferences.filter((p) => p.jid > after).map((p) => ({ jid: p.jid, muteUntil: p.mutedUntil }) as never),
    groupNames: (after) => page.groupNames.filter((g) => g.jid > after),
    get starsAvailable() {
      return page.stars !== null;
    },
    starredMessages: (after) =>
      page.stars === null
        ? null
        : page.stars.filter((s) => !after || `${s.chat_jid}\u0000${s.msg_id}` > `${after.chatJid}\u0000${after.msgId}`),
    message: (chat, id) => all().find((r) => r.chat_jid === chat && r.msg_id === id),
    tombstones: () =>
      all()
        .filter((r) => r.revoked)
        .map((r) => ({
          chat_jid: r.chat_jid,
          msg_id: r.msg_id,
          deleted_at: r.deleted_at ?? r.ts,
          deletion_reason: null,
        })),
    edited: () =>
      all()
        .filter((r) => r.edited)
        .map((r) => ({ chat_jid: r.chat_jid, msg_id: r.msg_id, edited_ts: r.edited_ts })),
    reactions: () => [],
    groupMembers: () => [],
    contactName: () => undefined,
    chatMessages: (jid) => (chats.get(jid)?.rows ?? []).filter((r) => !r.revoked),
    pageChats: (): WhatsappPageChat[] =>
      [...chats.entries()].map(([jid, c]) => ({
        jid,
        pageJid: jid.replace('@s.whatsapp.net', '@c.us'),
        name: c.name,
        mark: c.mark,
        kind: c.kind,
        ...(read.has(jid) ? { readAt: read.get(jid)! } : {}),
      })),
    dueLeft: () => 0,
  });
  const source: WhatsappSourceClient = {
    view: () => {
      page.calls.push('view');
      return view();
    },
    sync: async (o = {}) => {
      page.calls.push('sync');
      let opened = 0;
      for (const [jid, c] of chats) {
        if (o.marks?.get(jid) === c.mark && !o.revisit?.includes(jid)) continue;
        read.set(jid, ++reads);
        opened++;
      }
      return { opened, more: 0 };
    },
    olderHistory: async (jid) => {
      page.calls.push(`older:${jid}`);
      if (page.unanswered.has(jid)) throw new WhatsappError('whatsapp-history-unavailable');
      const older = page.older.get(jid) ?? [];
      const c = chats.get(jid)!;
      c.rows = [...older, ...c.rows];
      read.set(jid, ++reads);
      return { requestsSent: 1, messagesAdded: older.length, stop: 'start-of-history' };
    },
    media: {
      mediaDownload: async (_chat, id, target) => {
        if (page.expired.has(id)) throw new WhatsappError('whatsapp-media-expired');
        if (page.overLimit.has(id)) throw new WhatsappError('whatsapp-media-over-limit');
        const bytes = page.media.get(id);
        if (bytes === undefined) throw new WhatsappError('whatsapp-media-unavailable');
        writeFileSync(target, bytes);
      },
      mediaRerequest: async (_chat, id, target) => {
        page.rerequests.push(id);
        writeFileSync(target, `reuploaded:${id}`);
      },
    },
  };
  return { page, source };
}
