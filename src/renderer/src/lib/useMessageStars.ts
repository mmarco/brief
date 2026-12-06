/**
 * The window's exact-message star states (complete-uat-ws03-chat-threads-stars D8): one store for every mounted Star
 * control. Mounted rows' record ids are read through the reader's `messageStarStates`, coalesced per frame and at most
 * MESSAGE_STAR_BATCH ids a read; every mounted id is read again on the Inbox `stars` change and on a committed source
 * change (a provider check may have adopted the source's own star, D6). A Star or Unstar is drawn
 * at once and kept until main commits it; the committed state then wins. A sync failure is a committed state (Not
 * synced), so nothing reverts it. Only a failed commit (the choice was never saved) restores the stored state and
 * offers Retry. Mount and reveal read state only; a write happens only on the user's Star, Unstar or Retry.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { brief } from './brief.js';
import { MESSAGE_STAR_BATCH, type MessageStarState } from '../../../shared/web/messageStars';

export interface MessageStarView {
  /** The stored state; null until the first read answers (or while it fails). */
  state: MessageStarState | null;
  /** The starred value drawn now: a pending choice's, else the stored state's. */
  starred: boolean;
  /** A Star, Unstar or Retry is being committed by main. */
  committing: boolean;
  /** The last choice could not be saved; Retry saves it again. */
  failed: boolean;
}

interface Entry {
  watchers: number;
  view: MessageStarView;
  /** The choice being committed, or a failed commit's choice kept for Retry. */
  choice: boolean | null;
  /** Only the newest commit may settle an entry. */
  ticket: number;
  /** The newest read asked for this id; an older read's answer is dropped. */
  asked: number;
}

const EMPTY: MessageStarView = { state: null, starred: false, committing: false, failed: false };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const queued = new Set<string>();
let scheduled = false,
  reads = 0,
  offStars: (() => void) | undefined,
  offSources: (() => void) | undefined;

function emit(): void {
  for (const listener of listeners) listener();
}
function update(entry: Entry, change: Partial<MessageStarView>): void {
  const next = { ...entry.view, ...change };
  // A choice being committed is drawn at once; a failed commit draws the stored state again.
  next.starred = next.committing && entry.choice !== null ? entry.choice : (next.state?.starred ?? false);
  entry.view = next;
  emit();
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  const run = (): void => {
    scheduled = false;
    void flush();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}
function request(id: string): void {
  queued.add(id);
  schedule();
}

async function flush(): Promise<void> {
  const ids = [...queued].filter((id) => entries.has(id));
  queued.clear();
  for (let start = 0; start < ids.length; start += MESSAGE_STAR_BATCH) {
    const batch = ids.slice(start, start + MESSAGE_STAR_BATCH);
    const seq = ++reads;
    for (const id of batch) entries.get(id)!.asked = seq;
    void (async () => {
      let states: MessageStarState[];
      try {
        states = await brief().messageStarStates(batch);
      } catch {
        return; // The control stays as it was; the next `stars` change reads again.
      }
      for (const state of states) {
        const entry = entries.get(state.recordId);
        if (!entry || entry.asked !== seq) continue;
        update(entry, { state });
      }
    })();
  }
}

function rereadMounted(): void {
  for (const id of entries.keys()) queued.add(id);
  schedule();
}
function listen(): void {
  if (offStars || offSources) return;
  // A window without the bridge (a test of an unrelated host) reads and hears nothing.
  offStars = brief()?.onInboxLocalChanged?.((change) => {
    if (change.kind === 'stars') rereadMounted();
  });
  // A check that committed records may have changed a provider's own star (Gmail's STARRED label): coalesced per
  // frame, mounted rows only.
  offSources = brief()?.onSourceDataChanged?.(() => rereadMounted());
}
function unlisten(): void {
  offStars?.();
  offSources?.();
  offStars = undefined;
  offSources = undefined;
}

function watch(id: string): () => void {
  let entry = entries.get(id);
  if (!entry) {
    entry = { watchers: 0, view: EMPTY, choice: null, ticket: 0, asked: 0 };
    entries.set(id, entry);
    request(id);
  }
  entry.watchers += 1;
  listen();
  return () => {
    const current = entries.get(id);
    if (!current) return;
    current.watchers -= 1;
    // A recycled row's id leaves the store; a commit still in flight settles nothing once it is gone.
    if (current.watchers <= 0) entries.delete(id);
    if (entries.size === 0) unlisten();
  };
}

async function commit(id: string, choice: boolean, send: () => Promise<MessageStarState>): Promise<void> {
  const entry = entries.get(id);
  if (!entry) return;
  const ticket = ++entry.ticket;
  entry.choice = choice;
  update(entry, { committing: true, failed: false });
  try {
    const state = await send();
    const now = entries.get(id);
    if (!now || now.ticket !== ticket) return;
    now.choice = null;
    // The committed state is newer than any read still in flight; their answers are dropped.
    now.asked = ++reads;
    update(now, { state, committing: false, failed: false });
  } catch {
    const now = entries.get(id);
    if (!now || now.ticket !== ticket) return;
    update(now, { committing: false, failed: true });
  }
}

/** Star or Unstar from the drawn state. */
function toggle(id: string): void {
  const entry = entries.get(id);
  if (!entry || !entry.view.state) return;
  const next = !entry.view.starred;
  void commit(id, next, () => brief().setMessageStar(id, next));
}

/** A failed commit saves its choice again; a Not synced star asks main to send its current choice once. */
function retry(id: string): void {
  const entry = entries.get(id);
  if (!entry) return;
  if (entry.view.failed && entry.choice !== null) {
    const choice = entry.choice;
    void commit(id, choice, () => brief().setMessageStar(id, choice));
    return;
  }
  if (entry.view.state?.sync !== 'not-synced') return;
  void commit(id, entry.view.state.starred, () => brief().retryMessageStar(id));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** One message's star, read while mounted. A null id reads nothing. */
export function useMessageStar(recordId: string | null): MessageStarView & { toggle(): void; retry(): void } {
  useEffect(() => (recordId ? watch(recordId) : undefined), [recordId]);
  const view = useSyncExternalStore(subscribe, () => (recordId ? (entries.get(recordId)?.view ?? EMPTY) : EMPTY));
  const onToggle = useCallback(() => {
    if (recordId) toggle(recordId);
  }, [recordId]);
  const onRetry = useCallback(() => {
    if (recordId) retry(recordId);
  }, [recordId]);
  return { ...view, toggle: onToggle, retry: onRetry };
}

/** Tests start each case with an empty store. */
export function resetMessageStarsForTests(): void {
  entries.clear();
  queued.clear();
  listeners.clear();
  scheduled = false;
  unlisten();
}
