/** Typed Gmail acquisition. SQLite and acknowledgment ownership live in the injected driver. */
import { GMAIL_MAILBOX_PAGE, observeSourceRead } from '../../shared/node/sourceReadTrace';
import { createHash } from 'node:crypto';
import { canonical } from '../../source/fingerprint';
import type { Connector, BackfillOptions, ConnectorInitOptions } from '../types';
import {
  requireSource,
  SourceContractError,
  type SourceEnvelope,
  type SourceMutation,
  type JsonValue,
} from '../../source/contract';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { failureScope } from '../../shared/web/sourceFailureCodes';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
import { GmailApiError, GmailHistoryExpiredError } from './errors';
import { GmailSourceAbsentError, type GmailListFault, type GmailSourceClient } from './source-client';
import { mapGmailSource } from './source-mapper';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { gmailMailboxKey } from '../../source/accountKeys';
import { noteAuthenticatedRead } from '../../shared/node/authenticatedRead.js';

export interface GmailCheckpoint {
  version: 1;
  days: number;
  lower: number;
  query: string;
  phase: 'list' | 'history' | 'verify' | 'reconcile' | 'done';
  anchor: string;
  page: string | null;
  recovering: boolean;
  verifyAfter: string;
  reconcileAfter: string;
  restarts: number;
  pending: string[];
  nextPage: string | null;
  watermark: string | null;
}
export interface GmailSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  retained(ids: readonly string[]): Set<string>;
  inboxPage?(after: string, limit: number, lower: number): Array<{ id: string; nativeKey: string; cursor?: string }>;
  retainedPage(after: string, limit: number): Array<{ id: string; nativeKey: string }>;
  /**
   * Held draft records whose message is gone by Brief's own evidence: Brief's read of the same draft showed a newer
   * message, or Brief's writer deleted the draft and Gmail confirmed it (src/db/email-compose/goneDraftEvidence.ts).
   * That is first-hand evidence, so they are deleted although absence alone deletes nothing (D5a).
   */
  draftMessagesGone?(): readonly string[];
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
}
export interface GmailSourceOptions {
  client: Pick<
    GmailSourceClient,
    'getProfile' | 'listSourceMessages' | 'getSourceMessage' | 'sourceHistory' | 'listSourceThread'
  >;
  accountId: string;
  accountKey: string;
  generation: number;
  operationId: string;
  ports: GmailSourcePorts;
  days?: number;
  workDomains?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
  /** Every Google account address Brief holds, read once per run (src/db/contacts/ownAddresses.ts). */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
}
export const GMAIL_SOURCE_STREAM = 'gmail-v1';
/** The due set-aside messages that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/** The code of a list entry of another form: of a message, or of a thread. */
const UNREADABLE = 'gmail-message-unreadable';
/**
 * The guard's own wait before it reads a message again. Each read of the browser client already waits for the
 * account's pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** A digest of the checkpoint before a page: the `page:` key of an entry with no id names its page with it. */
function pageKeyOf(cp: GmailCheckpoint): string {
  return createHash('sha256').update(canonical(cp)).digest('hex').slice(0, 16);
}
/** Gmail's account key is the shared Google account key (src/connectors/googleAccount.ts). */
export { gmailMailboxKey };
function checkpoint(value: JsonValue): GmailCheckpoint | null {
  if (value === null) return null;
  requireSource(typeof value === 'object' && !Array.isArray(value), 'invalid-gmail-checkpoint');
  requireSource(
    value.version === 1 &&
      typeof value.days === 'number' &&
      typeof value.lower === 'number' &&
      typeof value.query === 'string' &&
      typeof value.anchor === 'string' &&
      typeof value.phase === 'string' &&
      ['list', 'history', 'verify', 'reconcile', 'done'].includes(value.phase),
    'invalid-gmail-checkpoint',
  );
  requireSource(
    typeof value.recovering === 'boolean' &&
      typeof value.verifyAfter === 'string' &&
      typeof value.restarts === 'number' &&
      Array.isArray(value.pending) &&
      value.pending.every((x) => typeof x === 'string'),
    'invalid-gmail-checkpoint',
  );
  for (const k of ['page', 'nextPage', 'watermark'])
    requireSource(value[k] === null || typeof value[k] === 'string', 'invalid-gmail-checkpoint');
  requireSource(
    value.reconcileAfter === undefined || typeof value.reconcileAfter === 'string',
    'invalid-gmail-checkpoint',
  );
  return { ...value, reconcileAfter: value.reconcileAfter ?? '' } as unknown as GmailCheckpoint;
}
export class GmailSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'gmail';
  readonly source = 'gmail' as const;
  readonly defaultContext = 'personal' as const;
  private profile: { emailAddress: string; historyId: string } | null = null;
  constructor(private options: GmailSourceOptions) {}
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
    this.profile = await this.options.client.getProfile();
    requireSource(gmailMailboxKey(this.profile.emailAddress) === this.options.accountKey, 'gmail-account-mismatch');
    noteAuthenticatedRead();
  }
  private fresh(days: number, restarts = 0, recovering = false): GmailCheckpoint {
    requireSource(this.profile, 'gmail-not-initialized');
    const lower = (this.options.now ?? Date.now)() - days * 86400000;
    return {
      version: 1,
      days,
      lower,
      query: `after:${Math.floor(lower / 1000) - 1} -in:spam -in:trash`,
      phase: 'list',
      anchor: this.profile.historyId,
      page: null,
      recovering,
      verifyAfter: '',
      reconcileAfter: '',
      restarts,
      pending: [],
      nextPage: null,
      watermark: null,
    };
  }
  private emit(
    cp: GmailCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
    items: { setAside?: readonly SetAsideItem[]; restored?: ReadonlyArray<{ kind: SetAsideKind; key: string }> } = {},
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
    return {
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: [...restored] } : {}),
      contractVersion: 1,
      source: 'gmail',
      accountId: this.options.accountId,
      streamId: GMAIL_SOURCE_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }
  /**
   * Reads 1 message. Null for a message that the window or the labels leave out, and for a message that Gmail no
   * longer gives: absence without proof of deletion keeps a held record (D5a). A fault of this 1 message is a
   * `SourceItemError`, which `readEach` tries again and then sets aside (make-source-imports-resilient D3).
   */
  private async readMessage(
    id: string,
    lower: number,
    retained: Set<string>,
    refreshLabels = false,
  ): Promise<SourceMutation | null> {
    let raw: Awaited<ReturnType<GmailSourceOptions['client']['getSourceMessage']>>;
    try {
      raw = await this.options.client.getSourceMessage(id, refreshLabels);
    } catch (error) {
      if (error instanceof GmailSourceAbsentError) return null;
      throw error;
    }
    let p: ReturnType<typeof mapGmailSource>;
    try {
      p = mapGmailSource(raw, {
        selfEmail: this.options.accountKey,
        workDomains: this.options.workDomains ?? [],
        ownAddresses: this.options.ownAddresses ?? [],
        personalAddresses: this.options.personalAddresses ?? [],
      });
    } catch (error) {
      // The mapper refuses this 1 message with a code of scope item (a MIME tree that is too deep, another id).
      if (error instanceof SourceContractError && failureScope(error.code) === 'item')
        throw new SourceItemError(error.code, 'message', id);
      throw error;
    }
    if (p.receivedAt === null) throw new SourceItemError('gmail-missing-internal-date', 'message', id);
    if (!retained.has(id) && (p.receivedAt < lower || p.labels.some((l) => l === 'SPAM' || l === 'TRASH'))) return null;
    return { type: 'upsert', payload: p };
  }

  /**
   * Reads the messages of 1 page through the item guard. `read` lists the ids whose read gave an answer: a message,
   * a message left out, or a message that Gmail no longer gives. The page resolves only when every read settled.
   */
  private readonly recentReads: string[] = [];
  private async fetch(
    ids: readonly string[],
    lower: number,
    tally: ItemFaultTally,
    pageKey: string,
    listed?: Set<string>,
    refreshLabels = false,
    retryingAside = false,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[]; read: string[] }> {
    const retained = this.options.ports.retained(ids);
    // An id that a list page of this run counted already is not counted again (`listFaults`).
    tally.read('message', ids.filter((id) => !listed?.delete(id)).length);
    // The browser already retried the raw fetch. Wait for independent evidence from this page
    // before treating one failure as item-specific. Never downgrade a page or session failure.
    const fetchErrors = new Map<string, GmailApiError>();
    const { results, setAside } = await readEach(
      ids,
      async (id) => {
        try {
          return await this.readMessage(id, lower, retained, refreshLabels);
        } catch (error) {
          if (!(
            error instanceof GmailApiError &&
            error.status === 0 &&
            'failureClass' in error &&
            error.failureClass === 'fetch'
          ))
            throw error;
          fetchErrors.set(id, error);
          return null;
        }
      },
      {
        tally,
        pacer: GUARD_PACER,
        ...(this.options.signal ? { signal: this.options.signal } : {}),
        // At most ten reads at a time, as before.
        parallel: 10,
        pageKey,
      },
    );
    this.options.signal?.throwIfAborted();
    for (const [id, error] of fetchErrors) {
      if (fetchErrors.size !== 1 || (!retryingAside && !results.some((r) => r.value !== null))) throw error;
      tally.failed('message', 'gmail-message-unavailable', id);
      setAside.push({ kind: 'message', key: id, code: 'gmail-message-unavailable' });
    }
    tally.check();
    // Do not download the same messages twice when the arrival and reconciliation pages overlap.
    this.recentReads.push(...results.filter((r) => r.value !== null).map((r) => r.item));
    if (this.recentReads.length > 25) this.recentReads.splice(0, this.recentReads.length - 25);
    return {
      mutations: results.flatMap((r) => (r.value ? [r.value] : [])),
      setAside,
      read: results.filter((r) => !fetchErrors.has(r.item)).map((r) => r.item),
    };
  }

  /**
   * The list entries of another form of 1 page: a message entry as a set-aside message, and a thread entry as a
   * set-aside thread, which lists none of its messages (review M3). Every entry of the page, good and bad, counts as 1
   * read first, and then each bad entry counts as 1 form fault, so the quarter rule compares the bad entries with the
   * whole page (review M1). Many of them stop the account as a changed page. An entry with no id gets a `page:` key
   * from the digest of its stable fields.
   * The good ids go into `listed`, so that their read later in the run is not counted twice.
   */
  private listFaults(
    page: { ids: readonly string[]; bad?: readonly GmailListFault[]; badThreads?: readonly GmailListFault[] },
    tally: ItemFaultTally,
    listed: Set<string>,
  ) {
    const entries = [
      ...(page.bad ?? []).map((key) => ({ kind: 'message' as const, key })),
      ...(page.badThreads ?? []).map((key) => ({ kind: 'thread' as const, key })),
    ];
    tally.read('message', page.ids.length + entries.length);
    for (const id of page.ids) listed.add(id);
    const out: SetAsideItem[] = entries.map(({ kind, key }) => {
      tally.failed('message', UNREADABLE, typeof key === 'string' ? key : `page:gmail:${key.digest}`);
      // An entry with no id: a digest of its stable fields, the same at each read of it (review S5).
      return { kind, key: typeof key === 'string' ? key : `page:gmail:${key.digest}`, code: UNREADABLE };
    });
    tally.check();
    return out;
  }

  /**
   * Reads again the due threads by id (review M3), each through the item guard: the read of the thread gives the ids
   * of all its messages, and each message is then read as a page's message is. A thread whose read gives an answer
   * leaves the list; a message of it that fails is set aside as a message. A thread that Gmail no longer gives leaves
   * the list too: absence deletes nothing (D5a).
   */
  private async fetchThreads(
    threadIds: readonly string[],
    lower: number,
    tally: ItemFaultTally,
    pageKey: string,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[]; read: string[] }> {
    const readThread = this.options.client.listSourceThread?.bind(this.options.client);
    if (threadIds.length === 0 || !readThread) return { mutations: [], setAside: [], read: [] };
    tally.read('thread', threadIds.length);
    const threads = await readEach(threadIds, (threadId) => readThread(threadId), {
      tally,
      pacer: GUARD_PACER,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      pageKey,
    });
    tally.check();
    const ids = [...new Set(threads.results.flatMap((r) => r.value.ids))];
    const messages = await this.fetch(ids, lower, tally, pageKey);
    return {
      mutations: messages.mutations,
      setAside: [...threads.setAside, ...messages.setAside],
      read: threads.results.map((r) => r.item),
    };
  }
  async *backfill(_opts?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    this.recentReads.length = 0;
    requireSource(this.profile, 'gmail-not-initialized');
    const days = this.options.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-gmail-window');
    let cp = checkpoint(this.options.ports.progress().checkpoint);
    if (!cp || cp.days !== days) cp = this.fresh(days);
    else if (cp.phase === 'done')
      cp = { ...cp, phase: 'history', pending: [], page: null, watermark: null, nextPage: null };
    // Commit the pre-enumeration anchor before any remote page is read, with the draft messages gone by Brief's own
    // evidence.
    yield this.emit(
      cp,
      (this.options.ports.draftMessagesGone?.() ?? []).map((nativeKey): SourceMutation => ({
        type: 'delete',
        nativeKey,
      })),
    );
    // 1 tally for the run: many bad messages of all pages together mean a changed page or an outage (D2).
    const tally = new ItemFaultTally();
    // The ids that a list page of this run counted as reads, until their own read.
    const listed = new Set<string>();
    // Before new work, read again the messages that earlier runs set aside and that are due, by id (D6). A message
    // that passes, or that Gmail no longer gives, leaves the list; the absence rule keeps its held record (D5a).
    // A thread whose list entry had another form is read again by its id, with all its messages (review M3).
    const due = this.options.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? [];
    const dueMessages = due.filter((item) => item.kind === 'message').map((item) => item.key);
    const dueThreads = due.filter((item) => item.kind === 'thread').map((item) => item.key);
    if (dueMessages.length > 0 || dueThreads.length > 0) {
      const messages = await this.fetch(dueMessages, cp.lower, tally, pageKeyOf(cp), undefined, false, true);
      const threads = await this.fetchThreads(dueThreads, cp.lower, tally, pageKeyOf(cp));
      yield this.emit(cp, [...messages.mutations, ...threads.mutations], false, {
        setAside: [...messages.setAside, ...threads.setAside],
        restored: [
          ...messages.read.map((key) => ({ kind: 'message' as const, key })),
          ...threads.read.map((key) => ({ kind: 'thread' as const, key })),
        ],
      });
    }
    const seen = new Set<string>();
    for (;;) {
      this.options.signal?.throwIfAborted();
      const saved = checkpoint(this.options.ports.progress().checkpoint);
      requireSource(saved && canonical(saved) === canonical(cp), 'gmail-uncommitted-delivery');
      const pageKey = pageKeyOf(cp);
      try {
        if (cp.phase === 'list') {
          const page = await this.options.client.listSourceMessages(cp.query, cp.page ?? undefined);
          if (page.nextPageToken) {
            requireSource(page.nextPageToken !== cp.page && !seen.has(page.nextPageToken), 'gmail-repeated-page');
            seen.add(page.nextPageToken);
          }
          const faults = this.listFaults(page, tally, listed);
          const { mutations, setAside } = await this.fetch(page.ids, cp.lower, tally, pageKey, listed);
          cp = {
            ...cp,
            page: page.nextPageToken ?? null,
            phase: page.nextPageToken ? 'list' : cp.recovering ? 'verify' : 'history',
          };
          observeSourceRead(GMAIL_MAILBOX_PAGE);
          yield this.emit(cp, mutations, false, { setAside: [...faults, ...setAside] });
        } else if (cp.phase === 'verify') {
          const rows = this.options.ports.retainedPage(cp.verifyAfter, 25);
          const { mutations, setAside } = await this.fetch(
            rows.map((r) => r.nativeKey),
            cp.lower,
            tally,
            pageKey,
          );
          cp = { ...cp, verifyAfter: rows.at(-1)?.id ?? cp.verifyAfter, phase: rows.length ? 'verify' : 'history' };
          if (rows.length) observeSourceRead(GMAIL_MAILBOX_PAGE);
          yield this.emit(cp, mutations, false, { setAside });
        } else if (cp.phase === 'history') {
          if (cp.pending.length) {
            const { mutations, setAside } = await this.fetch(
              cp.pending.slice(0, 25),
              cp.lower,
              tally,
              pageKey,
              listed,
              true,
            );
            const pending = cp.pending.slice(25);
            cp = { ...cp, pending };
            if (!pending.length) {
              cp = {
                ...cp,
                page: cp.nextPage,
                phase: cp.nextPage ? 'history' : 'reconcile',
                anchor: cp.nextPage ? cp.anchor : cp.watermark!,
                nextPage: null,
                watermark: null,
              };
            }
            observeSourceRead(GMAIL_MAILBOX_PAGE);
            yield this.emit(cp, mutations, false, { setAside });
          } else {
            const page = await this.options.client.sourceHistory(cp.anchor, cp.page ?? undefined);
            requireSource(page.ids.length <= 2000, 'gmail-history-page-limit');
            if (page.nextPageToken) {
              const key = 'history:' + page.nextPageToken;
              requireSource(page.nextPageToken !== cp.page && !seen.has(key), 'gmail-repeated-page');
              seen.add(key);
            }
            const faults = this.listFaults(page, tally, listed);
            cp = { ...cp, pending: page.ids, nextPage: page.nextPageToken ?? null, watermark: page.historyId };
            if (!page.ids.length) {
              cp = {
                ...cp,
                page: cp.nextPage,
                phase: cp.nextPage ? 'history' : 'reconcile',
                anchor: cp.nextPage ? cp.anchor : page.historyId,
                nextPage: null,
                watermark: null,
              };
            }
            observeSourceRead(GMAIL_MAILBOX_PAGE);
            yield this.emit(cp, [], false, { setAside: faults });
          }
        } else if (cp.phase === 'reconcile') {
          const rows: Array<{ id: string; nativeKey: string; cursor?: string }> = (
            this.options.ports.inboxPage ?? this.options.ports.retainedPage
          )(cp.reconcileAfter, 25, cp.lower);
          const { mutations, setAside } = await this.fetch(
            rows.map((row) => row.nativeKey).filter((id) => !this.recentReads.includes(id)),
            cp.lower,
            tally,
            pageKey,
            undefined,
            true,
          );
          // fetch throws on a page failure. An isolated item fault goes to the durable retry
          // queue in the same transaction as the cursor so it cannot starve older mail.
          cp = {
            ...cp,
            phase: 'done',
            reconcileAfter: rows.at(-1)?.cursor ?? rows.at(-1)?.id ?? '',
            recovering: false,
            restarts: 0,
          };
          if (rows.length) observeSourceRead(GMAIL_MAILBOX_PAGE);
          yield this.emit(cp, mutations, true, { setAside });
          return;
        } else return;
      } catch (error) {
        const expired = error instanceof GmailHistoryExpiredError;
        const badList =
          cp.phase === 'list' && cp.page !== null && error instanceof GmailApiError && error.status === 400;
        if (!expired && !badList) throw error;
        requireSource(cp.restarts < 2, 'gmail-recovery-exhausted');
        this.profile = await this.options.client.getProfile();
        requireSource(gmailMailboxKey(this.profile.emailAddress) === this.options.accountKey, 'gmail-account-mismatch');
        cp = { ...this.fresh(days, cp.restarts + 1, expired || cp.recovering), reconcileAfter: cp.reconcileAfter };
        seen.clear();
        yield this.emit(cp, []);
      }
    }
  }
  /** Deliberately explicit one-shot catch-up; scheduling belongs to increment 11. */
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
