/**
 * Test double: an in-memory mailbox behind the acquisition seam (`OutlookMailSourceClient`, add-browser-session-sources
 * 7.3). Never imported by production (architecture rule).
 */
import type { GraphFolder, GraphMe, GraphMessage } from '../types';
import { OutlookGraphError } from '../types';
import type { OutlookFolderRole } from '../../../source/payloads/outlook-mail';
import type { OutlookMailSourceClient } from '../source-client';

export interface FakeMailbox {
  me: GraphMe;
  folders: GraphFolder[];
  wellKnown: Partial<Record<OutlookFolderRole, string>>;
  messages: Map<string, GraphMessage>;
  /** Messages a walk no longer lists, though `message` still answers for them. */
  hidden: Set<string>;
  failMessages: Set<string>;
  calls: string[];
  pageSize: number;
  /** A message received at `receivedMs` in `folder` (a well-known role or a folder id). */
  add(folder: string, id: string, receivedMs: number): void;
  addFolder(folder: GraphFolder): void;
  move(id: string, folder: string): void;
  /** A move as the Outlook web app makes it: the message gets the id `newId` (review 14.1, finding 4). */
  moveWithNewId(id: string, folder: string, newId: string): void;
  /** Gone for good: Outlook answers `ErrorItemNotFound`. */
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
    hidden: new Set(),
    failMessages: new Set(),
    calls: [],
    pageSize: 50,
    add(folder, id, receivedMs) {
      const at = new Date(receivedMs).toISOString();
      box.messages.set(id, {
        id,
        changeKey: 'ck-1',
        conversationId: `conv-${id}`,
        internetMessageId: `<${id}@example.com>`,
        parentFolderId: resolve(folder),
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
    },
    addFolder(folder) {
      box.folders.push(folder);
    },
    move(id, folder) {
      const msg = box.messages.get(id)!;
      box.messages.set(id, { ...msg, parentFolderId: resolve(folder), changeKey: `${msg.changeKey}+` });
    },
    moveWithNewId(id, folder, newId) {
      const msg = box.messages.get(id)!;
      box.messages.delete(id);
      box.messages.set(newId, { ...msg, id: newId, parentFolderId: resolve(folder), changeKey: `${msg.changeKey}+` });
    },
    destroy(id) {
      box.messages.delete(id);
    },
    forgetSilently(id) {
      box.hidden.add(id);
    },
  };
  const resolve = (folder: string): string => box.wellKnown[folder as OutlookFolderRole] ?? folder;
  return box;
}

/**
 * The acquisition seam over the in-memory mailbox. A folder lists the conversations of its messages that are not
 * hidden, newest delivery first, `box.pageSize` at a time.
 */
export function fakeOwa(box: FakeMailbox): OutlookMailSourceClient {
  const readable = (id: string): GraphMessage | null => {
    // One message Microsoft cannot serve (a 503 on that read); a lost network has no status and ends the run.
    if (box.failMessages.has(id)) throw new OutlookGraphError('outlook-mail-unavailable', 503, null);
    return box.messages.get(id) ?? null;
  };
  return {
    async me() {
      box.calls.push('me');
      return structuredClone(box.me);
    },
    async wellKnownFolderIds() {
      box.calls.push('wellKnownFolderIds');
      return { ...box.wellKnown };
    },
    async folders() {
      box.calls.push('folders');
      return structuredClone(box.folders);
    },
    async message(id) {
      box.calls.push(`message ${id}`);
      const msg = readable(id);
      return msg ? structuredClone(msg) : null;
    },
    async messageFolder(id) {
      box.calls.push(`messageFolder ${id}`);
      return readable(id)?.parentFolderId ?? null;
    },
    async attachments(messageId) {
      box.calls.push(`attachments ${messageId}`);
      return [];
    },
    async downloadAttachment() {
      box.calls.push('downloadAttachment');
      throw new Error('fakeOwa does not model attachment downloads');
    },
    async conversationPage(folderId, cursor) {
      box.calls.push(`conversationPage ${folderId} ${cursor ?? 'start'}`);
      const latest = new Map<string, number>();
      for (const m of box.messages.values()) {
        if (m.parentFolderId !== folderId || box.hidden.has(m.id) || !m.conversationId) continue;
        const at = Date.parse(m.receivedDateTime ?? '');
        latest.set(m.conversationId, Math.max(latest.get(m.conversationId) ?? 0, at));
      }
      const all = [...latest.entries()]
        .map(([id, lastDeliveryMs]) => ({ id, lastDeliveryMs }))
        .sort((a, b) => b.lastDeliveryMs - a.lastDeliveryMs || a.id.localeCompare(b.id));
      const offset = cursor === null ? 0 : Number(cursor);
      const end = offset + box.pageSize;
      return { conversations: all.slice(offset, end), next: end < all.length ? String(end) : null };
    },
    async conversationItems(ids) {
      box.calls.push(`conversationItems ${ids.join(',')}`);
      return ids.map((id) => ({
        id,
        items: [...box.messages.values()]
          .filter((m) => m.conversationId === id)
          .map((m) => ({ message: structuredClone(m), attachments: [] })),
        bad: [],
      }));
    },
    async findByInternetMessageId(internetMessageId, folderIds) {
      box.calls.push(`findByInternetMessageId ${folderIds.length}`);
      return [...box.messages.values()]
        .filter((m) => m.internetMessageId === internetMessageId && folderIds.includes(m.parentFolderId))
        .map((m) => m.id);
    },
    async messageFolders(ids) {
      box.calls.push(`messageFolders ${ids.join(',')}`);
      const out = new Map<string, string | null>();
      // A message that Microsoft cannot serve has no answer; it is read again later.
      for (const id of ids) if (!box.failMessages.has(id)) out.set(id, box.messages.get(id)?.parentFolderId ?? null);
      return out;
    },
  };
}
