import { brief } from './brief.js';
import type { ChatFavorite, ChatPage, ChatScope, ChatSource, SourceConversation } from '../../../shared/web/chat';
/** The Chat rail's conversation sections; Unread, Threads and Drafts & Sent are Inbox filters (consolidate-inbox-filters). */
export type RailSection = 'recent' | 'favorites';
/** Channels and Direct Messages switch between recent and alphabetical; Favorites has one mode (REV-19). */
export type RailMode = 'recent' | 'all';
type Row = SourceConversation | ChatFavorite;
export interface RailEntry {
  page: ChatPage<Row> | null;
  /** The first page's size and cursor, so Show less returns to it without a read. */
  first: { count: number; nextCursor: string | null } | null;
  loading: boolean;
  error: string;
  dirty: boolean;
  version: number;
  pending: Promise<void> | null;
}
interface ScopeEntries {
  scope: ChatScope;
  entries: Map<string, RailEntry>;
}
export const normalizedChatScope = (scope: ChatScope): ChatScope => ({
  sources: [...new Set(scope.sources)].sort(),
  accountIds: [...new Set(scope.accountIds)].sort(),
});
export const navigationScopeKey = (scope: ChatScope): string => JSON.stringify(normalizedChatScope(scope));
/** Session cache belongs to the provider, so rail mounts never own its lifetime. */
export class ChatNavigationCache {
  private scopes = new Map<string, ScopeEntries>();
  private listeners = new Set<() => void>();
  private serial = 0;
  private active = '';
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hidden = new Set<string>();
  private lifecycle = new Map<string, string>();
  private accountSources = new Map<string, string>();
  readonly modes: Record<'recent', RailMode> = {
    recent: 'recent',
  };
  constructor(
    private read: (
      scope: ChatScope,
      section: RailSection,
      mode: RailMode,
      cursor?: string,
      lane?: 'foreground' | 'background',
    ) => Promise<ChatPage<Row>>,
  ) {}
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = (): number => this.serial;
  private emit(): void {
    if (this.disposed) return;
    this.serial++;
    for (const listener of this.listeners) listener();
  }
  activate(scope: ChatScope): void {
    const key = navigationScopeKey(scope),
      changed = key !== this.active;
    this.active = key;
    const existing = this.scopes.get(key) ?? { scope: normalizedChatScope(scope), entries: new Map() };
    // A source/account scope change returns Favorites to its first page.
    if (changed) this.collapse(existing.entries.get('favorites'));
    this.scopes.delete(key);
    this.scopes.set(key, existing);
    while (this.scopes.size > 5) {
      const oldest = [...this.scopes.keys()].find((k) => k !== this.active)!;
      for (const entry of this.scopes.get(oldest)!.entries.values()) entry.version++;
      this.scopes.delete(oldest);
    }
  }
  entry(scope: ChatScope, section: RailSection, mode: RailMode = 'recent'): RailEntry {
    const key = navigationScopeKey(scope);
    if (!this.scopes.has(key)) this.activate(scope);
    const entries = this.scopes.get(key)!.entries,
      id = section === 'favorites' ? section : `${section}:${mode}`;
    if (!entries.has(id))
      entries.set(id, { page: null, first: null, loading: false, error: '', dirty: true, version: 0, pending: null });
    return entries.get(id)!;
  }
  hasEntries(): boolean {
    return [...this.scopes.values()].some((scope) => scope.entries.size > 0);
  }
  setMode(section: 'recent', mode: RailMode): void {
    this.modes[section] = mode;
    this.emit();
  }
  bindAccounts(
    accounts: Array<{
      accountId: string | null;
      source: string;
      phase?: string;
      enabled?: boolean;
      lowerBound?: number | null;
    }>,
  ): void {
    const present = new Set(accounts.flatMap((account) => (account.accountId ? [account.accountId] : [])));
    for (const id of this.lifecycle.keys())
      if (!present.has(id) && ['slack', 'whatsapp', 'imessage'].includes(this.accountSources.get(id) ?? '')) {
        this.evictAccount(id);
        this.lifecycle.delete(id);
      }
    for (const account of accounts) {
      if (!account.accountId) continue;
      const signature = JSON.stringify([account.phase, account.enabled, account.lowerBound]);
      const previous = this.lifecycle.get(account.accountId);
      this.lifecycle.set(account.accountId, signature);
      this.accountSources.set(account.accountId, account.source);
      if (previous !== undefined && previous !== signature) this.invalidateSource(account.accountId);
      if (account.source !== 'slack' && account.source !== 'whatsapp' && account.source !== 'imessage') continue;
      if (
        account.phase === 'disconnecting' ||
        account.phase === 'removing' ||
        account.phase === 'deleting' ||
        account.phase === 'pending-delete' ||
        account.phase === 'cleanup-pending'
      )
        this.evictAccount(account.accountId);
      else if (this.hidden.delete(account.accountId)) this.invalidate([account.accountId]);
    }
  }
  evictAccount(accountId: string): void {
    if (this.hidden.has(accountId)) return;
    this.hidden.add(accountId);
    for (const scope of this.scopes.values()) {
      if (
        scope.scope.accountIds.length
          ? !scope.scope.accountIds.includes(accountId)
          : this.accountSources.has(accountId) &&
            !scope.scope.sources.includes(this.accountSources.get(accountId)! as ChatSource)
      )
        continue;
      for (const entry of scope.entries.values()) {
        entry.version++;
        entry.dirty = true;
        entry.first = null;
        if (entry.page)
          entry.page = {
            ...entry.page,
            items: entry.page.items.filter((row) => !this.rowAccounts(row).includes(accountId)),
            nextCursor: null,
          };
      }
    }
    this.emit();
  }
  private rowAccounts(row: Row): string[] {
    return 'accountId' in row
      ? [row.accountId]
      : row.target.kind === 'conversation'
        ? [row.target.conversation.accountId]
        : [];
  }
  invalidateSource(accountId: string): void {
    const source = this.accountSources.get(accountId);
    // Contact shortcuts ignore Chat account selection, including a new source before its summary arrives.
    if (source === 'google-contacts' || source === undefined) this.invalidate([], ['favorites']);
    if (source !== 'google-contacts') this.invalidate([accountId], source === undefined ? ['recent'] : undefined);
  }
  invalidate(accountIds: string[] = [], sections: RailSection[] = ['recent', 'favorites']): void {
    for (const { scope, entries } of this.scopes.values()) {
      const relevant =
        !accountIds.length ||
        accountIds.some((id) =>
          scope.accountIds.length
            ? scope.accountIds.includes(id)
            : !this.accountSources.has(id) || scope.sources.includes(this.accountSources.get(id)! as ChatSource),
        );
      if (!relevant) continue;
      for (const [id, entry] of entries)
        if (sections.includes(id.split(':')[0] as RailSection)) {
          entry.version++;
          entry.dirty = true;
        }
    }
    this.emit();
    if (this.timer === null)
      this.timer = setTimeout(() => {
        this.timer = null;
        const current = this.scopes.get(this.active);
        if (current)
          for (const [id, entry] of current.entries)
            if (entry.dirty && this.listeners.size) {
              const [section, mode] = id.split(':');
              void this.ensure(
                current.scope,
                section as RailSection,
                mode as RailMode,
                false,
                entry.page ? 'background' : 'foreground',
              );
            }
      }, 80);
  }
  /**
   * A committed favorite change shows in the rail at once: Favorites re-read on the foreground lane, without the
   * invalidation debounce and without waiting for a background read in flight, which background work can delay
   * by seconds. The superseded read's reply is fenced by the version that `invalidate` advanced.
   */
  favoritesChanged(accountIds: string[] = []): void {
    this.invalidate(accountIds, ['favorites']);
    const current = this.scopes.get(this.active);
    if (!current || !this.listeners.size) return;
    for (const [id, entry] of current.entries) {
      const [section, mode] = id.split(':');
      if (section === 'favorites' && entry.dirty)
        void this.ensure(current.scope, 'favorites', mode as RailMode, false, 'foreground', true);
    }
  }
  ensure(
    scope: ChatScope,
    section: RailSection,
    mode: RailMode = 'recent',
    more = false,
    lane?: 'foreground' | 'background',
    supersede = false,
  ): Promise<void> {
    const entry = this.entry(scope, section, mode),
      owner = this.scopes.get(navigationScopeKey(scope));
    if (entry.pending && !supersede) return entry.pending;
    if (!more && !entry.dirty && entry.page) return Promise.resolve();
    const cursor = more && !entry.dirty ? (entry.page?.nextCursor ?? undefined) : undefined;
    if (more && !cursor) return Promise.resolve();
    const requestLane = lane ?? (entry.page && !more ? 'background' : 'foreground');
    const version = entry.version;
    entry.loading = true;
    entry.error = '';
    entry.dirty = false;
    const work = async (): Promise<void> => {
      try {
        const page = await this.read(normalizedChatScope(scope), section, mode, cursor, requestLane);
        if (page.items.length > 50) throw new Error('invalid-chat-page');
        if (this.disposed || entry.version !== version || this.scopes.get(navigationScopeKey(scope)) !== owner) return;
        const allowed = page.items.filter(
          (row) =>
            ('source' in row
              ? scope.sources.includes(row.source)
              : row.target.kind !== 'conversation' || scope.sources.includes(row.target.conversation.source)) &&
            this.rowAccounts(row).every(
              (id) => !this.hidden.has(id) && (!scope.accountIds.length || scope.accountIds.includes(id)),
            ),
        );
        entry.page = { ...page, items: cursor && entry.page ? [...entry.page.items, ...allowed] : allowed };
        if (!cursor) entry.first = { count: allowed.length, nextCursor: page.nextCursor };
      } catch (error) {
        if (entry.version !== version || this.disposed) return;
        if (cursor && error instanceof Error && error.message.includes('chat-cursor-stale')) {
          entry.version++;
          entry.dirty = true;
        } else entry.error = 'Navigation unavailable. Retry to refresh.';
      } finally {
        // A superseded read leaves the entry to the read that replaced it.
        if (entry.pending === request) {
          entry.loading = false;
          entry.pending = null;
          this.emit();
          if (entry.dirty && !this.disposed && this.scopes.get(navigationScopeKey(scope)) === owner)
            void this.ensure(scope, section, mode, false, entry.page ? 'background' : 'foreground');
        }
      }
    };
    const request: Promise<void> = Promise.resolve().then(work);
    entry.pending = request;
    this.emit();
    return request;
  }
  retry(scope: ChatScope, section: RailSection, mode: RailMode): Promise<void> {
    const entry = this.entry(scope, section, mode);
    entry.dirty = true;
    return this.ensure(scope, section, mode, false, 'foreground');
  }
  /** Returns a paged list to its first page without a read; a read in flight is fenced and page 1 re-read. */
  firstPage(scope: ChatScope, section: RailSection, mode: RailMode = 'recent'): void {
    this.collapse(this.entry(scope, section, mode));
    this.emit();
  }
  private collapse(entry: RailEntry | undefined): void {
    if (!entry?.page || !entry.first) return;
    if (entry.pending) {
      entry.version++;
      entry.dirty = true;
    }
    entry.page = {
      ...entry.page,
      items: entry.page.items.slice(0, entry.first.count),
      nextCursor: entry.first.nextCursor,
    };
  }
  /** A mute expiry passed: rows re-render their mute signs. Favorites have no clock (REV-19). */
  clockChanged(): void {
    this.emit();
  }
  nextMuteExpiry(now: number): number | null {
    let next = Infinity;
    for (const scope of this.scopes.values())
      for (const entry of scope.entries.values())
        for (const row of entry.page?.items ?? [])
          if (row.mute?.state === 'until' && row.mute.until > now) next = Math.min(next, row.mute.until);
    return Number.isFinite(next) ? next : null;
  }
  resume(): void {
    this.disposed = false;
  }
  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.listeners.clear();
  }
}
export function readNavigationPage(
  scope: ChatScope,
  section: RailSection,
  mode: RailMode,
  cursor?: string,
  lane: 'foreground' | 'background' = 'foreground',
): Promise<ChatPage<Row>> {
  const request = { scope, ...(cursor ? { cursor } : {}) };
  const reader = lane === 'background' ? brief('background') : brief();
  if (section === 'recent')
    return reader.chatConversations({
      ...request,
      kinds: ['channel', 'private', 'direct', 'group'],
      order: mode === 'recent' ? 'recent' : 'alphabetical',
    });
  return reader.chatFavorites(request);
}
