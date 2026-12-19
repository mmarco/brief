import type { ChatMessage } from '../../../../shared/web/chat';
export type MessageRunPosition = 'single' | 'first' | 'middle' | 'last';
function sender(message: ChatMessage): string | null {
  if (message.deleted || !message.detail || (message.detail.source === 'slack' && message.detail.system)) return null;
  const senders = message.detail.participants.filter((p) => p.role === 'sender');
  if (senders.length !== 1) return null;
  return senders[0]?.address.trim() || null;
}
function adjacent(a: ChatMessage | undefined, b: ChatMessage | undefined): boolean {
  if (!a || !b) return false;
  const identity = sender(a),
    delta = b.timestamp - a.timestamp;
  return (
    identity !== null &&
    identity === sender(b) &&
    a.conversation.source === b.conversation.source &&
    a.conversation.accountId === b.conversation.accountId &&
    a.conversation.nativeConversationId === b.conversation.nativeConversationId &&
    a.parentId === b.parentId &&
    a.direction === b.direction &&
    Number.isFinite(a.timestamp) &&
    Number.isFinite(b.timestamp) &&
    delta >= 0 &&
    delta <= 300000 &&
    new Date(a.timestamp).toDateString() === new Date(b.timestamp).toDateString()
  );
}
/** Loaded chronological neighbors only; never infer sender identity from a display name. */
export function messageRunPosition(
  messages: readonly ChatMessage[],
  index: number,
  boundaryId?: string,
): MessageRunPosition {
  const current = messages[index];
  if (!current || current.id === boundaryId) return 'single';
  const before = messages[index - 1]?.id !== boundaryId && adjacent(messages[index - 1], current),
    after = messages[index + 1]?.id !== boundaryId && adjacent(current, messages[index + 1]);
  return before ? (after ? 'middle' : 'last') : after ? 'first' : 'single';
}
/**
 * The run position of one row that draws the loaded messages from `first` to `last` (an album grid): it joins the
 * message before `first` and the message after `last` by the same rule as one message.
 */
export function spanRunPosition(
  messages: readonly ChatMessage[],
  first: number,
  last: number,
  boundaryId?: string,
): MessageRunPosition {
  const start = messageRunPosition(messages, first, boundaryId),
    end = messageRunPosition(messages, last, boundaryId);
  const before = start === 'middle' || start === 'last',
    after = end === 'first' || end === 'middle';
  return before ? (after ? 'middle' : 'last') : after ? 'first' : 'single';
}

/** One row of a history: an album of 2 or more loaded members, or one message. */
export type AlbumRun = { albumKey: string; memberIds: string[] } | { messageId: string };

const conversationKey = (m: ChatMessage): string =>
  `${m.conversation.source}\u0000${m.conversation.accountId}\u0000${m.conversation.nativeConversationId}`;
/** WhatsApp's stored album link (messaging-polish D2); a deleted message keeps none for display. */
function albumKeyOf(m: ChatMessage): string | null {
  return !m.deleted && m.detail?.source === 'whatsapp' ? m.detail.albumKey : null;
}
/** WhatsApp's stored HD link: the bare id of the photo or video that this message is the HD copy of. */
function hdOfKeyOf(m: ChatMessage): string | null {
  return !m.deleted && m.detail?.source === 'whatsapp' ? m.detail.hdOfKey : null;
}
function sameAlbum(a: ChatMessage, b: ChatMessage, albumKey: string): boolean {
  const identity = sender(a);
  return (
    albumKeyOf(b) === albumKey &&
    identity !== null &&
    identity === sender(b) &&
    a.direction === b.direction &&
    conversationKey(a) === conversationKey(b)
  );
}

/**
 * The rows of loaded messages (messaging-polish D3). Adjacent messages with the same stored album link, sender and
 * conversation are one album; only the loaded members join, and nothing is fetched to complete one. A run of 1 loaded
 * member stays a plain message. Brief never infers an album from time, sender or media type. The HD copy of a member of
 * a drawn album is no row of its own (`albumHdCopies` gives it to its member); it does not break the album either. Any
 * other HD copy stays a plain message.
 */
export function albumRuns(messages: readonly ChatMessage[]): AlbumRun[] {
  const linked = new Set(
    messages.flatMap((m) => (albumKeyOf(m) === null ? [] : [`${conversationKey(m)}\u0000${m.nativeId}`])),
  );
  const original = (m: ChatMessage): string | null => {
    const key = hdOfKeyOf(m);
    return key !== null && albumKeyOf(m) === null && linked.has(`${conversationKey(m)}\u0000${key}`)
      ? `${conversationKey(m)}\u0000${key}`
      : null;
  };
  type Draft =
    | { kind: 'album'; albumKey: string; members: ChatMessage[] }
    | { kind: 'message'; message: ChatMessage; hdOf: string | null };
  const drafts: Draft[] = [];
  let open: Extract<Draft, { kind: 'album' }> | null = null;
  for (const message of messages) {
    const hdOf = original(message);
    if (hdOf !== null) {
      // The HD copy of an album member: it stays in place until the albums are known, and keeps the album open.
      drafts.push({ kind: 'message', message, hdOf });
      continue;
    }
    const albumKey = albumKeyOf(message);
    const last = open?.members.at(-1);
    if (open && albumKey !== null && last && sameAlbum(last, message, open.albumKey)) {
      open.members.push(message);
      continue;
    }
    open = albumKey === null ? null : { kind: 'album', albumKey, members: [message] };
    drafts.push(open ?? { kind: 'message', message, hdOf: null });
  }
  const drawn = new Set(
    drafts.flatMap((d) =>
      d.kind === 'album' && d.members.length > 1
        ? d.members.map((m) => `${conversationKey(m)}\u0000${m.nativeId}`)
        : [],
    ),
  );
  return drafts.flatMap((d): AlbumRun[] => {
    if (d.kind === 'album')
      return d.members.length > 1
        ? [{ albumKey: d.albumKey, memberIds: d.members.map((m) => m.id) }]
        : d.members.map((m) => ({ messageId: m.id }));
    return d.hdOf !== null && drawn.has(d.hdOf) ? [] : [{ messageId: d.message.id }];
  });
}

/**
 * The loaded HD copy of each member of a drawn album, by the member's record id. The member's tile and viewer show the
 * HD copy's media when it has a thumbnail grant; the member keeps its actions.
 */
export function albumHdCopies(
  messages: readonly ChatMessage[],
  runs: readonly AlbumRun[] = albumRuns(messages),
): Map<string, ChatMessage> {
  const members = new Map<string, string>();
  const byId = new Map(messages.map((m) => [m.id, m]));
  for (const run of runs) {
    if (!('albumKey' in run)) continue;
    for (const id of run.memberIds) {
      const m = byId.get(id);
      if (m) members.set(`${conversationKey(m)}\u0000${m.nativeId}`, id);
    }
  }
  const copies = new Map<string, ChatMessage>();
  for (const m of messages) {
    const key = hdOfKeyOf(m);
    const member =
      key === null || albumKeyOf(m) !== null ? undefined : members.get(`${conversationKey(m)}\u0000${key}`);
    if (member) copies.set(member, m);
  }
  return copies;
}

/** The loaded members of 1 WhatsApp album that its first loaded member's row draws (messaging-polish D3). */
export interface AlbumRow {
  albumKey: string;
  members: ChatMessage[];
  hdCopies: Map<string, ChatMessage>;
  /** The index of the last member in the loaded messages. */
  last: number;
}
/** The album rows of a history, by the record id of each album's first loaded member. */
export interface AlbumLayout {
  rows: Map<string, AlbumRow>;
  /** The drawing row of each album member and of each member's HD copy. */
  leadOf: Map<string, string>;
  /** The messages that draw no row of their own. */
  hidden: Set<string>;
}
/**
 * The album rows of the loaded messages, for every history host (Chat, the Inbox reader). Each album's first loaded
 * member draws the album; its other members and their HD copies draw no row of their own (`hidden`).
 */
export function albumLayout(messages: readonly ChatMessage[]): AlbumLayout {
  const rows = new Map<string, AlbumRow>(),
    leadOf = new Map<string, string>(),
    hidden = new Set<string>();
  const runs = albumRuns(messages);
  if (runs.length === messages.length) return { rows, leadOf, hidden };
  const copies = albumHdCopies(messages, runs);
  const at = new Map(messages.map((m, i) => [m.id, i]));
  const leads = new Set(runs.map((run) => ('messageId' in run ? run.messageId : run.memberIds[0])));
  for (const m of messages) if (!leads.has(m.id)) hidden.add(m.id);
  for (const run of runs) {
    if (!('albumKey' in run)) continue;
    const members = run.memberIds.flatMap((id) => {
      const index = at.get(id);
      return index === undefined ? [] : [messages[index]!];
    });
    const lead = members[0];
    if (!lead) continue;
    const hdCopies = new Map(members.flatMap((m) => (copies.has(m.id) ? [[m.id, copies.get(m.id)!] as const] : [])));
    rows.set(lead.id, {
      albumKey: run.albumKey,
      members,
      hdCopies,
      last: Math.max(...members.map((m) => at.get(m.id) ?? 0)),
    });
    for (const m of members) leadOf.set(m.id, lead.id);
    for (const copy of hdCopies.values()) leadOf.set(copy.id, lead.id);
  }
  return { rows, leadOf, hidden };
}
/** A stable row key: an album keeps it while older members join above its first loaded member. */
export function albumRowKey(row: AlbumRow): string {
  return `album:${row.albumKey}:${row.members.at(-1)?.id ?? ''}`;
}
/** The records an album row shows: each member and each member's HD copy. */
export function albumRecordIds(row: AlbumRow): string[] {
  return [...row.members.map((m) => m.id), ...[...row.hdCopies.values()].map((m) => m.id)];
}
