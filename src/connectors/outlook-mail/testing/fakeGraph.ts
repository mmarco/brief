/** Test double: an in-memory mailbox implementing OutlookMailGraph. Never imported by production (architecture rule). */
import type { GraphFolder, GraphMe, GraphMessage, OutlookMailGraph } from '../graph-client';
import { OutlookGraphError, OutlookTokenExpiredError } from '../graph-client';
import type { OutlookFolderRole } from '../../../source/payloads/outlook-mail';

export interface FakeMailbox {
  me: GraphMe;
  folders: GraphFolder[];
  wellKnown: Partial<Record<OutlookFolderRole, string>>;
  messages: Map<string, GraphMessage>;
  /**
   * Every change in each folder, in order. A delta link is a position in its folder's list, so a link used
   * twice (its page never committed) is answered again, as Graph does.
   */
  changes: Map<string, Array<{ id: string; removed: boolean }>>;
  /** Messages a walk no longer lists, though `message` still answers for them. */
  hidden: Set<string>;
  expiredFolders: Set<string>;
  failMessages: Set<string>;
  expireTokenAfterCalls: number | null;
  calls: string[];
  pageSize: number;
  /** A message received at `receivedMs` in `folder` (a well-known role or a folder id). */
  add(folder: string, id: string, receivedMs: number): void;
  addFolder(folder: GraphFolder): void;
  move(id: string, folder: string): void;
  /** Gone for good: Graph answers 404 and the folder's changes report a removal. */
  destroy(id: string): void;
  /** Hidden from walks only: not proof of anything. */
  forgetSilently(id: string): void;
}

const ROLE_FOLDERS: Array<[OutlookFolderRole, string]> = [
  ['inbox', 'Inbox'],
  ['sentitems', 'Sent Items'],
  ['drafts', 'Drafts'],
  ['archive', 'Archive'],
  ['junkemail', 'Junk Email'],
  ['deleteditems', 'Deleted Items'],
];

/**
 * Inbox, Sent Items, Drafts, Archive, Clients (under Inbox), Junk Email and Deleted Items, with no messages.
 * The ids sort in that order (walks go in folder-id order), so Inbox is walked first.
 */
export function fakeMailbox(): FakeMailbox {
  const idOf = (i: number, role: OutlookFolderRole): string => `AQMk-${i}-${role}`;
  const wellKnown = Object.fromEntries(ROLE_FOLDERS.map(([role], i) => [role, idOf(i, role)])) as Partial<
    Record<OutlookFolderRole, string>
  >;
  const folders: GraphFolder[] = ROLE_FOLDERS.map(([role, displayName], i) => ({
    id: idOf(i, role),
    parentFolderId: null,
    displayName,
  }));
  folders.splice(4, 0, { id: 'clients', parentFolderId: wellKnown.inbox!, displayName: 'Clients' });
  const box: FakeMailbox = {
    me: { id: 'me', userPrincipalName: 'me@outlook.com', mail: 'me@outlook.com', proxyAddresses: [] },
    folders,
    wellKnown,
    messages: new Map(),
    changes: new Map(),
    hidden: new Set(),
    expiredFolders: new Set(),
    failMessages: new Set(),
    expireTokenAfterCalls: null,
    calls: [],
    pageSize: 50,
    add(folder, id, receivedMs) {
      const folderId = resolve(folder);
      const at = new Date(receivedMs).toISOString();
      box.messages.set(id, {
        id,
        changeKey: 'ck-1',
        conversationId: `conv-${id}`,
        internetMessageId: `<${id}@example.com>`,
        parentFolderId: folderId,
        subject: `Subject ${id}`,
        bodyPreview: `Body ${id}`,
        body: { contentType: 'html', content: `<p>Body ${id}</p>` },
        receivedDateTime: at,
        sentDateTime: at,
        isRead: false,
        isDraft: false,
        flag: { flagStatus: 'notFlagged' },
        categories: [],
        webLink: null,
        from: { emailAddress: { name: 'Ana', address: 'ana@example.com' } },
        sender: { emailAddress: { name: 'Ana', address: 'ana@example.com' } },
        toRecipients: [{ emailAddress: { address: 'me@outlook.com' } }],
        ccRecipients: [],
        bccRecipients: [],
        replyTo: [],
        internetMessageHeaders: [],
        hasAttachments: false,
      });
      queue(folderId, id, false);
    },
    addFolder(folder) {
      box.folders.push(folder);
    },
    move(id, folder) {
      const msg = box.messages.get(id)!;
      const to = resolve(folder);
      queue(msg.parentFolderId, id, true);
      box.messages.set(id, { ...msg, parentFolderId: to, changeKey: `${msg.changeKey}+` });
      queue(to, id, false);
    },
    destroy(id) {
      const msg = box.messages.get(id)!;
      box.messages.delete(id);
      queue(msg.parentFolderId, id, true);
    },
    forgetSilently(id) {
      box.hidden.add(id);
    },
  };
  const resolve = (folder: string): string => box.wellKnown[folder as OutlookFolderRole] ?? folder;
  const queue = (folderId: string, id: string, removed: boolean): void => {
    box.changes.set(folderId, [...(box.changes.get(folderId) ?? []), { id, removed }]);
  };
  return box;
}

export function fakeGraph(box: FakeMailbox): OutlookMailGraph {
  const call = (name: string): void => {
    box.calls.push(name);
    if (box.expireTokenAfterCalls !== null && box.calls.length > box.expireTokenAfterCalls)
      throw new OutlookTokenExpiredError();
  };
  const readable = (id: string): GraphMessage | null => {
    // One message Microsoft cannot serve (a 503 on that read); a lost network has no status and ends the run.
    if (box.failMessages.has(id)) throw new OutlookGraphError('outlook-mail-unavailable', 503, null);
    return box.messages.get(id) ?? null;
  };
  return {
    async me() {
      call('me');
      return structuredClone(box.me);
    },
    async wellKnownFolderIds() {
      call('wellKnownFolderIds');
      return { ...box.wellKnown };
    },
    async folders() {
      call('folders');
      return structuredClone(box.folders);
    },
    async messageDelta(folderId, link, lowerMs) {
      call(`messageDelta ${folderId} ${link ?? 'start'}`);
      const log = box.changes.get(folderId) ?? [];
      const delta = link ? /^fake:\/\/.+\/delta\/(\d+)$/.exec(link) : null;
      if (delta) {
        if (box.expiredFolders.has(folderId)) throw new OutlookGraphError('outlook-mail-delta-expired', 410, null);
        return {
          items: log.slice(Number(delta[1])),
          nextLink: null,
          deltaLink: `fake://${folderId}/delta/${log.length}`,
        };
      }
      const offset = link ? Number(/\/(\d+)$/.exec(link)?.[1] ?? NaN) : 0;
      if (!Number.isSafeInteger(offset)) throw new OutlookGraphError('outlook-mail-invalid-response', 400, null);
      const all = [...box.messages.values()].filter(
        (m) =>
          m.parentFolderId === folderId && !box.hidden.has(m.id) && Date.parse(m.receivedDateTime ?? '') >= lowerMs,
      );
      const end = offset + box.pageSize;
      const last = end >= all.length;
      return {
        items: all.slice(offset, end).map((m) => ({ id: m.id, removed: false })),
        nextLink: last ? null : `fake://${folderId}/${end}`,
        // A fresh walk lists the folder as it is now, which covers every change made before it.
        deltaLink: last ? `fake://${folderId}/delta/${log.length}` : null,
      };
    },
    async message(id) {
      call(`message ${id}`);
      const msg = readable(id);
      return msg ? structuredClone(msg) : null;
    },
    async messageFolder(id) {
      call(`messageFolder ${id}`);
      return readable(id)?.parentFolderId ?? null;
    },
    async attachments(messageId) {
      call(`attachments ${messageId}`);
      return [];
    },
    async downloadAttachment() {
      call('downloadAttachment');
      throw new Error('fakeGraph does not model attachment downloads');
    },
  };
}
