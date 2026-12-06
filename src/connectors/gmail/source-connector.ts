/** Typed Gmail acquisition. SQLite and acknowledgment ownership live in the injected driver. */
import { canonical } from '../../source/fingerprint';
import type { Connector, BackfillOptions, ConnectorInitOptions } from '../types';
import { requireSource, type SourceEnvelope, type SourceMutation, type JsonValue } from '../../source/contract';
import { GmailApiError, GmailHistoryExpiredError, GmailNotFoundError, type GogGmailClient } from './gog-client';
import { mapGmailSource } from './source-mapper';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { gmailMailboxKey } from '../../source/accountKeys';

export interface GmailCheckpoint {
  version: 1;
  days: number;
  lower: number;
  query: string;
  phase: 'list' | 'history' | 'verify' | 'done';
  anchor: string;
  page: string | null;
  recovering: boolean;
  verifyAfter: string;
  restarts: number;
  pending: string[];
  nextPage: string | null;
  watermark: string | null;
}
export interface GmailSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  retained(ids: readonly string[]): Set<string>;
  retainedPage(after: string, limit: number): Array<{ id: string; nativeKey: string }>;
}
export interface GmailSourceOptions {
  client: Pick<GogGmailClient, 'getProfile' | 'listSourceMessages' | 'getSourceMessage' | 'sourceHistory'>;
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
      ['list', 'history', 'verify', 'done'].includes(value.phase),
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
  return value as unknown as GmailCheckpoint;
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
      restarts,
      pending: [],
      nextPage: null,
      watermark: null,
    };
  }
  private emit(cp: GmailCheckpoint, mutations: SourceMutation[], terminal = false): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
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
  private async fetch(ids: string[], lower: number): Promise<SourceMutation[]> {
    const retained = this.options.ports.retained(ids);
    const out: SourceMutation[] = [];
    // At most ten helper processes; do not resolve the page until every fetch settles.
    for (let i = 0; i < ids.length; i += 10) {
      this.options.signal?.throwIfAborted();
      const results = await Promise.allSettled(
        ids.slice(i, i + 10).map(async (id): Promise<SourceMutation | null> => {
          try {
            const raw = await this.options.client.getSourceMessage(id);
            const p = mapGmailSource(raw, {
              selfEmail: this.options.accountKey,
              workDomains: this.options.workDomains ?? [],
              ownAddresses: this.options.ownAddresses ?? [],
              personalAddresses: this.options.personalAddresses ?? [],
            });
            requireSource(p.receivedAt !== null, 'gmail-missing-internal-date');
            if (!retained.has(id) && (p.receivedAt < lower || p.labels.some((l) => l === 'SPAM' || l === 'TRASH')))
              return null;
            return { type: 'upsert', payload: p };
          } catch (error) {
            if (error instanceof GmailNotFoundError) return retained.has(id) ? { type: 'delete', nativeKey: id } : null;
            throw error;
          }
        }),
      );
      for (const r of results) {
        if (r.status === 'rejected') throw r.reason;
        if (r.value) out.push(r.value);
      }
    }
    this.options.signal?.throwIfAborted();
    return out;
  }
  async *backfill(_opts?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    requireSource(this.profile, 'gmail-not-initialized');
    const days = this.options.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-gmail-window');
    let cp = checkpoint(this.options.ports.progress().checkpoint);
    if (!cp || cp.days !== days) cp = this.fresh(days);
    else if (cp.phase === 'done')
      cp = { ...cp, phase: 'history', pending: [], page: null, watermark: null, nextPage: null };
    // Commit the pre-enumeration anchor before any remote page is read.
    yield this.emit(cp, []);
    const seen = new Set<string>();
    for (;;) {
      this.options.signal?.throwIfAborted();
      const saved = checkpoint(this.options.ports.progress().checkpoint);
      requireSource(saved && canonical(saved) === canonical(cp), 'gmail-uncommitted-delivery');
      try {
        if (cp.phase === 'list') {
          const page = await this.options.client.listSourceMessages(cp.query, cp.page ?? undefined);
          if (page.nextPageToken) {
            requireSource(page.nextPageToken !== cp.page && !seen.has(page.nextPageToken), 'gmail-repeated-page');
            seen.add(page.nextPageToken);
          }
          const mutations = await this.fetch(page.ids, cp.lower);
          cp = {
            ...cp,
            page: page.nextPageToken ?? null,
            phase: page.nextPageToken ? 'list' : cp.recovering ? 'verify' : 'history',
          };
          yield this.emit(cp, mutations);
        } else if (cp.phase === 'verify') {
          const rows = this.options.ports.retainedPage(cp.verifyAfter, 25);
          const mutations = await this.fetch(
            rows.map((r) => r.nativeKey),
            cp.lower,
          );
          cp = { ...cp, verifyAfter: rows.at(-1)?.id ?? cp.verifyAfter, phase: rows.length ? 'verify' : 'history' };
          yield this.emit(cp, mutations);
        } else if (cp.phase === 'history') {
          if (cp.pending.length) {
            const mutations = await this.fetch(cp.pending.slice(0, 25), cp.lower);
            const pending = cp.pending.slice(25);
            cp = { ...cp, pending };
            if (!pending.length) {
              cp = {
                ...cp,
                page: cp.nextPage,
                phase: cp.nextPage ? 'history' : 'done',
                anchor: cp.nextPage ? cp.anchor : cp.watermark!,
                nextPage: null,
                watermark: null,
              };
            }
            if (cp.phase === 'done') cp = { ...cp, recovering: false, restarts: 0 };
            yield this.emit(cp, mutations, cp.phase === 'done');
            if (cp.phase === 'done') return;
          } else {
            const page = await this.options.client.sourceHistory(cp.anchor, cp.page ?? undefined);
            requireSource(page.ids.length <= 2000, 'gmail-history-page-limit');
            if (page.nextPageToken) {
              const key = 'history:' + page.nextPageToken;
              requireSource(page.nextPageToken !== cp.page && !seen.has(key), 'gmail-repeated-page');
              seen.add(key);
            }
            cp = { ...cp, pending: page.ids, nextPage: page.nextPageToken ?? null, watermark: page.historyId };
            if (!page.ids.length) {
              cp = {
                ...cp,
                page: cp.nextPage,
                phase: cp.nextPage ? 'history' : 'done',
                anchor: cp.nextPage ? cp.anchor : page.historyId,
                nextPage: null,
                watermark: null,
              };
            }
            if (cp.phase === 'done') cp = { ...cp, recovering: false, restarts: 0 };
            yield this.emit(cp, [], cp.phase === 'done');
            if (cp.phase === 'done') return;
          }
        } else return;
      } catch (error) {
        const expired = error instanceof GmailHistoryExpiredError;
        const badList =
          cp.phase === 'list' && cp.page !== null && error instanceof GmailApiError && error.status === 400;
        if (!expired && !badList) throw error;
        requireSource(cp.restarts < 2, 'gmail-recovery-exhausted');
        this.profile = await this.options.client.getProfile();
        requireSource(gmailMailboxKey(this.profile.emailAddress) === this.options.accountKey, 'gmail-account-mismatch');
        cp = this.fresh(days, cp.restarts + 1, expired || cp.recovering);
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
