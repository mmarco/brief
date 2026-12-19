import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize.js';
/**
 * The reader utilityProcess's protocol (move-list-reads-off-main): the
 * window's Content and Contacts reads, answered off the main process, whose
 * thread also runs the window.
 *
 *   main handler ── validate ── ReaderClient.read(name, ...args)
 *                                   │  {id, type:'read', name, args}
 *                                   ▼
 *   reader-worker ── READS[name](readOnlyDb, ...args) ── {id, type:'result', value}
 *                                                     or {id, type:'error', code}
 *
 * READS is the whole surface, composed from the db domains' own tables
 * (refactoring-roadmap-2026-10 D11, src/db/readerReads.ts): each entry is a
 * `src/db` read tagged with its priority, so its argument and result types are
 * the IPC contract's, and adding a read edits only its domain's table. The
 * reader's connection is read-only, so nothing here can write.
 */
import type { Db } from '../../db/index';
import { composeReads, type ReadPriority, type ReaderReads } from '../../db/readerReads';
import { launchReads } from '../../db/launchLocation';
import { inboxReads } from '../../db/inbox/inboxReads';
import { priorityReads } from '../../db/inbox/priorityReads';
import { chatReads } from '../../db/chat/chatReads';
import { contentReads } from '../../db/contentReads';
import { knowledgeReads } from '../../db/knowledge/knowledgeReaderCatalog';
import { contactReads } from '../../db/contacts/contactReads';
import { askScopeReads } from '../../db/ask/askScopeReads';
import { askThreadReads } from '../../db/ask/askThreadReads';
import { askViewReads } from '../../db/ask/askViewReads';
import { slackReads } from '../../db/slack/slackReads';
import { emailComposeReads } from '../../db/email-compose/emailComposeReads';
import { starReads } from '../../db/stars/starReads';

/** Every reader read; a name in two tables fails the typecheck here and throws at load. */
export const READS = composeReads(
  inboxReads,
  priorityReads,
  chatReads,
  contentReads,
  knowledgeReads,
  contactReads,
  askScopeReads,
  askThreadReads,
  askViewReads,
  slackReads,
  emailComposeReads,
  starReads,
  launchReads,
);

export type ReadName = keyof typeof READS;

/**
 * Which reads go first (refactoring-roadmap-2026-10 D5, src/main/workers/readerQueue.ts),
 * derived from each read's tag in its domain's table: a `page` before a
 * `count`; a count that has waited COUNT_AGING_MS (2 s) goes among the pages.
 */
export const READ_PRIORITY = Object.fromEntries(
  Object.entries(READS as ReaderReads).map(([name, read]) => [name, read.priority]),
) as Record<ReadName, ReadPriority>;
type Tail<F> = F extends (db: Db, ...args: infer A) => unknown ? A : never;
export type ReadArgs<K extends ReadName> = Tail<(typeof READS)[K]>;
export type ReadResult<K extends ReadName> = ReturnType<(typeof READS)[K]>;

export type ReaderRequest = {
  id: number;
  type: 'read';
  name: ReadName;
  args: unknown[];
  automaticDownloads?: import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides;
};
export type ReaderReply = { id: number; type: 'result'; value: unknown } | { id: number; type: 'error'; code: string };

/** What main's handlers ask: one read, answered by the reader process (or in-process in tests). */
export interface ReaderPort {
  read<K extends ReadName>(name: K, ...args: ReadArgs<K>): Promise<ReadResult<K>>;
}

/**
 * A code the window may see. A `src/db` refusal is already a code
 * (`invalid-cursor`, `source-registry-inconsistent`); anything else, which
 * could carry record text, becomes `reader-unavailable`.
 */
export function readErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9-]{2,63}$/.test(message) ? message : 'reader-unavailable';
}

/**
 * Run `read` inside one read transaction, so every statement it makes sees the
 * same committed state. Main commits Contact decisions and the backfill
 * worker commits imports while the reader works; without this a reply could
 * pair a page from before a split with counts from after it.
 */
export function readConsistently<T>(db: Db, read: () => T): T {
  return db.transaction(read).deferred();
}

/**
 * A read taking longer than this is logged (hot-read-probe-and-slow-read-log
 * D2): the same line the IPC registry draws, where a page turn becomes
 * noticeable.
 */
export const SLOW_READ_MS = 100;

export interface ReadGuard {
  now: () => number;
  /** Receives only the read's name (a key of READS) and its time, never an argument or result. */
  log: (line: string) => void;
}
// The worker's stdout reaches main.log through UtilityClient (`[reader:out]`).
const defaultGuard: ReadGuard = { now: () => performance.now(), log: (line) => console.log(line) };

/** Answer one request against `db`. Shared by the worker and the in-process port. */
export function answerRead(db: Db, msg: ReaderRequest, guard: ReadGuard = defaultGuard): ReaderReply {
  if (msg.automaticDownloads) setAutomaticDownloadPolicy(msg.automaticDownloads);
  // Own keys only: a name like `constructor` must not reach the prototype.
  if (!Object.hasOwn(READS, msg.name)) return { id: msg.id, type: 'error', code: 'unknown-read' };
  const name: ReadName = msg.name;
  const read = READS[name] as (db: Db, ...args: unknown[]) => unknown;
  const started = guard.now();
  try {
    return { id: msg.id, type: 'result', value: readConsistently(db, () => read(db, ...msg.args)) };
  } catch (error) {
    return { id: msg.id, type: 'error', code: readErrorCode(error) };
  } finally {
    const ms = guard.now() - started;
    if (ms > SLOW_READ_MS) guard.log(`[reader] ${name} took ${Math.round(ms)} ms`);
  }
}
