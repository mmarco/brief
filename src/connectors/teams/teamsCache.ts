import { z } from 'zod';
import type { TeamsBatch } from '../../source/teamsBatch';
import type { Page } from '../../shared/node/browser-session/attach';
import type { OutlookPrincipal } from './identity';
import { teamsBody } from './pages';

type Conversation = TeamsBatch['conversations'][number];
type Message = TeamsBatch['messages'][number];
const id = z.string().min(1).max(2048);
const raw = z.object({
  id,
  creator: id,
  conversationId: id,
  parentMessageId: id,
  version: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().safe()),
  originalArrivalTime: z.number().int().nonnegative().safe(),
  messageType: z.enum(['Text', 'RichText/Html']),
  content: z.string().max(1000000).nullable(),
  deleted: z.boolean().optional(),
  state: z.literal(1),
  isSentByCurrentUser: z.boolean(),
  isRead: z.unknown().optional(),
  mentions: z.array(z.object({ id, name: z.string() })).optional(),
  files: z.array(z.object({ id, name: id })).optional(),
});
export function cacheMessages(c: Conversation, rows: unknown[], objectId: string, since: number): Message[] {
  const messages = new Map<string, Message>();
  for (const row of rows) {
    const parsed = raw.safeParse(row);
    if (!parsed.success) continue;
    const m = parsed.data;
    if (m.conversationId !== c.id || (!m.deleted && m.content === null)) continue;
    const previous = messages.get(m.id);
    if (previous && (previous.revision > m.version || (previous.revision === m.version && !m.deleted))) continue;
    const actor = '8:orgid:' + objectId;
    messages.set(m.id, {
      id: m.id,
      conversation: c.id,
      author: m.creator,
      own: m.isSentByCurrentUser && m.creator === actor,
      ...(!m.deleted && !m.isSentByCurrentUser && m.creator !== actor && typeof m.isRead === 'boolean'
        ? { read: m.isRead }
        : {}),
      parent: m.parentMessageId === m.id ? null : m.parentMessageId,
      sentAt: m.originalArrivalTime,
      revision: m.version,
      deleted: !!m.deleted,
      ...(m.deleted ? { body: '' } : teamsBody(m.messageType, m.content ?? '')),
      mentions: m.mentions ?? [],
      mentionsSelf: m.mentions?.some((x) => x.id === actor) ?? false,
      files: m.files ?? [],
      reactions: [],
    });
  }
  const roots = new Set([...messages.values()].filter((m) => m.sentAt >= since).map((m) => m.parent));
  return [...messages.values()].filter((m) => m.deleted || m.sentAt >= since || roots.has(m.id));
}

// Only these account-bound Teams stores are read. No raw database record crosses the page boundary.
interface Request<T> {
  result: T;
  onsuccess: () => void;
  onerror: () => void;
}
interface BrowserDb {
  close(): void;
  transaction(
    name: string,
    mode: 'readonly',
  ): {
    objectStore(name: string): {
      getAll(range: unknown, limit: number): Request<unknown[]>;
      getAllKeys(range: unknown, limit: number): Request<unknown[]>;
    };
  };
}
interface BrowserCache {
  location: { origin: string };
  IDBKeyRange: { lowerBound(key: unknown, open: boolean): unknown };
  indexedDB: {
    databases(): Promise<{ name?: string }[]>;
    open(name: string): Request<BrowserDb> & { onupgradeneeded: () => void; transaction: { abort(): void } };
  };
}
interface Chat {
  id: string;
  type: string;
  teamId?: string;
  threadProperties: {
    tenantid: string;
    topic?: string;
    isdeleted?: boolean | string;
    uniquerosterthread?: boolean;
    private?: boolean;
  };
  properties?: { isDeleted?: boolean };
  members?: { id: string }[];
  chatTitle?: { shortTitle?: string };
  lastMessage?: {
    id: string;
    version: string;
    from: string;
    conversationLink: string;
    content: string;
    messagetype: string;
    composetime: string;
    properties?: { deletetime?: string };
    imdisplayname?: string;
  };
}
interface CachedMessage {
  deleted?: boolean;
  mentions?: { id: string; name: string }[];
  files?: { id: string; name: string }[];
  id: string;
  creator: string;
  conversationId: string;
  parentMessageId: string;
  version: string;
  originalArrivalTime: number;
  messageType: string;
  content: string | null;
  state: number;
  isSentByCurrentUser: boolean;
  isRead?: boolean;
  imDisplayName?: string;
  properties?: { deletetime?: string; mentions?: unknown; files?: unknown };
  deletionInfo?: unknown;
}
interface Chain {
  conversationId: string;
  replyChainId: string;
  messageMap: Record<string, CachedMessage>;
}
/**
 * The Teams client store of the member does not exist (yet): for example after a cold clear, before the client made it
 * again. Playwright prefixes a page error with the call and the page's own error name, so the reader gives this 1
 * stable error and its callers compare the class, never the message text.
 */
export class TeamsCacheUnavailableError extends Error {
  constructor() {
    super('teams-cache-unavailable');
    this.name = 'TeamsCacheUnavailableError';
  }
}

/** `error` as `TeamsCacheUnavailableError` when the page reported a missing store; otherwise unchanged. */
function cacheError(error: unknown): unknown {
  return error instanceof Error && /\bteams-cache-unavailable\b/.test(error.message)
    ? new TeamsCacheUnavailableError()
    : error;
}

export async function readTeamsCache(
  page: Page,
  held: OutlookPrincipal,
  selected: string[],
  current: () => boolean,
  since: number,
) {
  const profiles = new Map<string, string>();
  const seen = new Map<string, { conversation: Conversation; messages: unknown[] }>();
  const wanted = new Set(selected);
  for (const manager of ['profiles', 'conversation-manager', 'replychain-manager'] as const) {
    let after: unknown = null;
    for (let index = 0; index < 1000; index++) {
      if (!current()) throw Error('teams-stale-account');
      const data: {
        after: unknown;
        more: boolean;
        conversations: Conversation[];
        messages: CachedMessage[];
        names: [string, string][];
      } = await page
        .evaluate(
          async ({ tenant, objectId, manager, after, selected }) => {
            const { indexedDB, IDBKeyRange, location } = globalThis as unknown as BrowserCache;
            if (location.origin !== 'https://teams.cloud.microsoft') throw Error('teams-origin');
            const prefix = 'Teams:' + manager + ':react-web-client:' + tenant + ':' + objectId + ':';
            const matches = (await indexedDB.databases()).filter(
              (d) => d.name?.startsWith(prefix) && /^[a-z-]+$/i.test(d.name.slice(prefix.length)),
            );
            const name = matches[0]?.name;
            if (matches.length !== 1 || !name) throw Error('teams-cache-unavailable');
            const request = indexedDB.open(name);
            request.onupgradeneeded = () => request.transaction.abort();
            const db = await new Promise<BrowserDb>((resolve, reject) => {
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(Error('teams-cache-read'));
            });
            try {
              const catalog = manager === 'conversation-manager';
              const storeName = manager === 'profiles' ? 'profiles' : catalog ? 'conversations' : 'replychains-2';
              const store = db.transaction(storeName, 'readonly').objectStore(storeName);
              const range = after === null ? null : IDBKeyRange.lowerBound(after, true);
              const values = store.getAll(range, 200),
                keys = store.getAllKeys(range, 200);
              const [rows, ids] = await Promise.all(
                [values, keys].map(
                  (req) =>
                    new Promise<unknown[]>((resolve, reject) => {
                      req.onsuccess = () => resolve(req.result);
                      req.onerror = () => reject(Error('teams-cache-read'));
                    }),
                ),
              );
              if (!rows || !ids || rows.length !== ids.length) throw Error('teams-cache-read');
              const names: [string, string][] = [];
              const conversations: Conversation[] = [],
                messages: CachedMessage[] = [];
              const actor = '8:orgid:' + objectId;
              const selection = new Set(selected);
              for (const value of rows) {
                if (manager === 'profiles') {
                  const p = value as { mri?: string; displayName?: string };
                  if (typeof p?.mri === 'string' && typeof p.displayName === 'string' && p.displayName.trim())
                    names.push([p.mri, p.displayName]);
                  continue;
                }
                if (catalog) {
                  const c = value as Chat;
                  if (
                    !c?.id ||
                    c.threadProperties?.tenantid !== tenant ||
                    c.properties?.isDeleted ||
                    String(c.threadProperties.isdeleted) === 'true'
                  )
                    continue;
                  const self = c.id === '48:notes';
                  const channel = c.type === 'Topic' || c.type === 'Space';
                  if (!self && !channel && c.type !== 'Chat' && c.type !== 'Meeting') continue;
                  if (!self && !c.id.startsWith('19:')) continue;
                  if (channel && !c.teamId) continue;
                  if (!channel && !self && !c.members?.some((m) => m.id === actor)) continue;
                  const members = (c.members ?? [])
                    .filter((m) => m.id?.startsWith('8:'))
                    .map((m) => ({ id: m.id, name: m.id === actor ? 'You' : '' }));
                  const last = c.lastMessage;
                  const title = c.threadProperties.topic || c.chatTitle?.shortTitle;
                  const kind = channel
                    ? 'channel'
                    : self
                      ? 'direct'
                      : c.type === 'Meeting'
                        ? 'meeting'
                        : c.threadProperties.uniquerosterthread || c.id.endsWith('@unq.gbl.spaces')
                          ? 'direct'
                          : 'group';
                  const name = self
                    ? 'Chat with yourself'
                    : typeof title === 'string' && title.trim()
                      ? title
                      : kind === 'direct' && last?.from?.endsWith(objectId) === false && last.imdisplayname
                        ? last.imdisplayname
                        : kind === 'meeting'
                          ? 'Meeting chat'
                          : kind === 'direct'
                            ? 'Direct chat'
                            : 'Group chat';
                  conversations.push({
                    id: c.id,
                    name,
                    kind,
                    members,
                    membersPartial: true,
                    ...(channel && c.teamId ? { teamId: c.teamId } : {}),
                  });
                  if (
                    !channel &&
                    last?.conversationLink?.includes('/' + c.id) &&
                    !/[a-z0-9@._-]/i.test(last.conversationLink.split(c.id).at(-1)?.charAt(0) ?? '') &&
                    (!selection.size || selection.has(c.id)) &&
                    last.from
                  ) {
                    const creator = last.from.split('/').pop()!;
                    messages.push({
                      id: last.id,
                      creator,
                      conversationId: c.id,
                      parentMessageId: last.id,
                      version: last.version,
                      originalArrivalTime: Date.parse(last.composetime),
                      messageType: last.messagetype,
                      content: last.content,
                      state: 1,
                      isSentByCurrentUser: creator === actor,
                      deleted: Number(last.properties?.deletetime) > 0,
                    });
                  }
                } else {
                  const chain = value as Chain;
                  if (!chain || !selection.has(chain.conversationId)) continue;
                  for (const m of Object.values(chain.messageMap ?? {})) {
                    if (
                      !m ||
                      m.conversationId !== chain.conversationId ||
                      m.parentMessageId !== chain.replyChainId ||
                      m.state !== 1
                    )
                      continue;
                    const mentions: { id: string; name: string }[] = [],
                      files: { id: string; name: string }[] = [];
                    for (const key of ['mentions', 'files'] as const) {
                      let items = m.properties?.[key];
                      if (typeof items === 'string') {
                        try {
                          items = JSON.parse(items);
                        } catch {
                          continue;
                        }
                      }
                      if (!Array.isArray(items)) continue;
                      for (const item of items) {
                        if (key === 'mentions' && typeof item?.mri === 'string' && typeof item.displayName === 'string')
                          mentions.push({ id: item.mri, name: item.displayName });
                        if (key === 'files' && typeof item?.id === 'string' && typeof item.fileName === 'string')
                          files.push({ id: item.id, name: item.fileName });
                      }
                    }
                    messages.push({
                      id: m.id,
                      creator: m.creator,
                      conversationId: m.conversationId,
                      parentMessageId: m.parentMessageId,
                      version: m.version,
                      originalArrivalTime: m.originalArrivalTime,
                      messageType: m.messageType,
                      content: m.content,
                      state: m.state,
                      isSentByCurrentUser: m.isSentByCurrentUser,
                      ...(typeof m.isRead === 'boolean' ? { isRead: m.isRead } : {}),
                      deleted: !!m.deletionInfo || Number(m.properties?.deletetime) > 0,
                      mentions,
                      files,
                      ...(typeof m.imDisplayName === 'string' ? { imDisplayName: m.imDisplayName } : {}),
                    });
                  }
                }
              }
              return { after: ids.at(-1) ?? null, more: ids.length === 200, conversations, messages, names };
            } finally {
              db.close();
            }
          },
          {
            tenant: held.tenant,
            objectId: held.objectId,
            manager,
            after,
            selected:
              manager === 'conversation-manager'
                ? selected
                : [...seen.keys()].filter((id) => !wanted.size || wanted.has(id)),
          },
        )
        .catch((error: unknown) => {
          throw cacheError(error);
        });
      for (const [id, name] of data.names) profiles.set(id, name);
      for (const c of data.conversations) seen.set(c.id, { conversation: c, messages: [] });
      for (const m of data.messages) {
        const entry = seen.get(m.conversationId);
        if (!entry) continue;
        const person = entry.conversation.members?.find((p) => p.id === m.creator);
        if (person && m.imDisplayName && !person.name) person.name = m.imDisplayName;
        entry.messages.push(m);
      }
      if (!data.more) break;
      after = data.after;
    }
  }
  const result = [];
  for (const { conversation, messages } of seen.values()) {
    const people = new Map(
      (conversation.members ?? []).map((p) => [
        p.id,
        p.name || profiles.get(p.id) || profiles.get(p.id.replace(/^8:orgid:/, '')) || '',
      ]),
    );
    for (const m of messages as CachedMessage[])
      if (m.imDisplayName && m.creator && !people.has(m.creator)) people.set(m.creator, m.imDisplayName);
    conversation.members = [...people].filter(([, name]) => name).map(([id, name]) => ({ id, name }));
    if (conversation.name === 'Group chat')
      conversation.name =
        conversation.members
          .filter((m) => m.id !== '8:orgid:' + held.objectId)
          .slice(0, 4)
          .map((m) => m.name)
          .join(', ') || conversation.name;
    if (conversation.kind === 'direct' && conversation.name === 'Direct chat')
      conversation.name =
        conversation.members?.find((m) => m.id !== '8:orgid:' + held.objectId)?.name ?? conversation.name;
    result.push({ conversation, messages: cacheMessages(conversation, messages.reverse(), held.objectId, since) });
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// The unread positions of the conversation store (import-full-teams-history, design decision 4)

/** The form of 1 `;`-separated part of an unread-position value: an integer and its digit count, or length and classes. */
export type PartForm = { form: 'integer'; digits: number } | { form: 'text'; length: number; classes: string };

export interface PositionField {
  path: string;
  type: string;
  /** SHA-256 of the value, made in the page. The value itself never leaves the page. */
  digest: string;
  /** A text value only: its `;`-separated parts, each as a SHA-256 made in the page and its form. */
  parts?: Array<{ digest: string; form: PartForm }>;
}

export interface StoreFacts {
  samples?: import('./readPositions').ChatSample[];
  chats: number;
  channels: number;
  unreadChats: number;
  readChats: number;
  unknownChats: number;
  /** True when the store holds the self-chat (`48:notes`). */
  selfChat: boolean;
  /** Candidate unread-position fields over all chats and channels: path, type and how many records hold it. */
  fieldPaths: Array<{ path: string; type: string; count: number }>;
  /** The chosen chat with unread messages (among `among` when given) and the chosen channel. Null with `ids`. */
  chat: string | null;
  channel: string | null;
  /**
   * Why the chat was chosen: `quiet-sequence` when its last message is 1 day old or older and its `sequenceId` is above
   * `minMessages`, `sequence` for the second condition only, `recent` when no unread chat had a sequence above it (the
   * most recently active). Null with `ids` or without a chat.
   */
  chatBasis?: ChoiceBasis | null;
  /** The age of the chosen chat's last message in whole days; null when unknown. */
  chatAgeDays?: number | null;
  /** The same for the chosen channel. */
  channelBasis?: ChoiceBasis | null;
  channelAgeDays?: number | null;
  /**
   * The controls that the run never reads: up to 8 other unread chats and up to 3 other channels, most recently active
   * first. Empty with `ids`.
   */
  controls?: { chats: string[]; channels: string[] };
  /** The candidate fields of the chosen conversations and the controls, or of `ids`, by conversation. */
  picks: Record<string, PositionField[]>;
  /** A SHA-256 of the last message's `id` and `sequenceId`, for each conversation in `picks`. */
  lastMessages?: Record<string, string>;
}

export type ChoiceBasis = 'quiet-sequence' | 'sequence' | 'recent';

/**
 * Runs in the page. Reads the Teams conversation store read-only, as `readTeamsCache` does, and returns counts, the
 * candidate unread-position fields (paths and types) and digests of their values for the chosen conversations and the
 * controls. The choice among the chats whose position is before their last message from another person, and among the
 * channels: first a quiet one (last message 1 day old or older) whose last `sequenceId` is above `minMessages`, then one
 * whose `sequenceId` is above it, then the most recently active. The controls: up to 8 other unread chats and up to 3
 * other channels, most recently active first. A text field also gets the digest and the form of each `;`-separated
 * part, and each picked conversation a digest of its last message. With `ids`, the digests of those conversations
 * instead. With `among`, the chosen chat is one of those conversations. It must not use a name from outside its body.
 *
 * Shared by the read-safety proof of the history import (design decision 4) and the diagnosis
 * (`scripts/lib/browserSessionCheck/teamsHistoryDiagnose.ts`), which measured it (task 1.18).
 */
export async function teamsUnreadPositions(args: {
  sampleChats?: { selected: string[]; from: number };
  tenant: string;
  objectId: string;
  ids: string[] | null;
  minMessages?: number;
  /** The time that the quiet choice counts from. Default: the page's clock. */
  now?: number;
  /** The conversations that the chosen chat must be among (the selection of the import). Default: any. */
  among?: string[];
}): Promise<StoreFacts> {
  interface Req<T> {
    result: T;
    onsuccess: () => void;
    onerror: () => void;
  }
  interface IdbStore {
    getAll(range: unknown, limit: number): Req<unknown[]>;
    getAllKeys(range: unknown, limit: number): Req<unknown[]>;
  }
  interface IdbDb {
    close(): void;
    transaction(name: string, mode: 'readonly'): { objectStore(name: string): IdbStore };
  }
  const g = globalThis as unknown as {
    location: { origin: string };
    IDBKeyRange: { lowerBound(key: unknown, open: boolean): unknown };
    indexedDB: {
      databases(): Promise<Array<{ name?: string }>>;
      open(name: string): Req<IdbDb> & { onupgradeneeded: () => void; transaction: { abort(): void } | null };
    };
    crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } };
    TextEncoder: new () => { encode(text: string): Uint8Array };
  };
  if (g.location.origin !== 'https://teams.cloud.microsoft') throw new Error('teams-origin');
  const prefix = 'Teams:conversation-manager:react-web-client:' + args.tenant + ':' + args.objectId + ':';
  const names = (await g.indexedDB.databases())
    .map((d) => d.name)
    .filter((n): n is string => !!n && n.startsWith(prefix) && /^[a-z-]+$/i.test(n.slice(prefix.length)));
  if (names.length !== 1) throw new Error('teams-cache-unavailable');
  const request = g.indexedDB.open(names[0]!);
  request.onupgradeneeded = () => request.transaction?.abort();
  const db = await new Promise<IdbDb>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('teams-cache-read'));
  });
  const KEY = /consumption|horizon|lastread|readhorizon|unread|isread|lastseen/i;
  const SAFE = /^[A-Za-z_$][\w$-]{0,39}$/;
  const actor = '8:orgid:' + args.objectId;
  const samples: import('./readPositions').ChatSample[] = [];
  const selection = new Set(args.sampleChats?.selected);
  const wanted = args.ids ? new Set(args.ids) : null;
  const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  const paths = new Map<string, { type: string; count: number }>();
  const candidates = (record: unknown): Array<{ path: string; value: unknown }> => {
    const found: Array<{ path: string; value: unknown }> = [];
    const walk = (node: unknown, path: string[], depth: number): void => {
      if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 4) return;
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (!SAFE.test(key) || /\d{3,}/.test(key)) continue;
        if (KEY.test(key)) found.push({ path: [...path, key].join('.'), value });
        else walk(value, [...path, key], depth + 1);
      }
    };
    walk(record, [], 0);
    return found;
  };
  /** The candidate fields and the last message (`id` and `sequenceId`) of each conversation that may be picked. */
  const kept = new Map<string, Array<{ path: string; value: unknown }>>();
  const lastOf = new Map<string, unknown>();
  interface Candidate {
    id: string;
    at: number;
    sequence: number;
  }
  const unreadList: Candidate[] = [];
  const channelList: Candidate[] = [];
  let chats = 0,
    channels = 0,
    unreadChats = 0,
    readChats = 0,
    unknownChats = 0,
    selfChat = false;
  try {
    let after: unknown = null;
    for (let index = 0; index < 1000; index++) {
      const store = db.transaction('conversations', 'readonly').objectStore('conversations');
      const range = after === null ? null : g.IDBKeyRange.lowerBound(after, true);
      const [rows, keys] = await Promise.all(
        [store.getAll(range, 200), store.getAllKeys(range, 200)].map(
          (req) =>
            new Promise<unknown[]>((resolve, reject) => {
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(new Error('teams-cache-read'));
            }),
        ),
      );
      if (!rows || !keys || rows.length !== keys.length) throw new Error('teams-cache-read');
      for (const value of rows) {
        const c = value as {
          id?: unknown;
          type?: unknown;
          teamId?: unknown;
          threadProperties?: { tenantid?: unknown; isdeleted?: unknown; isRead?: unknown };
          properties?: { isDeleted?: unknown; consumptionhorizon?: unknown; consumptionHorizonBookmark?: unknown };
          members?: Array<{ id?: unknown }>;
          lastMessage?: { id?: unknown; from?: unknown; composetime?: unknown; sequenceId?: unknown };
        };
        // The same id as TEAMS_SELF_CHAT: this function uses no name from outside its body.
        if (c?.id === '48:notes') selfChat = true;
        if (
          !c ||
          typeof c.id !== 'string' ||
          c.threadProperties?.tenantid !== args.tenant ||
          c.properties?.isDeleted ||
          String(c.threadProperties?.isdeleted) === 'true'
        )
          continue;
        const isChannel = (c.type === 'Topic' || c.type === 'Space') && typeof c.teamId === 'string';
        const isChat =
          (c.type === 'Chat' || c.type === 'Meeting') &&
          c.id.startsWith('19:') &&
          Array.isArray(c.members) &&
          c.members.some((m) => m?.id === actor);
        if (!isChannel && !isChat) continue;
        if (args.sampleChats) {
          if (!isChat || isChannel || (selection.size && !selection.has(c.id))) continue;
          const latest = c.lastMessage?.id;
          const at = typeof c.lastMessage?.composetime === 'string' ? Date.parse(c.lastMessage.composetime) : NaN;
          const horizon = c.properties?.consumptionhorizon;
          const bookmark = c.properties?.consumptionHorizonBookmark ?? '';
          const read = c.threadProperties.isRead;
          if (
            typeof latest === 'string' &&
            at >= args.sampleChats.from &&
            typeof horizon === 'string' &&
            typeof bookmark === 'string' &&
            typeof read === 'boolean'
          ) {
            samples.push({ id: c.id, kind: String(c.type), latest, at, horizon, bookmark, read });
          }
          continue;
        }
        const found = candidates(c);
        for (const f of found) {
          const entry = paths.get(f.path);
          const type = typeOf(f.value);
          paths.set(f.path, {
            type: entry && entry.type !== type ? 'mixed' : type,
            count: (entry?.count ?? 0) + 1,
          });
        }
        if (!wanted || wanted.has(c.id)) {
          kept.set(c.id, found);
          lastOf.set(c.id, [c.lastMessage?.id ?? null, c.lastMessage?.sequenceId ?? null]);
        }
        const composed = typeof c.lastMessage?.composetime === 'string' ? Date.parse(c.lastMessage.composetime) : NaN;
        const at = Number.isFinite(composed) ? composed : 0;
        const sequence = Number(c.lastMessage?.sequenceId);
        if (isChannel) {
          channels++;
          channelList.push({ id: c.id, at, sequence });
          continue;
        }
        chats++;
        const lastId = Number(c.lastMessage?.id);
        const last = Number.isFinite(lastId) && lastId > 0 ? lastId : at;
        const from = typeof c.lastMessage?.from === 'string' ? c.lastMessage.from.toLowerCase() : '';
        const fromOther = !!from && !from.endsWith(args.objectId.toLowerCase());
        const votes: boolean[] = [];
        for (const f of found) {
          const key = f.path.split('.').at(-1)!.toLowerCase();
          const v = f.value as unknown;
          if (key.includes('unread')) {
            if (typeof v === 'number') votes.push(v > 0);
            else if (typeof v === 'boolean') votes.push(v);
          } else if (key.includes('isread')) {
            if (typeof v === 'boolean') votes.push(!v);
          } else if (/horizon|lastread/.test(key)) {
            let position = NaN;
            if (typeof v === 'string') position = Number(v.split(';')[0]);
            else if (typeof v === 'number') position = v;
            else if (v && typeof v === 'object') {
              const o = v as Record<string, unknown>;
              position = Number(o.originalArrivalTime ?? o.messageId ?? o.id ?? NaN);
            }
            if (Number.isFinite(position) && position > 0 && last > 0) votes.push(position < last);
          }
        }
        const unread =
          votes.length && votes.every(Boolean)
            ? fromOther
              ? true
              : null
            : votes.length && !votes.some(Boolean)
              ? false
              : null;
        if (unread === true) {
          unreadChats++;
          unreadList.push({ id: c.id, at, sequence });
        } else if (unread === false) readChats++;
        else unknownChats++;
      }
      if (keys.length < 200) break;
      after = keys.at(-1);
    }
  } finally {
    db.close();
  }
  const day = 86_400_000;
  const now = typeof args.now === 'number' ? args.now : Date.now();
  const deep = (c: Candidate): boolean =>
    !!args.minMessages && Number.isFinite(c.sequence) && c.sequence > args.minMessages;
  const quiet = (c: Candidate): boolean => c.at > 0 && now - c.at >= day;
  /** Most recently active first; equal times keep the store order. */
  const recent = (list: Candidate[]): Candidate[] => [...list].sort((a, b) => b.at - a.at);
  const choose = (
    list: Candidate[],
  ): { pick: Candidate; basis: 'quiet-sequence' | 'sequence' | 'recent'; ageDays: number | null } | null => {
    const sorted = recent(list);
    const quietDeep = sorted.find((c) => quiet(c) && deep(c));
    const deepest = sorted.find(deep);
    const pick = quietDeep ?? deepest ?? sorted[0];
    if (!pick) return null;
    return {
      pick,
      basis: quietDeep ? 'quiet-sequence' : deepest ? 'sequence' : 'recent',
      ageDays: pick.at > 0 ? Math.max(0, Math.floor((now - pick.at) / day)) : null,
    };
  };
  const among = args.among ? new Set(args.among) : null;
  const chosenChat = wanted ? null : choose(among ? unreadList.filter((c) => among.has(c.id)) : unreadList);
  const chosenChannel = wanted ? null : choose(channelList);
  // The controls: other unread chats and other channels that the run never reads, most recently active first.
  const controlChats = wanted
    ? []
    : recent(unreadList)
        .filter((c) => c.id !== chosenChat?.pick.id)
        .slice(0, 8)
        .map((c) => c.id);
  const controlChannels = wanted
    ? []
    : recent(channelList)
        .filter((c) => c.id !== chosenChannel?.pick.id)
        .slice(0, 3)
        .map((c) => c.id);
  const digest = async (v: unknown): Promise<string> => {
    const bytes = await g.crypto.subtle.digest('SHA-256', new g.TextEncoder().encode(JSON.stringify(v) ?? 'undefined'));
    return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  // The form of 1 `;`-separated part of a text value: an integer and its digit count, or its length and classes.
  const formOf = (
    part: string,
  ): { form: 'integer'; digits: number } | { form: 'text'; length: number; classes: string } =>
    /^\d+$/.test(part)
      ? { form: 'integer', digits: part.length }
      : {
          form: 'text',
          length: part.length,
          classes:
            [
              /[A-Za-z]/.test(part) ? 'letters' : '',
              /\d/.test(part) ? 'digits' : '',
              /[^A-Za-z0-9]/.test(part) ? 'symbols' : '',
            ]
              .filter(Boolean)
              .join(',') || 'none',
        };
  const describe = async (found: Array<{ path: string; value: unknown }>) =>
    Promise.all(
      found.map(async (f) => ({
        path: f.path,
        type: typeOf(f.value),
        digest: await digest(f.value),
        ...(typeof f.value === 'string'
          ? {
              parts: await Promise.all(
                f.value.split(';').map(async (part) => ({ digest: await digest(part), form: formOf(part) })),
              ),
            }
          : {}),
      })),
    );
  const picks: Record<string, PositionField[]> = {};
  const lastMessages: Record<string, string> = {};
  const pickIds = wanted
    ? [...wanted]
    : [chosenChat?.pick.id, chosenChannel?.pick.id, ...controlChats, ...controlChannels].filter(
        (id): id is string => typeof id === 'string',
      );
  for (const id of pickIds) {
    const found = kept.get(id);
    if (!found) continue;
    picks[id] = await describe(found);
    lastMessages[id] = await digest(lastOf.get(id));
  }
  return {
    chats,
    channels,
    unreadChats,
    ...(args.sampleChats ? { samples } : {}),
    readChats,
    unknownChats,
    selfChat,
    fieldPaths: [...paths].map(([path, v]) => ({ path, type: v.type, count: v.count })),
    chat: chosenChat?.pick.id ?? null,
    channel: chosenChannel?.pick.id ?? null,
    chatBasis: chosenChat?.basis ?? null,
    chatAgeDays: chosenChat?.ageDays ?? null,
    channelBasis: chosenChannel?.basis ?? null,
    channelAgeDays: chosenChannel?.ageDays ?? null,
    controls: { chats: controlChats, channels: controlChannels },
    picks,
    lastMessages,
  };
}

/** True when the conversation store is filled again after a cold load: it holds unread-position fields and the self-chat. */
export function unreadStoreReady(facts: Pick<StoreFacts, 'fieldPaths' | 'selfChat'>): boolean {
  return facts.fieldPaths.length > 0 && facts.selfChat;
}
