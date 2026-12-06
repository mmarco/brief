/**
 * The renderer side of a reaction request (add-emoji-reactions-and-picker D2, D6). The renderer sends only the record
 * ID, the emoji and the action that the user chose, with a new request ID; main resolves the account and the target.
 * A message view uses `useMessageReaction` for its React action, its add-reaction control and its chip details, and
 * `useMessageReactionsChanged` to read its record again when main announces a change of that record's requests.
 *
 * Nothing here sends on mount, reveal or focus. A request leaves only from `react` or `dismiss`, which the view calls
 * from the user's own pick or Dismiss. A failed or refused request is never sent again by this code.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief, type BriefApi } from './brief.js';
import type {
  MessageReactionArgs,
  MessageReactionResult,
  ReactionEmoji,
  ReactionReason,
} from '../../../shared/web/messageReactions';

/** Send one reaction action that the user chose. Call it only from the user's own pick or Dismiss. */
export function requestMessageReaction(args: MessageReactionArgs): Promise<MessageReactionResult> {
  return brief().messageReactionAction(args);
}

/** A request that main refused before it reached the journal, kept for the view's failure line. */
export interface ReactionRefusal {
  emoji: ReactionEmoji;
  reason: ReactionReason;
}

export interface MessageReactionControl {
  /** Request one add or remove with a new request ID. Resolves when main answers; never rejects. */
  react(emoji: ReactionEmoji, action: 'add' | 'remove'): Promise<MessageReactionResult>;
  /** Dismiss a failed or not-confirmed request by its own request ID. Sends nothing to the source. */
  dismiss(requestId: string, emoji: ReactionEmoji): Promise<MessageReactionResult>;
  /** The last refusal of `react`, until the next choice or `clearRefusal`. */
  refusal: ReactionRefusal | null;
  clearRefusal(): void;
}

/** The request and refusal state of one record's reaction controls. */
export function useMessageReaction(recordId: string): MessageReactionControl {
  const [refusal, setRefusal] = useState<ReactionRefusal | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const send = useCallback(async (args: MessageReactionArgs): Promise<MessageReactionResult> => {
    let result: MessageReactionResult;
    try {
      result = await requestMessageReaction(args);
    } catch {
      // main answers a failure that is not a refusal with a code only: the reaction was not sent.
      result = { ok: false, reason: 'not-dispatched' };
    }
    if (live.current) setRefusal(result.ok ? null : { emoji: args.emoji, reason: result.reason });
    return result;
  }, []);
  const react = useCallback(
    (emoji: ReactionEmoji, action: 'add' | 'remove') => {
      setRefusal(null);
      return send({ requestId: crypto.randomUUID(), recordId, emoji, action });
    },
    [recordId, send],
  );
  const dismiss = useCallback(
    (requestId: string, emoji: ReactionEmoji) => send({ requestId, recordId, emoji, action: 'dismiss' }),
    [recordId, send],
  );
  const clearRefusal = useCallback(() => setRefusal(null), []);
  return { react, dismiss, refusal, clearRefusal };
}

/** Every mounted view's callback, by record ID. One IPC listener serves them all while one is mounted. */
const watchers = new Map<string, Set<() => void>>();
const anyWatchers = new Set<(recordId: string) => void>();
let off: (() => void) | undefined;

function connect(): void {
  if (off) return;
  // A partial test bridge can lack the event; the preload always has it.
  const subscribe = (brief() as Partial<BriefApi> | undefined)?.onMessageReactionsChanged;
  if (typeof subscribe !== 'function') return;
  off = subscribe(({ recordId }) => {
    for (const listener of [...(watchers.get(recordId) ?? [])]) listener();
    for (const listener of [...anyWatchers]) listener(recordId);
  });
}
function disconnect(): void {
  if (watchers.size || anyWatchers.size) return;
  off?.();
  off = undefined;
}

/** Listen to every record's reaction change; a view with many records filters by the IDs it shows. */
export function onMessageReactionsChange(listener: (recordId: string) => void): () => void {
  anyWatchers.add(listener);
  connect();
  return () => {
    anyWatchers.delete(listener);
    disconnect();
  };
}

/** Call `onChange` when main announces a change of this record's reaction requests, and for no other record. */
export function useMessageReactionsChanged(recordId: string | null | undefined, onChange: () => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!recordId) return;
    const listener = (): void => latest.current();
    let set = watchers.get(recordId);
    if (!set) watchers.set(recordId, (set = new Set()));
    set.add(listener);
    connect();
    return () => {
      set.delete(listener);
      if (!set.size) watchers.delete(recordId);
      disconnect();
    };
  }, [recordId]);
}

export function resetMessageReactionsForTests(): void {
  watchers.clear();
  anyWatchers.clear();
  off?.();
  off = undefined;
}
