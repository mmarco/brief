import { setTimeout as delay } from 'node:timers/promises';
import type { MatchingGate } from '../../llm/matchingGate';
import type { InboxConversationRequest } from '../../shared/web/inboxConversations';
import { isPriorityRowSummaryPage, type PriorityRowSummaryInput } from '../../shared/web/priorityRowSummary';
import type { PriorityRowSummary, RowSummaryWording } from '../../shared/web/types/priorities';

export interface SummaryRoute {
  fingerprint: string;
  gate: MatchingGate;
  generate(bodies: string[], signal: AbortSignal): Promise<Map<number, RowSummaryWording>>;
}
interface Dependencies {
  readSaved?(rows: { id: string; version: string }[], modelKey: string): Promise<PriorityRowSummary[]>;
  save?(
    rows: PriorityRowSummary[],
    modelKey: string,
    current: () => boolean,
    preparedBodies: ReadonlyMap<string, string>,
  ): Promise<void>;
  route(): SummaryRoute | null;
  read(request: InboxConversationRequest, generation: string, priorityId: string): Promise<PriorityRowSummaryInput[]>;
  /** Completion-only read of the currently authorized page; never selects the next paid batch. */
  readCurrent(
    request: InboxConversationRequest,
    priorityId: string,
  ): Promise<{
    generation: string;
    rows: PriorityRowSummaryInput[];
  }>;
}
interface CacheEntry {
  summary: RowSummaryWording | undefined;
  expires: number;
}

const batchBudget = 16_000;
const cacheLimit = 512;
const keyFor = (row: Pick<PriorityRowSummaryInput, 'id' | 'version'>, route: SummaryRoute) =>
  JSON.stringify([route.fingerprint, row.id, row.version]);

/** One queue per app session. Re-read the accepted page before each outbound batch and before delivery. */
export class PriorityRowSummaryCoordinator {
  private tail: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, CacheEntry>();
  private pending = new Map<string, Promise<PriorityRowSummary[]>>();
  private latestGeneration = new Map<string, string>();
  private activeScopes = new Map<string, number>();
  private lifetime = new AbortController();
  constructor(private readonly deps: Dependencies) {}

  modelKey(): string | null {
    return this.deps.route()?.fingerprint ?? null;
  }

  private remember(key: string, entry: CacheEntry) {
    this.cache.set(key, entry);
    if (this.cache.size > cacheLimit) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
  }

  clear() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.cache.clear();
    this.pending.clear();
    this.latestGeneration.clear();
    this.activeScopes.clear();
  }

  summarize(
    request: InboxConversationRequest,
    generation: string,
    priorityId: string,
    excludeIds?: string[],
  ): Promise<PriorityRowSummary[]> {
    if (!isPriorityRowSummaryPage(request)) return Promise.resolve([]);
    const signal = this.lifetime.signal;
    const route = this.deps.route();
    if (!route) return Promise.resolve([]);
    const scopeKey = JSON.stringify([request, priorityId, route.fingerprint]);
    this.latestGeneration.set(scopeKey, generation);
    const workKey = JSON.stringify([scopeKey, generation, excludeIds]);
    const existing = this.pending.get(workKey);
    if (existing) return existing;
    const current = () => !signal.aborted && this.deps.route()?.fingerprint === route.fingerprint;
    const read = async () => {
      // An older page can finish after a new generation arrives. Validate against the newest visible page.
      while (current()) {
        const accepted = this.latestGeneration.get(scopeKey);
        if (!accepted) return [];
        const rows = await this.deps.read(request, accepted, priorityId);
        if (this.latestGeneration.get(scopeKey) !== accepted) continue;
        const missing = rows.filter((row) => !this.cache.has(keyFor(row, route)) && !excluded.has(row.id));
        if (missing.length && this.deps.readSaved) {
          const stored = await this.deps.readSaved(
            missing.map(({ id, version }) => ({ id, version })),
            route.fingerprint,
          );
          if (!current()) return [];
          if (this.latestGeneration.get(scopeKey) !== accepted) continue;
          for (const row of stored) this.remember(keyFor(row, route), { summary: row, expires: Infinity });
        }
        return rows;
      }
      return [];
    };
    const excluded = new Set(excludeIds ?? []);
    const acceptedSummary = (row: PriorityRowSummaryInput): PriorityRowSummary | null => {
      const entry = this.cache.get(keyFor(row, route));
      return entry?.summary && entry.expires > Date.now()
        ? { id: row.id, ...entry.summary, version: row.version }
        : null;
    };
    const cachedFor = (rows: PriorityRowSummaryInput[]) =>
      rows
        .filter((row) => !excluded.has(row.id))
        .flatMap((row) => {
          const summary = acceptedSummary(row);
          return summary ? [summary] : [];
        });
    const predecessor = this.tail;
    const work = async (): Promise<PriorityRowSummary[]> => {
      if (!current()) return [];
      let rows = await read();
      while (current()) {
        if (this.latestGeneration.get(scopeKey) !== generation) return [];
        if (excludeIds) {
          const cached = cachedFor(rows);
          if (cached.length) return current() && this.latestGeneration.get(scopeKey) === generation ? cached : [];
        }
        const batch: PriorityRowSummaryInput[] = [];
        let size = 0;
        for (const row of rows) {
          if (excluded.has(row.id)) continue;
          if ((this.cache.get(keyFor(row, route))?.expires ?? 0) > Date.now()) continue;
          const cost = JSON.stringify(row.body).length + 48;
          if (batch.length && size + cost > batchBudget) break;
          batch.push(row);
          size += cost;
        }
        if (!batch.length) break;
        const permit = route.gate.tryStartMatch();
        if (!permit.ok) {
          await delay(permit.waitMs, undefined, { signal });
          if (!current()) return [];
          rows = await read();
          continue;
        }
        let results = new Map<number, RowSummaryWording>();
        try {
          results = await route.generate(
            batch.map((row) => row.body),
            signal,
          );
        } catch (error) {
          if (error && typeof error === 'object' && 'status' in error && error.status === 429) {
            const wait = 'retryAfterMs' in error ? error.retryAfterMs : undefined;
            route.gate.providerWait(typeof wait === 'number' ? wait : 30_000);
          }
        }
        if (!current()) return [];
        const acceptedPage = await this.deps.readCurrent(request, priorityId);
        rows = acceptedPage.rows;
        if (!current()) return [];
        const generationDrifted = acceptedPage.generation !== generation;
        const authorized = new Set(rows.map((row) => keyFor(row, route)));
        const delivered: PriorityRowSummary[] = [];
        for (const [index, row] of batch.entries()) {
          const key = keyFor(row, route);
          if (!authorized.has(key)) continue;
          const summary = results.get(index);
          this.remember(key, { summary, expires: summary ? Infinity : Date.now() + 60_000 });
          if (summary) delivered.push({ id: row.id, ...summary, version: row.version });
        }
        if (delivered.length && this.deps.save) {
          await this.deps.save(delivered, route.fingerprint, current, new Map(batch.map((row) => [row.id, row.body])));
          if (!current()) return [];
        }
        if (excludeIds) {
          if (
            this.latestGeneration.get(scopeKey) !== generation ||
            batch.some((row) => !authorized.has(keyFor(row, route)))
          )
            return this.latestGeneration.get(scopeKey) === generation ? delivered : [];
          if (delivered.length || generationDrifted) return delivered;
          continue;
        }
        if (generationDrifted) return delivered;
        // Do not start work for replacement records from a late response.
        if (batch.some((row) => !authorized.has(keyFor(row, route)))) break;
      }
      if (!current()) return [];
      if (this.latestGeneration.get(scopeKey) !== generation) return [];
      return cachedFor(rows);
    };
    const quick = excludeIds
      ? read().then((rows) => {
          if (!current() || this.latestGeneration.get(scopeKey) !== generation) return [];
          if (!rows.length) return [];
          const cached = cachedFor(rows);
          return cached.length ? cached : null;
        })
      : Promise.resolve(null);
    this.activeScopes.set(scopeKey, (this.activeScopes.get(scopeKey) ?? 0) + 1);
    const run = quick
      .then((cached) => cached ?? predecessor.then(work))
      .catch(() => [])
      .finally(() => {
        if (this.pending.get(workKey) === run) this.pending.delete(workKey);
        if (signal !== this.lifetime.signal) return;
        const remaining = (this.activeScopes.get(scopeKey) ?? 1) - 1;
        if (remaining) this.activeScopes.set(scopeKey, remaining);
        else {
          this.activeScopes.delete(scopeKey);
          this.latestGeneration.delete(scopeKey);
        }
      });
    this.pending.set(workKey, run);
    this.tail = predecessor.then(() => run);
    return run;
  }
}
