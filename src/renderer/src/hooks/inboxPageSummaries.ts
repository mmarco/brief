import type { InboxConversationPage, InboxConversationRequest } from '../../../shared/web/inboxConversations';
import type { PriorityRowSummary } from '../../../shared/web/types/priorities';
import { brief } from '../lib/brief';

type RowSummary = PriorityRowSummary & { loadOriginal: () => Promise<string | null> };
export type InboxSummarySnapshot = { key: string; byId: ReadonlyMap<string, RowSummary> };

interface ShownRow {
  accountId: string;
  group: string;
  version: string | undefined;
}

interface ShownPage {
  key: string;
  generation: string;
  request: InboxConversationRequest;
  rows: Map<string, ShownRow>;
}

export class InboxPageSummaries {
  private page: ShownPage | undefined;
  private byId = new Map<string, RowSummary>();
  private pending = new Set<string>();
  private epoch = 0;

  constructor(
    private active: (key: string) => boolean,
    private publish: (snapshot: InboxSummarySnapshot | null) => void,
  ) {}

  clear(): void {
    this.epoch++;
    this.pending.clear();
    this.page = undefined;
    this.byId.clear();
    this.publish(null);
  }

  remove(reaches: (id: string, accountId: string) => boolean): void {
    if (!this.page) return;
    const before = this.byId.size;
    for (const [id, row] of this.page.rows) {
      if (!reaches(id, row.accountId)) continue;
      this.page.rows.delete(id);
      this.byId.delete(id);
    }
    if (this.byId.size !== before) this.emit();
  }

  accept(key: string, request: InboxConversationRequest, page: InboxConversationPage): void {
    if (this.page && this.page.key !== key) this.clear();
    const rows = new Map<string, ShownRow>();
    for (const row of page.rows) {
      if (row.priorityGroup && row.summaryVersion !== null)
        rows.set(row.representative.id, {
          group: row.priorityGroup.id,
          accountId: row.conversation.accountId,
          version: row.summaryVersion,
        });
    }
    const samePage = this.page?.generation === page.generation;
    this.page = { key, generation: page.generation, request, rows };
    const before = this.byId.size;
    for (const [id, summary] of this.byId) {
      const row = rows.get(id);
      if (!row || (row.version === undefined ? !samePage : row.version !== summary.version)) this.byId.delete(id);
    }
    let restored = false;
    for (const saved of page.cachedSummaries ?? []) {
      if (rows.get(saved.id)?.version !== saved.version || this.byId.has(saved.id)) continue;
      this.install(saved, this.epoch, key);
      restored = true;
    }
    if (restored || this.byId.size !== before) this.emit();
    for (const group of new Set([...rows.values()].map((row) => row.group))) {
      const job = JSON.stringify([key, request, page.generation, group]);
      if (this.pending.has(job)) continue;
      this.pending.add(job);
      const epoch = this.epoch;
      void this.pull(this.page, group, epoch)
        .catch(() => {
          /* Keep the source preview available on provider or reader failure. */
        })
        .finally(() => {
          if (this.epoch === epoch) this.pending.delete(job);
        });
    }
  }

  private install(update: PriorityRowSummary, epoch: number, key: string): void {
    const current = () => this.epoch === epoch && this.active(key) && this.page?.key === key;
    this.byId.set(update.id, {
      ...update,
      loadOriginal: async () => {
        const shown = this.page;
        const latest = shown?.rows.get(update.id);
        if (!shown || !latest || !current() || this.byId.get(update.id)?.version !== update.version) return null;
        const text = await brief().getInboxPriorityRowOriginal?.(
          shown.request,
          shown.generation,
          latest.group,
          update.id,
          update.version,
        );
        return current() && this.byId.get(update.id)?.version === update.version ? (text ?? null) : null;
      },
    });
  }

  private emit(): void {
    if (this.page) this.publish({ key: this.page.key, byId: new Map(this.byId) });
  }

  private async pull(start: ShownPage, group: string, epoch: number): Promise<void> {
    const rows = [...start.rows].filter(([, row]) => row.group === group);
    // A dev renderer can reconnect to a main process from before versioned Inbox pages.
    const versioned = rows.every(([, row]) => row.version !== undefined);
    const current = () => this.epoch === epoch && this.active(start.key) && this.page?.key === start.key;
    while (
      current() &&
      this.page?.generation === start.generation &&
      this.page.request.cursor === start.request.cursor
    ) {
      const delivered = rows.filter(([id]) => this.byId.has(id)).map(([id]) => id);
      if (delivered.length === rows.length) return;
      const updates = versioned
        ? await brief().summarizeInboxPriorityRows?.(start.request, start.generation, group, delivered)
        : await brief().summarizeInboxPriorityRows?.(start.request, start.generation, group);
      if (!current() || !updates?.length) return;
      let added = false;
      for (const update of updates) {
        const row = this.page?.rows.get(update.id);
        const requested = start.rows.get(update.id);
        if (!row || requested?.group !== group || this.byId.has(update.id)) continue;
        if (row.version === undefined ? this.page?.generation !== start.generation : row.version !== update.version)
          continue;
        this.install(update, epoch, start.key);
        added = true;
      }
      if (added) this.emit();
      if (!versioned) return;
      // Another accepted page can deliver an overlapping batch while this call waits.
      if (!added && !rows.some(([id]) => this.byId.has(id) && !delivered.includes(id))) return;
    }
  }
}
