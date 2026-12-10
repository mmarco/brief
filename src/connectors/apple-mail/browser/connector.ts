/**
 * The iCloud Mail walk (add-browser-session-sources task 10.2, source-sync "Apple Mail bounded committed progress and
 * iCloud deletion policy"). A walk lists each imported folder from the newest message to the window's lower bound and
 * commits 1 listing page at a time:
 *
 * - A message Brief does not hold is read: its thread metadata, then its header block and text part with "do not mark
 *   as read" (`message/get`, `dontMarkAsRead: true`).
 * - A held message whose flags changed is stored again with its flags; its body is not read again.
 * - A held message whose flags did not change is not read and not stored again.
 *
 * Folders: every folder except Junk, Deleted Messages and the Notes folder of the mail service. Sent and Drafts are
 * imported.
 *
 * Deletion authority: only the folder's own IMAP change events remove a held message. At the start of a walk the
 * connector reads `event/list` of each folder after the change point of the last complete walk; a `* VANISHED` UID of a
 * held message removes it. A message that a listing does not show stays: absence is never evidence. A message moved to
 * another folder is a new message there (IMAP gives it a new UID) and a vanished one in its old folder.
 *
 * Item faults (make-source-imports-resilient 11.2, 11.3, D6, D7): each new message is read through the item guard
 * (`readEach`). A message whose read iCloud refuses, whose answer has another form, or that answers 5xx after the
 * retries is set aside, and the page commits with the others. A folder whose list iCloud refuses is set aside, and the
 * walk goes to the next folder. At the start of a run the due set-aside items are read again: a message by its UID, a
 * folder by its list. A list or a thread of another form still stops the account.
 */
import { createHash, randomUUID } from 'node:crypto';
import { classifyParticipants } from '../../../index/classify-context';
import {
  requireSource,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayloads,
} from '../../../source/contract';
import { canonical } from '../../../source/fingerprint';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../../source/itemErrors';
import type { SourceParticipant } from '../../../source/payloads/mailFields';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import { parseAddressList } from '../../gmail/message';
import { decodeHeaderValue } from '../../gmail/browser/rawMessage';
import { ItemFaultTally, readEach } from '../../shared/itemGuard';
import type {
  IcloudMailbox,
  IcloudMailChangePoint,
  IcloudMailItem,
  IcloudMailMeta,
  IcloudMailReads,
  IcloudMailThread,
} from '../source-client';
import { icloudServerFailed } from './client';

export const ICLOUD_MAIL_STREAM = 'apple-mail-icloud-v1';
/** The iCloud Mail app, the open-in-source link of a message. */
export const ICLOUD_MAIL_LINK = 'https://www.icloud.com/mail/';
/** Messages of 1 listing page. */
export const ICLOUD_MAIL_PAGE = 50;
/** Folders that the walk does not import (Junk exclusion; trash; the mail service's notes). */
const SKIPPED = new Set(['junk', 'deleted messages', 'trash', 'notes']);
const SEEN = 32;
const FLAGGED = 4;
const DAY = 86_400_000;
/** The due set-aside items that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/**
 * The guard's own wait before it reads an item again. Each call of the iCloud session already waits for the account's
 * pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };
/** The code of a message whose read iCloud refused, or whose answer has another form. */
const MESSAGE_UNREADABLE = 'apple-mail-message-unreadable';
/** A listed message that neither its thread read nor its own read gives. */
const MESSAGE_MISSING = 'apple-mail-message-missing';
/** The code of a 5xx after the session's retries, by item kind. */
const UNAVAILABLE: Readonly<Record<'message' | 'folder', string>> = {
  message: 'apple-mail-message-unavailable',
  folder: 'apple-mail-folder-unavailable',
};

type Payload = SourcePayloads['apple-mail'];

/**
 * The file size of an attachment part from the message's part list, as the Gmail and Outlook paths give theirs. The
 * list gives the size of the encoded part. An identity encoding gives the file's size; base64 gives at most 3 bytes for
 * each 4 listed (line breaks only make the file smaller); quoted-printable and other encodings never decode to more
 * bytes than they list. So the size is the file's size or an upper bound of it, as Outlook's listed size is: the file
 * pass accepts a file that is not larger. A listed size that is not a count gives null (unknown).
 */
export function icloudPartFileSize(part: { size: number; encoding: string | null }): number | null {
  if (!Number.isSafeInteger(part.size) || part.size < 0) return null;
  return /^base64$/i.test(part.encoding?.trim() ?? '') ? Math.floor((part.size * 3) / 4) : part.size;
}

interface FolderPoint {
  uidValidity: number;
  point: IcloudMailChangePoint | null;
}

export interface IcloudMailCheckpoint {
  version: 1;
  kind: 'icloud';
  epoch: string;
  accountKey: string;
  phase: 'walk' | 'done';
  /** The window's lower bound of the current walk, in milliseconds. */
  lower: number;
  /** The change points as of the start of the last complete walk, by folder name. */
  folders: Record<string, FolderPoint>;
  /** The current walk: its folders in order, the next folder, its listing cursor and the change points it took. */
  walk: {
    order: Array<{ id: string; name: string; uidValidity: number }>;
    index: number;
    before: number | null;
    /** The identifiers listed at `before` exactly, which the next page skips. */
    boundary: string[];
    points: Record<string, FolderPoint>;
  } | null;
}

export interface IcloudMailPorts {
  progress(): { checkpoint: unknown; sequence: number };
  /** The flags of the held, live messages among `keys`. */
  heldFlags(keys: readonly string[]): Map<string, number>;
  /** The stored payload of a held, live message. */
  stored(key: string): Payload | undefined;
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
  /** The keys of the account's set-aside items of 1 kind, due or not (`setAsideKeys`). */
  setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
}

/** A digest of the checkpoint before a page: the `page:` key of an item with no id names its page with it. */
function pageKeyOf(cp: IcloudMailCheckpoint): string {
  return createHash('sha256').update(canonical(cp)).digest('hex').slice(0, 16);
}

/** The folder, UID validity and UID of a message key (`icloudMailKey`), or null for a key of another form. */
function parseMailKey(key: string): { folder: string; uidValidity: number; uid: number } | null {
  const match = /^(.*):(\d+):(\d+)$/.exec(key);
  return match ? { folder: match[1]!, uidValidity: Number(match[2]), uid: Number(match[3]) } : null;
}

export interface IcloudMailConnectorOptions {
  client: IcloudMailReads;
  ports: IcloudMailPorts;
  accountId: string;
  /** The Apple Account's address. */
  accountKey: string;
  generation: number;
  operationId: string;
  /** The store key of the account's messages. */
  epoch: string;
  days: number;
  workDomains: readonly string[];
  ownAddresses?: readonly string[];
  personalAddresses?: readonly string[];
  signal: AbortSignal;
  now?: () => number;
}

/** The native key of a message in a folder: IMAP's identity of a message, its folder, UID validity and UID. */
export const icloudMailKey = (folder: string, uidValidity: number, uid: number): string =>
  `${folder}:${uidValidity}:${uid}`;

/** The mailbox key of a folder, in the IMAP URL form that the Apple Mail roles read (`appleMailMailboxRole.ts`). */
export const icloudMailboxKey = (address: string, folder: string): string =>
  `imap://${encodeURIComponent(address)}/${encodeURIComponent(folder)}`;

/** The header block as name and value pairs, folded lines joined. */
export function parseHeaderBlock(block: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const line of block.replace(/\r\n/g, '\n').split('\n')) {
    if (/^[ \t]/.test(line) && out.length > 0) out[out.length - 1]!.value += ` ${line.trim()}`;
    else {
      const colon = line.indexOf(':');
      if (colon > 0 && /^[\x21-\x39\x3b-\x7e]+$/.test(line.slice(0, colon)))
        out.push({ name: line.slice(0, colon), value: line.slice(colon + 1).trim() });
    }
  }
  return out;
}

const charsetOf = (params: string | null): string | null =>
  /charset="?([^";\s]+)"?/i.exec(params ?? '')?.[1]?.toLowerCase() ?? null;

/** Plain text of an HTML body, for the preview. */
const plain = (html: string): string =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

function participants(meta: IcloudMailMeta): SourceParticipant[] {
  const out: SourceParticipant[] = [];
  const add = (role: SourceParticipant['role'], values: string[]) => {
    for (const a of parseAddressList(values.join(', ')))
      out.push({ role, kind: 'email', value: a.email.toLowerCase(), ...(a.name ? { name: a.name } : {}) });
  };
  add('sender', meta.from);
  add('to', meta.to);
  add('cc', meta.cc);
  add('bcc', meta.bcc);
  return out;
}

export class IcloudMailSourceConnector {
  readonly id = 'apple-mail';
  readonly source = 'apple-mail' as const;
  constructor(private readonly o: IcloudMailConnectorOptions) {}

  async initialize(): Promise<void> {
    requireSource((await this.o.client.account()) === this.o.accountKey, 'mail-account-unavailable');
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const o = this.o;
    const progress = o.ports.progress();
    let sequence = progress.sequence;
    const saved = progress.checkpoint as Partial<IcloudMailCheckpoint> | null;
    const valid =
      saved?.version === 1 && saved.kind === 'icloud' && saved.epoch === o.epoch && saved.accountKey === o.accountKey;
    let checkpoint: IcloudMailCheckpoint = valid
      ? (saved as IcloudMailCheckpoint)
      : {
          version: 1,
          kind: 'icloud',
          epoch: o.epoch,
          accountKey: o.accountKey,
          phase: 'done',
          lower: 0,
          folders: {},
          walk: null,
        };
    const emit = (
      mutations: SourceMutation[],
      terminal: boolean,
      items: { setAside?: SetAsideItem[]; restored?: Array<{ kind: SetAsideKind; key: string }> } = {},
    ): SourceEnvelope => ({
      contractVersion: 1,
      source: 'apple-mail',
      accountId: o.accountId,
      streamId: ICLOUD_MAIL_STREAM,
      ingestionOperationId: o.operationId,
      generation: o.generation,
      batchId: randomUUID(),
      sequence: ++sequence,
      checkpoint: structuredClone(checkpoint) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(items.setAside?.length ? { setAside: items.setAside } : {}),
      ...(items.restored?.length ? { restored: items.restored } : {}),
    });
    yield emit([], false);

    // 1 tally for the run: many bad items of all pages together mean a changed page or an outage (D2).
    const tally = new ItemFaultTally();
    // The set-aside messages: the walk does not read them; the retry reads the due ones (review S8).
    const aside = o.ports.setAsideKeys?.('message') ?? new Set<string>();
    // Before new work, read again the items that earlier runs set aside and that are due (D6).
    const due = o.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? [];
    if (due.length > 0) {
      const retried = await this.retry(due, aside, tally, pageKeyOf(checkpoint));
      yield emit(retried.mutations, false, retried);
    }

    if (checkpoint.phase === 'done' || !checkpoint.walk) {
      // A new walk: the removals since the last complete walk, then the change points this walk starts from.
      const boxes = (await o.client.mailboxes()).filter((b) => !SKIPPED.has(b.name.toLowerCase()));
      const deletes: SourceMutation[] = [];
      const points: Record<string, FolderPoint> = {};
      for (const box of boxes) {
        o.signal.throwIfAborted();
        const before = checkpoint.folders[box.name];
        if (before?.point && before.uidValidity === box.uidValidity) {
          const since = await o.client.vanished(box.name, before.point);
          if (!('expired' in since) && since.uids.length > 0) {
            const keys = since.uids.map((uid) => icloudMailKey(box.name, box.uidValidity, uid));
            for (const key of o.ports.heldFlags(keys).keys()) deletes.push({ type: 'delete', nativeKey: key });
          }
        }
        points[box.name] = { uidValidity: box.uidValidity, point: await o.client.changePoint(box.name) };
      }
      checkpoint = {
        ...checkpoint,
        phase: 'walk',
        lower: this.now() - o.days * DAY,
        walk: {
          order: boxes.map((b) => ({ id: b.id, name: b.name, uidValidity: b.uidValidity })),
          index: 0,
          before: null,
          boundary: [],
          points,
        },
      };
      yield emit(deletes, false);
    }

    const walk = checkpoint.walk!;
    // Every folder that this run walks counts as 1 read before any of them fails (review M1).
    tally.read('folder', walk.order.length - walk.index);
    while (walk.index < walk.order.length) {
      o.signal.throwIfAborted();
      const folder = walk.order[walk.index]!;
      const box: IcloudMailbox = { ...folder, messageCount: 0, unseenCount: 0 };
      const pageKey = pageKeyOf(checkpoint);
      // `before` + 1 lists the messages at the boundary instant again; those already read are skipped. A folder whose
      // list iCloud refuses is set aside, and the walk goes to the next folder (D7).
      const listed = await readEach(
        [box],
        (b) =>
          this.guarded('folder', b.name, undefined, () =>
            o.client.list(b, {
              since: checkpoint.lower,
              before: walk.before === null ? null : walk.before + 1,
              limit: ICLOUD_MAIL_PAGE,
            }),
          ),
        { tally, pacer: GUARD_PACER, signal: o.signal, pageKey },
      );
      const page = listed.results[0]?.value ?? [];
      const boundary = new Set(walk.boundary);
      const fresh = page.filter((item) => !boundary.has(item.identifier));
      const { mutations, setAside } = await this.pageMutations(folder, fresh, aside, tally, pageKey);
      setAside.push(...listed.setAside);
      const last = page[page.length - 1];
      if (page.length < ICLOUD_MAIL_PAGE || fresh.length === 0 || !last) {
        walk.index += 1;
        walk.before = null;
        walk.boundary = [];
      } else {
        walk.before = last.receivedAt;
        walk.boundary = page.filter((item) => item.receivedAt === last.receivedAt).map((item) => item.identifier);
      }
      const done = walk.index >= walk.order.length;
      if (done) checkpoint = { ...checkpoint, phase: 'done', folders: walk.points, walk: null };
      yield emit(mutations, done, { setAside });
      if (done) return;
    }
    checkpoint = { ...checkpoint, phase: 'done', folders: walk.points, walk: null };
    yield emit([], true);
  }

  /**
   * Runs 1 read of an item, and gives each of its item failures the item's own kind and key: a `SourceItemError` of
   * the client (which knows no message key), and a 5xx after the session's retries. Every other error passes through.
   */
  private async guarded<T>(
    kind: 'message' | 'folder',
    key: string,
    containerKey: string | undefined,
    read: () => Promise<T>,
  ): Promise<T> {
    try {
      return await read();
    } catch (error) {
      const code =
        error instanceof SourceItemError ? error.code : icloudServerFailed(error) ? UNAVAILABLE[kind] : undefined;
      if (code === undefined) throw error;
      throw new SourceItemError(code, kind, key, containerKey);
    }
  }

  /**
   * The mutations of 1 listing page. A held message with the same flags is not read; a held message whose flags
   * changed is stored again with its flags. A set-aside message in `skip` is not read: the retry reads it when it is due
   * (review S8). Each other new message is read through the item guard: a message that fails twice is set aside, and
   * the others are stored. Every message of the page counts as 1 read first (review M1).
   */
  private async pageMutations(
    folder: { name: string; uidValidity: number },
    items: IcloudMailItem[],
    skip: ReadonlySet<string>,
    tally: ItemFaultTally,
    pageKey: string,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[]; read: string[] }> {
    const o = this.o;
    const keyOf = (item: IcloudMailItem) => icloudMailKey(folder.name, folder.uidValidity, item.uid);
    const held = o.ports.heldFlags(items.map(keyOf));
    const mutations: SourceMutation[] = [];
    const unread: IcloudMailItem[] = [];
    for (const item of items) {
      const key = keyOf(item);
      const heldFlags = held.get(key);
      if (heldFlags === undefined) {
        if (!skip.has(key)) unread.push(item);
        continue;
      }
      if (heldFlags === item.flags) continue;
      const stored = o.ports.stored(key);
      if (stored)
        mutations.push({
          type: 'upsert',
          payload: {
            ...stored,
            flags: item.flags,
            read: (item.flags & SEEN) !== 0,
            flagged: (item.flags & FLAGGED) !== 0,
          },
        });
    }
    tally.read('message', items.length);
    const read = await this.readThreads(folder, unread, tally, pageKey);
    tally.check();
    mutations.push(...read.mutations);
    return { mutations, setAside: read.setAside, read: unread.map(keyOf) };
  }

  /**
   * The new messages of 1 folder, thread by thread. Each thread is read once through the item guard (review S3): a
   * thread that iCloud refuses or does not give sets every message of it aside with that 1 failure, so 1 dead thread of
   * many messages counts as 1 failure. Each message of a thread that iCloud gives is then read through the guard. The
   * caller counts the messages as reads.
   */
  private async readThreads(
    folder: { name: string; uidValidity: number },
    items: readonly IcloudMailItem[],
    tally: ItemFaultTally,
    pageKey: string,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[] }> {
    const o = this.o;
    const keyOf = (item: IcloudMailItem) => icloudMailKey(folder.name, folder.uidValidity, item.uid);
    const guard = { tally, pacer: GUARD_PACER, signal: o.signal, pageKey };
    const threads = new Map<string, IcloudMailItem[]>();
    for (const item of items) threads.set(item.threadId, [...(threads.get(item.threadId) ?? []), item]);
    const mutations: SourceMutation[] = [];
    const setAside: SetAsideItem[] = [];
    for (const group of threads.values()) {
      const first = group[0]!;
      const thread = await readEach(
        [first],
        (item) => this.guarded('message', keyOf(item), folder.name, () => o.client.thread(folder.name, item.threadId)),
        guard,
      );
      const value = thread.results[0]?.value;
      if (!value) {
        const code = thread.setAside[0]!.code;
        for (const item of group) setAside.push({ kind: 'message', key: keyOf(item), containerKey: folder.name, code });
        continue;
      }
      const read = await readEach(group, (item) => this.readMessage(folder, item, value), guard);
      for (const result of read.results) if (result.value) mutations.push(result.value);
      setAside.push(...read.setAside);
    }
    return { mutations, setAside };
  }

  /**
   * 1 new message of a thread that iCloud gave: its metadata from the thread, then its header block and text parts. A
   * message that the thread read gives in another form fails with `apple-mail-message-unreadable`. A message that the
   * thread read does not give is read by its UID. When iCloud refuses that read too, the message fails with
   * `apple-mail-message-missing`: the guard sets it aside, and the retry reads it again by its UID. The retry takes it
   * off the list when the folder no longer holds it. So the walk never moves past a listed message in silence.
   */
  private readMessage(
    folder: { name: string; uidValidity: number },
    item: IcloudMailItem,
    thread: IcloudMailThread,
  ): Promise<SourceMutation> {
    const key = icloudMailKey(folder.name, folder.uidValidity, item.uid);
    return this.guarded('message', key, folder.name, async () => {
      // This message, or a message with no usable UID that may be this one, has another form.
      if (thread.bad.includes(String(item.uid)))
        throw new SourceItemError(MESSAGE_UNREADABLE, 'message', key, folder.name);
      let meta = thread.messages.find((m) => m.uid === item.uid);
      if (!meta && thread.bad.includes(null))
        throw new SourceItemError(MESSAGE_UNREADABLE, 'message', key, folder.name);
      // The thread read gives no metadata for some folders and messages (Drafts on the real service, 2026-12-06; 3 of 5
      // sampled messages, 2026-12-09): the header block gives it.
      meta ??= await this.metaFromHeader(folder.name, key, item);
      return { type: 'upsert', payload: await this.payload(folder, item, meta) };
    });
  }

  /**
   * Reads the due set-aside items again with the retry unit of D6: a folder by its list (the first page of the window;
   * the next walk reads the rest), then a message by its UID. A pass gives its mutations and a `restored` entry. A
   * failure sets the item aside again, which moves its next try. A folder that the account no longer has, and a message
   * that the folder no longer holds or that Brief now holds, leave the list unread: absence is never evidence, so the
   * retry deletes nothing. A message that its folder's page read is not read again.
   */
  private async retry(
    due: ReadonlyArray<SetAsideItem>,
    aside: ReadonlySet<string>,
    tally: ItemFaultTally,
    pageKey: string,
  ): Promise<{
    mutations: SourceMutation[];
    setAside: SetAsideItem[];
    restored: Array<{ kind: SetAsideKind; key: string }>;
  }> {
    const o = this.o;
    const boxes = new Map(
      (await o.client.mailboxes()).filter((b) => !SKIPPED.has(b.name.toLowerCase())).map((b) => [b.name, b]),
    );
    const guard = { tally, pacer: GUARD_PACER, signal: o.signal, pageKey };
    const mutations: SourceMutation[] = [];
    const setAside: SetAsideItem[] = [];
    const restored: Array<{ kind: SetAsideKind; key: string }> = [];

    const folders = due.filter((item) => item.kind === 'folder');
    tally.read('folder', folders.length);
    const lower = this.now() - o.days * DAY;
    const lists = await readEach(
      folders,
      async (entry) => {
        const box = boxes.get(entry.key);
        if (!box) return null;
        const page = await this.guarded('folder', box.name, undefined, () =>
          o.client.list(box, { since: lower, before: null, limit: ICLOUD_MAIL_PAGE }),
        );
        return { box, page };
      },
      guard,
    );
    tally.check();
    setAside.push(...lists.setAside);
    const messages = due.filter((item) => item.kind === 'message');
    // A due message is read in its due folder's page; a set-aside message that is not due waits there too.
    const dueKeys = new Set(messages.map((item) => item.key));
    const waiting = new Set([...aside].filter((key) => !dueKeys.has(key)));
    /** The message keys that a folder's page read: stored, or set aside again. */
    const done = new Set<string>();
    for (const { item: entry, value } of lists.results) {
      restored.push({ kind: entry.kind, key: entry.key });
      if (!value) continue;
      const folder = { name: value.box.name, uidValidity: value.box.uidValidity };
      const page = await this.pageMutations(folder, value.page, waiting, tally, pageKey);
      mutations.push(...page.mutations);
      setAside.push(...page.setAside);
      for (const key of page.read) done.add(key);
    }

    const held = o.ports.heldFlags(messages.map((item) => item.key));
    // A message that a folder's page stored leaves the list; one that it set aside again keeps its new entry.
    const again = new Set(setAside.map((item) => item.key));
    for (const entry of messages)
      if (done.has(entry.key) && !again.has(entry.key)) restored.push({ kind: entry.kind, key: entry.key });
    const unread = messages.filter((entry) => !done.has(entry.key));
    tally.read('message', unread.length);
    // Each due message is found by its UID; a message that the folder no longer holds, or that Brief now holds,
    // leaves the list unread.
    const located = await readEach(
      unread,
      async (entry) => {
        const at = parseMailKey(entry.key);
        const box = at ? boxes.get(at.folder) : undefined;
        if (!at || !box || box.uidValidity !== at.uidValidity || held.has(entry.key)) return null;
        const listed = await this.guarded('message', entry.key, box.name, () => o.client.listUids(box, [at.uid]));
        const item = listed.find((m) => m.uid === at.uid);
        return item ? { box, item } : null;
      },
      guard,
    );
    tally.check();
    setAside.push(...located.setAside);
    const byFolder = new Map<string, { box: IcloudMailbox; items: IcloudMailItem[]; keys: string[] }>();
    for (const { item: entry, value } of located.results) {
      if (!value) {
        restored.push({ kind: entry.kind, key: entry.key });
        continue;
      }
      const group = byFolder.get(value.box.name) ?? { box: value.box, items: [], keys: [] };
      group.items.push(value.item);
      group.keys.push(entry.key);
      byFolder.set(value.box.name, group);
    }
    for (const { box, items, keys } of byFolder.values()) {
      const read = await this.readThreads({ name: box.name, uidValidity: box.uidValidity }, items, tally, pageKey);
      tally.check();
      mutations.push(...read.mutations);
      setAside.push(...read.setAside);
      const failed = new Set(read.setAside.map((item) => item.key));
      for (const key of keys) if (!failed.has(key)) restored.push({ kind: 'message', key });
    }
    return { mutations, setAside, restored };
  }

  /**
   * A message's metadata from its header block, with its text part found by section number. When iCloud refuses the
   * read, or its answer has another form, the message fails with `apple-mail-message-missing`.
   */
  private async metaFromHeader(folder: string, key: string, item: IcloudMailItem): Promise<IcloudMailMeta> {
    let content;
    try {
      content = await this.o.client.content(folder, item.uid, ['1']);
    } catch (error) {
      if (error instanceof SourceItemError && error.code === MESSAGE_UNREADABLE)
        throw new SourceItemError(MESSAGE_MISSING, 'message', key, folder);
      throw error;
    }
    const headers = parseHeaderBlock(content.header);
    const value = (name: string) => decodeHeaderValue(headers.find((h) => h.name.toLowerCase() === name)?.value ?? '');
    const type = (headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? 'text/plain').toLowerCase();
    const part = (partId: string, contentType: string) => ({
      partId,
      contentType,
      params: null,
      encoding: null,
      size: 0,
      isAttach: false,
      disposition: null,
      fileName: null,
      contentId: null,
    });
    // The text parts by their usual section numbers: a single text part is 1; an alternative is 1 (text) and 2 (HTML);
    // a mixed message holds its alternative as section 1. Without the thread read, attachments are not known.
    const single = /^text\/(html|plain)/.exec(type)?.[1];
    const parts = single
      ? [part('1', `text/${single}`)]
      : type.startsWith('multipart/alternative')
        ? [part('1', 'text/plain'), part('2', 'text/html')]
        : type.startsWith('multipart/')
          ? [part('1.1', 'text/plain'), part('1.2', 'text/html')]
          : [];
    return {
      uid: item.uid,
      folder,
      subject: value('subject'),
      from: value('from') ? [value('from')] : [],
      to: value('to') ? [value('to')] : [],
      cc: value('cc') ? [value('cc')] : [],
      bcc: value('bcc') ? [value('bcc')] : [],
      sentAt: Date.parse(value('date')) || null,
      receivedAt: item.receivedAt,
      flags: [],
      messageId: value('message-id') || null,
      parts,
    };
  }

  private async payload(
    box: { name: string; uidValidity: number },
    item: IcloudMailItem,
    meta: IcloudMailMeta,
  ): Promise<Payload> {
    const o = this.o;
    const folder = box.name;
    const key = icloudMailKey(box.name, box.uidValidity, item.uid);
    const texts = meta.parts.filter((p) => !p.isAttach && /^text\/(html|plain)$/.test(p.contentType));
    const html = texts.find((p) => p.contentType === 'text/html');
    const text = texts.find((p) => p.contentType === 'text/plain');
    const content = await o.client.content(
      folder,
      item.uid,
      [html, text].flatMap((p) => (p ? [p.partId] : [])),
    );
    const headers = parseHeaderBlock(content.header);
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value;
    // The HTML part when it holds text, else the plain text part.
    const htmlBody = html ? (content.parts[html.partId] ?? '') : '';
    const textBody = text ? (content.parts[text.partId] ?? '') : '';
    const bodyFormat: Payload['bodyFormat'] = htmlBody.trim() ? 'html' : 'text';
    const body = bodyFormat === 'html' ? htmlBody : textBody;
    const bodyPart = html ?? text;
    const people = participants(meta);
    const rfcMessageId = header('message-id') ?? meta.messageId;
    const preview = (bodyFormat === 'html' ? plain(body) : body.replace(/\s+/g, ' ').trim()).slice(0, 280);
    return {
      source: 'apple-mail',
      nativeKey: key,
      messageId: key,
      sourceMessageId: String(item.uid),
      storeKey: o.epoch,
      mailboxKey: icloudMailboxKey(o.accountKey, folder),
      rfcMessageId: rfcMessageId ?? null,
      threadId: item.threadId,
      sentAt: meta.sentAt ?? (header('date') ? Date.parse(header('date')!) || null : null),
      receivedAt: item.receivedAt,
      timestamp: item.receivedAt,
      title: meta.subject || null,
      preview,
      participants: people,
      context: classifyParticipants(
        people.map((p) => p.value),
        { account: null, addresses: o.ownAddresses ?? [], personal: [...(o.personalAddresses ?? []), o.accountKey] },
        o.workDomains,
      ),
      body,
      bodyFormat,
      bodyStatus: !bodyPart ? 'source-empty' : body.length > 0 ? 'ok' : 'source-empty',
      headers,
      attachments: meta.parts
        .filter((p) => p.isAttach)
        .map((p) => ({
          partKey: p.partId,
          filename: p.fileName ?? '',
          mimeType: p.contentType,
          disposition: p.disposition?.toLowerCase() ?? null,
          contentId: p.contentId,
          size: icloudPartFileSize(p),
          bodyFormat: null,
          charset: charsetOf(p.params),
          locator: null,
        })),
      attachmentCoverage: meta.parts.length > 0 || !item.hasAttachment ? 'complete' : 'unknown',
      flags: item.flags,
      read: (item.flags & SEEN) !== 0,
      flagged: (item.flags & FLAGGED) !== 0,
      deepLink: ICLOUD_MAIL_LINK,
    };
  }
}
