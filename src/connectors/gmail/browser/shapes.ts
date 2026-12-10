/**
 * The response shapes that the Gmail browser client validates before it uses a response (add-browser-session-sources
 * D7). A response of another form throws `BrowserNeedsUpdateError`, so nothing from it is stored and a short or
 * malformed read never counts as evidence of deletion.
 *
 * The shapes are the real web app's (seen on a real account on 2026-12-06): the sync calls send and answer JSON
 * arrays whose fields have fixed positions (protobuf JSON). Compose uses Gmail's own form (`composeForm.ts`) and
 * reads drafts through the same list, detail and raw reads.
 */
import { z } from 'zod';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import { parseItems } from '../../../shared/node/browser-session/shape';
import { entryDigest } from '../../shared/itemGuard';

const GMAIL_ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** The page globals that the client reads: the `ik` key of the raw download and the signed-in address. */
export const gmailGlobalsShape = z.object({
  ik: z.string().regex(/^[A-Za-z0-9_-]{4,32}$/),
  email: z.string().regex(/^[^\s@]+@[^\s@]+$/),
});

export const gmailMessageMetaShape = z.object({
  id: GMAIL_ID,
  threadId: GMAIL_ID,
  labelIds: z.array(z.string().max(256)).max(500),
  internalDate: z.string().regex(/^-?\d{1,16}$/),
  snippet: z.string().max(10_000).optional(),
  messageIdHeader: z.string().max(998).nullable().optional(),
});
export type GmailMessageMeta = z.infer<typeof gmailMessageMetaShape>;

/**
 * The positions of the fields that the read client uses in the sync calls' arrays (real web app, 2026-12-06).
 *
 * List call (`/sync/u/<n>/i/bv`). Request: `[[…], null, […]]`, where `[0][1]` is the page size, `[0][3]` the search,
 * `[0][9]` the page number and `[0][15][13]` the cursor of the `sections` form. The answer has 1 of 2 forms, by
 * account (seen on 2 accounts of 1 profile on 2026-12-06):
 *
 * - `top`: `[2]` is the thread list (null for no thread). A page starts at page number × page size.
 * - `sections`: `[2]` is null and `[19][0]` is `[2, thread list or null, next-page flag (0 or 1), …]`. The server
 *   keeps its own page size (50) and pages only with the cursor at `[13][8]` of the previous answer, sent with the
 *   next page number. Without the cursor, every page number gives the first page again.
 *
 * Each thread list entry is `[thread, …]`. A thread has its sync id at `[3]`, its messages at `[4]` and its hex id at
 * `[19]`. A message has its sync id at `[0]`, the receive time in ms at `[6]`, the snippet at `[9]`, the labels at
 * `[10]` and the hex id at `[55]`. Both forms use the same thread and message fields.
 *
 * Detail call (`/sync/u/<n>/i/fd`). Request: `[[[thread sync id, 1, null, null, 1], …], 2]`. Answer: `[1]` is the
 * thread list, each `[sync id, [info, [message, …]], …]`. A message there has its sync id at `[0]`, the receive time
 * at `[2]`, the labels at `[3]` and the hex id at `[27]`.
 */
export const GMAIL_SYNC = Object.freeze({
  list: { pageSize: [0, 1], query: [0, 3], page: [0, 9], cursor: [0, 15, 13] },
  /** The page size that the client asks for. */
  pageSize: 50,
});

const SYNC_THREAD_ID = /^thread-[a-z]:r?-?\d{1,24}$/;
const SYNC_MESSAGE_ID = /^msg-[a-z]:r?-?\d{1,24}$/;
const HEX_ID = /^[0-9a-f]{1,16}$/;
const SYNC_LABEL = /^\^[\w-]{1,64}$/;

/** The Gmail API label of each sync label that has one. Other sync labels (`^all`, `^io_unim`, …) have none. */
export const SYNC_LABELS: Readonly<Record<string, string>> = Object.freeze({
  '^i': 'INBOX',
  '^u': 'UNREAD',
  '^t': 'STARRED',
  '^f': 'SENT',
  '^r': 'DRAFT',
  '^s': 'SPAM',
  '^k': 'TRASH',
  '^b': 'CHAT',
  '^io_im': 'IMPORTANT',
  '^smartlabel_personal': 'CATEGORY_PERSONAL',
  '^smartlabel_social': 'CATEGORY_SOCIAL',
  '^smartlabel_promo': 'CATEGORY_PROMOTIONS',
  '^smartlabel_notification': 'CATEGORY_UPDATES',
  '^smartlabel_group': 'CATEGORY_FORUMS',
});

/** The Gmail API labels of a message's sync labels. A label without `^` is a user label and stays as it is. */
export function gmailLabelIds(syncLabels: readonly string[]): string[] {
  const out = new Set<string>();
  for (const label of syncLabels) {
    if (!SYNC_LABEL.test(label)) {
      out.add(label);
      continue;
    }
    const api = SYNC_LABELS[label];
    if (api) out.add(api);
  }
  return [...out];
}

/** The hex id of a sync id of the `f` kind (`msg-f:<decimal>`, `thread-f:<decimal>`), or null. */
export function hexOfSyncId(syncId: string): string | null {
  const m = /^(?:msg|thread)-f:(\d{1,24})$/.exec(syncId);
  if (!m) return null;
  const hex = BigInt(m[1]!).toString(16);
  return HEX_ID.test(hex) ? hex : null;
}

/** The sync thread id of the thread whose first message has this hex id (`thread-f:<decimal>`), or null. */
export function syncThreadIdOfHex(hex: string): string | null {
  return HEX_ID.test(hex) ? `thread-f:${BigInt(`0x${hex}`).toString(10)}` : null;
}

const at = (value: unknown, ...path: number[]): unknown =>
  path.reduce<unknown>((v, k) => (Array.isArray(v) ? v[k] : undefined), value);

const labelList = z.array(z.string().max(256)).max(500);
const syncMessageShape = z.object({
  syncId: z.string().regex(SYNC_MESSAGE_ID),
  id: z.string().regex(HEX_ID),
  internalDate: z.number().int().nonnegative(),
  labels: labelList,
  snippet: z.string().max(10_000).nullable(),
});

type SyncMessagePositions = { id: number; date: number; labels: number; hex: number; snippet?: number };
type SyncMessage = z.infer<typeof syncMessageShape>;

/** The fields of 1 message of a sync answer, or null when the message has another form. */
function readSyncMessage(value: unknown, pos: SyncMessagePositions): SyncMessage | null {
  const syncId = at(value, pos.id);
  const hex = at(value, pos.hex);
  const parsed = syncMessageShape.safeParse({
    syncId,
    // A message of the `f` kind gives its hex id by its sync id too: the 2 must agree.
    id: typeof hex === 'string' ? hex : typeof syncId === 'string' ? hexOfSyncId(syncId) : null,
    internalDate: at(value, pos.date),
    labels: at(value, pos.labels) ?? [],
    snippet: pos.snippet === undefined ? null : (at(value, pos.snippet) ?? null),
  });
  if (!parsed.success) return null;
  const derived = hexOfSyncId(parsed.data.syncId);
  if (derived !== null && derived !== parsed.data.id) return null;
  return parsed.data;
}

function syncMessage(value: unknown, pos: SyncMessagePositions, where: string): SyncMessage {
  const parsed = readSyncMessage(value, pos);
  if (parsed === null) throw new BrowserNeedsUpdateError(where);
  return parsed;
}

/** The hex id of a message entry, read without its other fields, or null. */
function messageKey(value: unknown, pos: SyncMessagePositions): string | null {
  const hex = at(value, pos.hex);
  if (typeof hex === 'string' && HEX_ID.test(hex)) return hex;
  const syncId = at(value, pos.id);
  return typeof syncId === 'string' ? hexOfSyncId(syncId) : null;
}

export interface GmailSyncThread {
  /** The thread's sync id, as the detail call takes it. */
  syncId: string;
  messages: GmailMessageMeta[];
}

const toMeta = (threadId: string, m: ReturnType<typeof syncMessage>): GmailMessageMeta => ({
  id: m.id,
  threadId,
  labelIds: gmailLabelIds(m.labels),
  internalDate: String(m.internalDate),
  ...(m.snippet !== null ? { snippet: m.snippet } : {}),
});

/** One page of a list answer (`bv`) in either form (`GMAIL_SYNC`). */
export interface GmailSyncListPage {
  /** `top`: the threads at `[2]`, paged by page number. `sections`: the threads in `[19]`, paged by a cursor. */
  form: 'top' | 'sections';
  threads: GmailSyncThread[];
  /** `sections` only: whether a next page follows. The `top` form has no flag: a full page means that one can follow. */
  more: boolean;
  /** `sections` only: the cursor that the next page's request takes. */
  cursor: string | null;
}

const MAX_CURSOR = 2_048;
const ANY_SYNC_ID = /^(?:thread|msg)-[a-z]:/;
/** The most values that the scan of an empty answer visits. A larger answer is not an empty page. */
const MAX_SCAN_NODES = 50_000;

/** Whether a value holds a thread or message sync id anywhere. Throws past `MAX_SCAN_NODES` values. */
function holdsSyncId(value: unknown, where: string): boolean {
  const stack: unknown[] = [value];
  let visited = 0;
  while (stack.length > 0) {
    if (++visited > MAX_SCAN_NODES) throw new BrowserNeedsUpdateError(where);
    const v = stack.pop();
    if (typeof v === 'string') {
      if (ANY_SYNC_ID.test(v)) return true;
    } else if (Array.isArray(v)) for (const item of v as unknown[]) stack.push(item);
    else if (v !== null && typeof v === 'object') for (const item of Object.values(v)) stack.push(item);
  }
  return false;
}

/**
 * The thread entries of a list answer, its form and, for the `sections` form, the next-page flag and the cursor.
 * Throws `BrowserNeedsUpdateError` for another form.
 *
 * An answer with null at `[2]` and no `[19]` is the recorded empty `top` page ("null for no thread", 2026-12-06). The
 * recorded answers give no other field that marks it. So the client reads it as the end of the list only when it
 * cannot be a list in another place: it holds no thread or message sync id anywhere (`holdsSyncId`). An answer of a
 * third form that holds threads elsewhere then stops the read with `BrowserNeedsUpdateError`, and is never "done".
 */
function syncListEntries(
  value: unknown[],
  where: string,
): { form: GmailSyncListPage['form']; entries: unknown[]; more: boolean; cursor: string | null } {
  const top = value[2];
  if (top !== null && top !== undefined) {
    if (!Array.isArray(top)) throw new BrowserNeedsUpdateError(where);
    return { form: 'top', entries: top, more: false, cursor: null };
  }
  const sections = value[19];
  if (sections === null || sections === undefined) {
    if (holdsSyncId(value, where)) throw new BrowserNeedsUpdateError(where);
    return { form: 'top', entries: [], more: false, cursor: null };
  }
  if (!Array.isArray(sections) || sections.length > 10) throw new BrowserNeedsUpdateError(where);
  const section: unknown = sections[0];
  if (!Array.isArray(section)) throw new BrowserNeedsUpdateError(where);
  const entries: unknown = section[1] ?? [];
  const flag: unknown = section[2];
  const cursor = at(value, 13, 8) ?? null;
  if (
    !Array.isArray(entries) ||
    (flag !== 0 && flag !== 1 && flag !== null && flag !== undefined) ||
    (cursor !== null && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > MAX_CURSOR))
  )
    throw new BrowserNeedsUpdateError(where);
  return { form: 'sections', entries, more: flag === 1, cursor };
}

/**
 * One page of a list answer (`bv`). The real web app answers in 2 forms, by account (seen on 2 accounts of 1 profile
 * on 2026-12-06, `GMAIL_SYNC`). Throws `BrowserNeedsUpdateError('gmail.list')` for another form.
 *
 * `cursorSent`: the request carried the cursor of a `sections` answer. The form depends on the account, and a
 * `sections` page always answers with `[19]`. So a `top` answer to such a request, also an empty one, is a form that
 * the client does not know, and throws.
 */
export function parseSyncListPage(value: unknown, o: { cursorSent?: boolean } = {}): GmailSyncListPage {
  const { bad, size: _size, ...page } = parseSyncListItems(value, o);
  if (bad.length > 0) throw new BrowserNeedsUpdateError('gmail.list');
  return page;
}

/** The threads of a list answer (`bv`). Throws `BrowserNeedsUpdateError('gmail.list')` for another form. */
export function parseSyncThreadList(value: unknown): GmailSyncThread[] {
  return parseSyncListPage(value).threads;
}

/** A list page whose thread and message entries are checked 1 by 1 (make-source-imports-resilient D2). */
export interface GmailSyncListItems extends GmailSyncListPage {
  /** The thread entries of the answer, good and bad: a full page has `size` equal to the page size. */
  size: number;
  /**
   * The entries of another form. A message entry gives the hex id of its message, or null. A thread entry gives the
   * hex id of its thread, or null (review M3): the thread's messages are not listed, so the caller reads the whole
   * thread again by its id. An entry with no id gives `digest`, a digest of its stable fields (`listEntryDigest`).
   */
  bad: Array<
    | { kind: 'message' | 'thread'; key: string; digest?: undefined }
    | { kind: 'message' | 'thread'; key: null; digest: string }
  >;
}

const LIST_MESSAGE: SyncMessagePositions = { id: 0, date: 6, snippet: 9, labels: 10, hex: 55 };

/** A thread entry of a list answer: `[thread, …]`, the thread with its sync id at `[3]` and its messages at `[4]`. */
const listThreadShape = z.unknown().transform((entry, ctx) => {
  const thread = at(entry, 0);
  const syncId = at(thread, 3);
  const messages = at(thread, 4);
  if (typeof syncId !== 'string' || !SYNC_THREAD_ID.test(syncId) || !Array.isArray(messages) || messages.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'thread' });
    return z.NEVER;
  }
  return { syncId, messages: messages as unknown[], hex: at(thread, 19) };
});

const listMessageShape = z.unknown().transform((value, ctx) => {
  const parsed = readSyncMessage(value, LIST_MESSAGE);
  if (parsed === null) {
    ctx.addIssue({ code: 'custom', message: 'message' });
    return z.NEVER;
  }
  return parsed;
});

/** A message entry of a list answer without its labels, which change between reads (a read mark, a star). */
function withoutLabels(message: unknown): unknown {
  return Array.isArray(message) ? message.map((v: unknown, i) => (i === LIST_MESSAGE.labels ? null : v)) : message;
}

/**
 * A digest of the stable fields of a list entry with no id (review S5): the entry without the labels of its messages.
 * The same entry gives the same digest at each read, wherever its page and its place are.
 */
export function listEntryDigest(kind: 'message' | 'thread', entry: unknown): string {
  if (kind === 'message') return entryDigest(withoutLabels(entry));
  const thread = at(entry, 0);
  if (!Array.isArray(entry) || !Array.isArray(thread)) return entryDigest(entry);
  const messages: unknown = thread[4];
  const stable = thread.map((v: unknown, i) => (i === 4 && Array.isArray(messages) ? messages.map(withoutLabels) : v));
  return entryDigest([stable, ...(entry as unknown[]).slice(1)]);
}

/**
 * The hex id of a thread entry: its own field, else the id that its `f` sync id gives, else null. The id of its first
 * listed message is no thread id: the list can leave out older messages of the thread.
 */
function listThreadKey(entry: unknown): string | null {
  const hex = at(entry, 0, 19);
  if (typeof hex === 'string' && HEX_ID.test(hex)) return hex;
  const syncId = at(entry, 0, 3);
  return typeof syncId === 'string' ? hexOfSyncId(syncId) : null;
}

/**
 * One page of a list answer (`bv`), with its thread and message entries checked 1 by 1. The frame of the answer is
 * checked as `parseSyncListPage` checks it, and throws `BrowserNeedsUpdateError('gmail.list')` for another form. A
 * thread or message entry of another form does not throw: it is in `bad`. The caller sets a bad message aside, and a
 * bad thread aside as a thread.
 */
export function parseSyncListItems(value: unknown, o: { cursorSent?: boolean } = {}): GmailSyncListItems {
  const where = 'gmail.list';
  if (!Array.isArray(value) || value.length < 3) throw new BrowserNeedsUpdateError(where);
  const { form, entries, more, cursor } = syncListEntries(value, where);
  if (o.cursorSent === true && form !== 'sections') throw new BrowserNeedsUpdateError(where);
  const list = parseItems(
    { frame: z.array(z.unknown()).max(500), items: (all) => all, item: listThreadShape, key: listThreadKey },
    entries,
    where,
  );
  const badEntry = (kind: 'message' | 'thread', key: string | null, raw: unknown): GmailSyncListItems['bad'][number] =>
    key === null ? { kind, key, digest: listEntryDigest(kind, raw) } : { kind, key };
  const bad: GmailSyncListItems['bad'] = list.bad.map(({ index, key }) => badEntry('thread', key, entries[index]));
  const threads: GmailSyncThread[] = [];
  for (const thread of list.items) {
    const messages = parseItems(
      {
        frame: z.array(z.unknown()),
        items: (all) => all,
        item: listMessageShape,
        key: (raw) => messageKey(raw, LIST_MESSAGE),
      },
      thread.messages,
      where,
    );
    bad.push(...messages.bad.map(({ index, key }) => badEntry('message', key, thread.messages[index])));
    const first = messages.items[0];
    // A thread whose every message is bad gives no message.
    if (first === undefined) continue;
    // The thread's hex id: its own field, else the id of its first message, as the Gmail API names a thread.
    const hex = thread.hex;
    const threadId = typeof hex === 'string' && HEX_ID.test(hex) ? hex : (hexOfSyncId(thread.syncId) ?? first.id);
    threads.push({ syncId: thread.syncId, messages: messages.items.map((m) => toMeta(threadId, m)) });
  }
  return { form, threads, more, cursor, size: entries.length, bad };
}

/** The threads of a detail answer (`fd`), each with its messages. `threadIdOf` names each thread's hex id. */
export function parseSyncThreadDetails(
  value: unknown,
  threadIdOf: (syncId: string) => string | null,
): GmailSyncThread[] {
  const where = 'gmail.detail';
  if (!Array.isArray(value) || value.length < 2) throw new BrowserNeedsUpdateError(where);
  const list = value[1];
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list) || list.length > 500) throw new BrowserNeedsUpdateError(where);
  return list.map((entry) => {
    const syncId = at(entry, 0);
    const messages = at(entry, 1, 1);
    if (typeof syncId !== 'string' || !SYNC_THREAD_ID.test(syncId) || !Array.isArray(messages))
      throw new BrowserNeedsUpdateError(where);
    const parsed = messages.map((m) => syncMessage(m, { id: 0, date: 2, labels: 3, hex: 27 }, where));
    const threadId = threadIdOf(syncId) ?? hexOfSyncId(syncId) ?? parsed[0]?.id;
    if (!threadId) return { syncId, messages: [] };
    return { syncId, messages: parsed.map((m) => toMeta(threadId, m)) };
  });
}
