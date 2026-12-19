// All provider objects stay inside this function. Playwright serializes it without imports.
interface Key {
  _serialized?: string;
  remote: string;
  fromMe: boolean;
  participant?: string;
  id: string;
}
interface Message {
  id: Key;
  type: string;
  t: number;
  body?: string;
  caption?: string;
  ack?: number;
  star?: boolean;
  senderObj?: { name?: string };
  notifyName?: string;
  latestEditMsgKey?: unknown;
  latestEditSenderTimestampMs?: number;
  isForwarded?: boolean;
  quotedStanzaID?: string;
  hasReaction?: boolean;
  isViewOnce?: boolean;
  isEphemeral?: boolean;
  mimetype?: string;
  filename?: string;
  size?: number;
  /** What `parentMsgKey` links to: an album (`MEDIA_ALBUM`), an HD copy's first copy, or another link. */
  associationType?: string;
  parentMsgKey?: Partial<Key>;
}
interface Chat {
  id: string;
  name?: string;
  formattedTitle?: string;
  contact?: { name?: string };
  unreadCount: number;
  lastReceivedKey?: Key;
  t?: number;
  mute?: { expiration?: number };
  msgs: { getModelsArray(): Message[]; msgLoadState?: { noEarlierMsgs?: boolean } };
}
interface Runtime {
  leases: Map<string, () => { changes: string[]; unread: number[] | null }>;
  conn: { getMyUserWid(): { user: string }; getMyUserLid(): string };
  whatsapp: {
    ChatStore: { getModelsArray(): Chat[] };
    ContactStore: { getModelsArray(): { id: string; phoneNumber?: string }[] };
    MsgStore?: {
      on(events: string, f: (m: Message) => void): void;
      off(events: string, f: (m: Message) => void): void;
    };
  };
  chat: {
    get(id: string): Chat | undefined;
    getMessages(id: string, options: { count: number; id?: string }): Promise<Message[]>;
    getReactions(key: string): Promise<{
      reactionByMe?: { reactionText: string };
      reactions: { senders: { reactionText: string; sender: string }[] }[];
    }>;
    getMessageById(id: string): Promise<Message>;
    downloadMedia(id: string, recover: boolean): Promise<{ size: number; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  };
}
type Query = { own: string } & (
  | { mode: 'begin' | 'end'; lease: string }
  | { mode: 'list' | 'phones'; limit: number }
  | { mode: 'messages'; jid: string; anchor?: string; composer?: boolean }
  | { mode: 'media'; key: string; limit: number; recover: boolean }
);

export async function readWaJs(q: Query): Promise<unknown> {
  const w = (globalThis as unknown as { WPP: Runtime }).WPP;
  const check = () => {
    if (w.conn.getMyUserWid()?.user !== q.own) throw Error('account');
  };
  if (q.mode === 'end') {
    const close = w.leases.get(q.lease);
    if (!close) throw Error('expired');
    return close();
  }
  check();
  if (q.mode === 'begin') {
    const store = w.whatsapp.MsgStore;
    if (!store || w.leases.size) throw Error('unavailable');
    // Keep the per-chat comparison inside this page. Missing chats are not zero counts.
    const snapshot = () => {
      try {
        check();
        const counts = new Map<string, number>();
        for (const c of w.whatsapp.ChatStore.getModelsArray()) {
          const id = String(c.id);
          if (!/@(lid|c\.us|g\.us|s\.whatsapp\.net)$/.test(id)) continue;
          if (!Number.isSafeInteger(c.unreadCount)) return null;
          counts.set(id, Math.max(0, c.unreadCount));
        }
        return counts;
      } catch {
        return null;
      }
    };
    const before = snapshot();
    const ids = new Set<string>();
    const events = 'add remove change:body change:type change:latestEditMsgKey change:hasReaction change:reactions';
    const changed = (m: Message) => {
      if (m?.id?.remote && ids.size < 5000) ids.add(String(m.id.remote));
    };
    const close = () => {
      clearTimeout(timer);
      store.off(events, changed);
      w.leases.delete(q.lease);
      const after = snapshot();
      const totals = (counts: Map<string, number>) => {
        const positive = [...counts.values()].filter((n) => n > 0);
        return [positive.length, positive.reduce((a, b) => a + b, 0)];
      };
      const unread =
        before && after
          ? [
              ...totals(before),
              ...totals(after),
              [...before].filter(([id, n]) => (after.get(id) ?? n) < n).length,
              [...before.keys()].filter((id) => !after.has(id)).length,
            ]
          : null;
      return { changes: [...ids], unread };
    };
    // If the worker exits before finally runs, the page releases the listener itself.
    const timer = setTimeout(close, 120000);
    w.leases.set(q.lease, close);
    store.on(events, changed);
    return true;
  }
  const lid = String(w.conn.getMyUserLid());
  const mine = (id: string) => [lid, q.own + '@c.us', q.own + '@s.whatsapp.net'].includes(String(id));
  if (q.mode === 'phones') {
    const pairs = new Map<string, string>();
    for (const c of w.whatsapp.ContactStore.getModelsArray()) {
      const id = String(c.id),
        phone = /^(\d{6,16})@c\.us$/.exec(String(c.phoneNumber))?.[1];
      if (!/^\d{1,24}@lid$/.test(id) || !phone) continue;
      pairs.set(id, pairs.has(id) && pairs.get(id) !== phone ? '' : phone);
    }
    return [...pairs].filter(([, p]) => p).slice(0, q.limit);
  }
  if (q.mode === 'list') {
    const chats = w.whatsapp.ChatStore.getModelsArray()
      .filter((c) => /@(lid|c\.us|g\.us|s\.whatsapp\.net)$/.test(String(c.id)))
      .sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
    if (chats.length > q.limit) throw Error('incomplete-list');
    return chats.map((c) => {
      const id = String(c.id),
        recent = c.msgs.getModelsArray().slice(-200);
      const last = recent.at(-1);
      const count = Number.isSafeInteger(c.unreadCount) ? c.unreadCount : null;
      const boundary = recent.find(
        (m) =>
          String(m.id?.id) === String(c.lastReceivedKey?.id) &&
          String(m.id?.remote) === id &&
          m.id?.fromMe === false &&
          Number.isSafeInteger(m.t),
      );
      const covered = count === 0 && boundary;
      const through = covered ? recent.slice(0, recent.indexOf(boundary) + 1) : [];
      const incoming = through.filter((m) => m.id?.fromMe === false);
      const exact = incoming.every((m) => String(m.id?.remote) === id && /^[A-Za-z0-9]{4,128}$/.test(String(m.id?.id)));
      return {
        id,
        name: c.name || c.formattedTitle || c.contact?.name || '',
        mark: [
          'wa',
          c.t,
          c.lastReceivedKey?.id,
          last?.id.id,
          last?.latestEditSenderTimestampMs,
          last?.ack,
          ...recent
            .slice(-30)
            .map((m) => [m.id.id, m.type, m.latestEditSenderTimestampMs, Number(!!m.hasReaction)].join('/')),
          c.unreadCount,
        ]
          .join(':')
          .slice(0, 2000),
        unread: count !== null && count > 0,
        unreadCount: count,
        readBoundary: covered && exact ? String(boundary.id.id) : null,
        readBoundaryAt: covered && exact ? boundary.t : null,
        coveredIncomingIds: covered && exact ? incoming.map((m) => String(m.id.id)) : [],
        self: mine(id),
        mute: c.mute?.expiration ?? null,
        stars: recent.flatMap((m) =>
          typeof m.star === 'boolean' && /^[a-zA-Z0-9]{4,128}$/.test(m.id.id) ? [{ id: m.id.id, star: m.star }] : [],
        ),
      };
    });
  }
  if (q.mode === 'media') {
    const m = await w.chat.getMessageById(q.key);
    check();
    if (String(m.id) !== q.key || m.isViewOnce || m.isEphemeral) return null;
    if ((m.size ?? 0) > q.limit) return 'over';
    const blob = await w.chat.downloadMedia(q.key, q.recover);
    if (!blob) return null;
    if (blob.size > q.limit) return 'over';
    const data = new Uint8Array(await blob.arrayBuffer());
    check();
    let binary = '';
    for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
    return btoa(binary);
  }
  if (q.mode !== 'messages') throw Error('query');
  const c = w.chat.get(q.jid);
  if (!c && q.composer && /^\d+@c\.us$/.test(q.jid)) return { rows: [], title: null, start: false, partial: true };
  if (!c || String(c.id) !== q.jid) throw Error('chat');
  const store = w.whatsapp.MsgStore;
  const events = 'add remove change:body change:type change:hasReaction change:reactions';
  let dirty = false;
  const changed = (m: Message) => {
    if (String(m?.id?.remote) === q.jid) dirty = true;
  };
  // messaging-polish D2: the bare id of `parentMsgKey`, read only for the given link types and this chat. Its
  // `_serialized` can name the participant in another form than the linked message's own key.
  const link = (m: Message, types: string[]): string | null => {
    const p = m.parentMsgKey;
    return !!m.associationType &&
      types.includes(m.associationType) &&
      p &&
      String(p.remote) === q.jid &&
      typeof p.id === 'string' &&
      /^[A-Za-z0-9]{4,128}$/.test(p.id)
      ? p.id
      : null;
  };
  store?.on(events, changed);
  try {
    for (let pass = 0; ; pass++) {
      dirty = false;
      const count = Math.min(200, Math.max(50, c.unreadCount + 1));
      const history =
        c.lastReceivedKey || q.anchor
          ? await w.chat.getMessages(q.jid, { count, ...(q.anchor ? { id: q.anchor } : {}) })
          : [];
      check();
      if (!Array.isArray(history)) throw Error('history');
      const byKey = new Map<string, Message>();
      let partial = false;
      for (const m of [...history, ...(q.anchor ? [] : c.msgs.getModelsArray().slice(-count))]) {
        const k = m?.id;
        if (!k || String(k.remote) !== q.jid || typeof k.fromMe !== 'boolean' || !k.id) {
          partial = true;
          continue;
        }
        const key = [k.fromMe, q.jid, k.id, ...(k.participant ? [k.participant] : [])].join('_');
        const suffix = k.fromMe ? '_out' : '_in';
        const serialized = k._serialized ?? key;
        if (serialized !== key && serialized !== key + suffix) {
          partial = true;
          continue;
        }
        byKey.set(serialized, m);
      }
      const rows = [];
      for (const [dataId, m] of byKey) {
        const type = m.type === 'ptt' ? 'audio' : m.type === 'sticker' ? 'image' : m.type;
        const media = ['audio', 'video', 'image', 'document'].includes(type);
        const deleted = type === 'revoked';
        const protectedMessage = !!(m.isViewOnce || m.isEphemeral);
        const historyNotice = type === 'message_history_notice' && !protectedMessage && !m.body && !m.caption;
        const interactive = type === 'interactive' && typeof m.caption === 'string' && !!m.caption.trim();
        const skipped = protectedMessage || (!media && !deleted && !interactive && type !== 'chat');
        const text = skipped || deleted ? null : ((media || interactive ? m.caption : m.body) ?? null);
        const name = m.senderObj?.name || m.notifyName;
        const reactions = [];
        if (!skipped && !deleted && m.hasReaction) {
          const folded = await w.chat.getReactions(dataId);
          check();
          for (const group of folded.reactions)
            for (const s of group.senders)
              if (!mine(s.sender)) reactions.push({ from: String(s.sender), emoji: s.reactionText });
          if (folded.reactionByMe?.reactionText)
            reactions.push({ from: 'me', emoji: folded.reactionByMe.reactionText });
        }
        rows.push({
          dataId,
          ts: m.t ?? null,
          pre: name ? '[WA] ' + name + ': ' : null,
          text,
          evidence:
            text || (!media && text === '')
              ? 'field'
              : media
                ? 'empty-caption'
                : deleted || skipped
                  ? 'absent'
                  : 'incomplete',
          historyNotice,
          skipped,
          deleted,
          edited: !!(m.latestEditMsgKey || m.latestEditSenderTimestampMs),
          editTime: m.latestEditSenderTimestampMs ?? null,
          forwarded: !!m.isForwarded,
          pending: m.id.fromMe && !((m.ack ?? 0) > 0),
          quoted: m.quotedStanzaID ?? null,
          star: m.star ?? null,
          reactions,
          media:
            media && !skipped
              ? { type, mime: m.mimetype ?? null, filename: m.filename ?? null, size: m.size ?? null }
              : null,
          album: media && !skipped ? link(m, ['MEDIA_ALBUM']) : null,
          hdOf:
            media && !skipped
              ? link(m, ['HD_IMAGE_DUAL_UPLOAD', 'HD_VIDEO_DUAL_UPLOAD', 'HEVC_VIDEO_DUAL_UPLOAD'])
              : null,
        });
      }
      if (dirty && !pass) continue;
      const incoming = rows.filter((r) => r.dataId.startsWith('false_') && !r.skipped).length;
      return {
        rows: rows.sort((a, b) => a.ts - b.ts),
        title: null,
        start:
          !partial &&
          !dirty &&
          c.msgs.msgLoadState?.noEarlierMsgs === true &&
          !!rows.length &&
          rows[0]?.dataId === String(c.msgs.getModelsArray()[0]?.id),
        partial: partial || dirty || !rows.length || (!q.anchor && incoming < c.unreadCount),
      };
    }
  } finally {
    store?.off(events, changed);
  }
}
