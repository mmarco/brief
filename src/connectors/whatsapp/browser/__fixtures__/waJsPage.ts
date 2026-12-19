/** Synthetic WhatsApp page. It executes the real in-page functions in an isolated JS context. */
import { runInNewContext } from 'node:vm';
import type { Page } from '../../../../shared/node/browser-session/attach';
import { defaultWhatsappChats, type WaFixtureChat, type WaFixtureMessage } from './whatsappWeb';

const OWN = '15550001234';
const LID = '100000000000001@lid';
const ORIGIN = 'https://web.whatsapp.com';
const DIGEST = '7083613c1b5da452b13952ab9a3ca2479a737e447f3348d5e801326f890c42db';
const VERSION = '4.8.6';
type WaKey = { remote: string; fromMe: boolean; id: string; participant?: string };
type WaMessage = {
  id: WaKey;
  type: string;
  t: number;
  body?: string;
  caption?: string;
  ack?: number;
  star?: boolean;
  senderObj?: { name: string };
  quotedStanzaID?: string;
  isForwarded?: boolean;
  hasReaction?: boolean;
  latestEditSenderTimestampMs?: number;
  mimetype?: string;
  filename?: string;
  size?: number;
  associationType?: string;
  parentMsgKey?: WaKey;
};
const keyOf = (chat: WaFixtureChat, message: WaFixtureMessage): WaKey => {
  const key: WaKey = {
    remote: chat.jid,
    fromMe: message.fromMe === true,
    id: message.id,
    ...(message.sender ? { participant: `${message.sender}@c.us` } : {}),
  };
  return Object.assign(key, { toString: () => dataId(key) });
};
const dataId = (key: WaKey): string =>
  [key.fromMe, key.remote, key.id, ...(key.participant ? [key.participant] : [])].join('_');

export interface WaJsFixture {
  page: Page;
  chats: WaFixtureChat[];
  reads: Array<{ mode: string; jid?: string; anchor?: string }>;
  setOwn(value: string): void;
  setPaired(value: boolean): void;
  setReady(value: boolean): void;
  setOrigin(value: string): void;
  setHistoryFailure(jid: string, value: boolean): void;
  add(chatJid: string, message: WaFixtureMessage): void;
}

export function createWaJsFixture(options: { chats?: WaFixtureChat[]; now?: number } = {}): WaJsFixture {
  const chats = options.chats ?? defaultWhatsappChats(options.now ?? Date.now());
  const reads: WaJsFixture['reads'] = [];
  const historyFailures = new Set<string>();
  let own = OWN;
  let paired = true;
  let ready = true;
  let origin = ORIGIN;
  const model = (chat: WaFixtureChat, message: WaFixtureMessage): WaMessage => {
    const type = message.deleted ? 'revoked' : message.kind === 'text' || !message.kind ? 'chat' : message.kind;
    const media = message.media;
    return {
      id: keyOf(chat, message),
      type,
      t: Math.floor(message.at / 1000),
      ...(message.omitField ? {} : type === 'chat' ? { body: message.text ?? '' } : { caption: message.text ?? '' }),
      ack: message.pending ? 0 : 1,
      ...(message.starred === undefined ? {} : { star: message.starred }),
      ...(message.senderName ? { senderObj: { name: message.senderName } } : {}),
      ...(message.quoted ? { quotedStanzaID: message.quoted } : {}),
      ...(message.forwarded ? { isForwarded: true } : {}),
      ...(message.edited ? { latestEditSenderTimestampMs: message.at } : {}),
      ...(message.reactions?.length ? { hasReaction: true } : {}),
      ...(media ? { mimetype: media.mime, filename: media.filename, size: media.bytes.length } : {}),
      ...(message.album || message.hdOf
        ? {
            associationType: message.album ? 'MEDIA_ALBUM' : 'HD_IMAGE_DUAL_UPLOAD',
            parentMsgKey: {
              remote: chat.jid,
              fromMe: message.fromMe === true,
              id: (message.album ?? message.hdOf)!,
              ...(message.sender ? { participant: `${message.sender}@c.us` } : {}),
            },
          }
        : {}),
    };
  };
  const findMessage = (key: string) => {
    for (const chat of chats)
      for (const message of chat.messages) if (dataId(keyOf(chat, message)) === key) return { chat, message };
    return undefined;
  };
  const chatModel = (chat: WaFixtureChat) => ({
    id: chat.jid,
    name: chat.name,
    unreadCount: chat.unread ?? 0,
    t: Math.max(0, ...chat.messages.map((m) => Math.floor(m.at / 1000))),
    lastReceivedKey: chat.messages.length ? keyOf(chat, chat.messages.at(-1)!) : undefined,
    mute: { expiration: chat.muteExpiration ?? 0 },
    msgs: { getModelsArray: () => chat.messages.slice(-5).map((m) => model(chat, m)) },
  });
  const wpp = {
    leases: new Map(),
    get briefDigest() {
      return DIGEST;
    },
    get version() {
      return VERSION;
    },
    config: { disableGoogleAnalytics: true },
    loader: {
      get isFullReady() {
        return ready;
      },
    },
    conn: { getMyUserWid: () => ({ user: own }), getMyUserLid: () => LID },
    whatsapp: {
      ChatStore: { getModelsArray: () => chats.map(chatModel) },
      ContactStore: { getModelsArray: () => [] },
      MsgStore: { on: () => undefined, off: () => undefined },
    },
    chat: {
      get: (jid: string) => {
        const chat = chats.find((c) => c.jid === jid);
        return chat && chatModel(chat);
      },
      getMessages: async (jid: string, args: { count: number; id?: string }) => {
        if (historyFailures.has(jid)) throw Error('history unavailable');
        const chat = chats.find((c) => c.jid === jid);
        if (!chat) return [];
        const messages = chat.messages.map((m) => model(chat, m));
        if (!args.id) return messages.slice(-args.count);
        const index = messages.findIndex((m) => dataId(m.id) === args.id);
        return index < 0 ? [] : messages.slice(Math.max(0, index - args.count), index);
      },
      getReactions: async (key: string) => {
        const found = findMessage(key);
        return {
          reactions: [
            {
              senders: (found?.message.reactions ?? [])
                .filter((r) => r.from !== 'me')
                .map((r) => ({ reactionText: r.emoji, sender: /^\d+$/.test(r.from) ? `${r.from}@c.us` : r.from })),
            },
          ],
          ...(found?.message.reactions?.find((r) => r.from === 'me')
            ? { reactionByMe: { reactionText: found.message.reactions.find((r) => r.from === 'me')!.emoji } }
            : {}),
        };
      },
      getMessageById: async (key: string) => {
        const found = findMessage(key);
        if (!found) throw Error('message');
        return model(found.chat, found.message);
      },
      downloadMedia: async (key: string, recover: boolean) => {
        const media = findMessage(key)?.message.media;
        if (media?.expired && !recover) return null;
        const bytes = media?.bytes;
        if (!bytes) return null;
        return {
          size: bytes.length,
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        };
      },
    },
  };
  const page = {
    url: () => `${origin}/`,
    evaluate: async (fn: unknown, arg?: unknown) => {
      if (typeof fn !== 'function') throw Error('Unexpected script injection in synthetic fixture');
      const query = arg as { mode?: string; jid?: string; anchor?: string } | undefined;
      if (query?.mode)
        reads.push({
          mode: query.mode,
          ...(query.jid ? { jid: query.jid } : {}),
          ...(query.anchor ? { anchor: query.anchor } : {}),
        });
      const context = {
        arg,
        setTimeout,
        clearTimeout,
        WPP: wpp,
        location: { origin },
        localStorage: { getItem: () => JSON.stringify(`${own}@c.us`) },
        document: {
          querySelector: (selector: string) => {
            if (selector.includes('canvas')) return paired ? null : {};
            return paired ? {} : null;
          },
        },
        btoa: (value: string) => Buffer.from(value, 'binary').toString('base64'),
      };
      return runInNewContext(`(${fn.toString()})(arg)`, context, { timeout: 1000 });
    },
  } as unknown as Page;
  return {
    page,
    chats,
    reads,
    setOwn: (value) => {
      own = value;
    },
    setPaired: (value) => {
      paired = value;
    },
    setReady: (value) => {
      ready = value;
    },
    setOrigin: (value) => {
      origin = value;
    },
    setHistoryFailure: (jid, value) => {
      if (value) historyFailures.add(jid);
      else historyFailures.delete(jid);
    },
    add: (jid, message) => {
      const chat = chats.find((c) => c.jid === jid);
      if (!chat) throw Error('chat');
      chat.messages.push(message);
    },
  };
}
