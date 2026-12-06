/**
 * The per-source reaction writers (add-emoji-reactions-and-picker D1): main's registry of the code that sends an
 * accepted reaction request to Slack or WhatsApp. runtime.ts holds the one registry. A source with no registered
 * writer takes no reaction: the IPC handler refuses a request with `helper-unavailable`, and the live details show
 * the same reason.
 *
 * Writer contract:
 *
 * - Registration. A writer registers one time when its source's runtime starts:
 *   `const unregister = reactionWriters.register({ source: 'slack', dispatch, canReact });`
 *   Call `unregister()` when the writer stops.
 * - Accept. The IPC handler (src/main/ipc/messageReactions.ts) validates the target, accepts the row in the journal
 *   and announces it. Then it calls `dispatch(row)` one time for each new row, after the accept commits.
 * - Settle. The writer owns the row from `dispatch` on. It claims the row first (`claimReactionRequest`; a null claim
 *   means "do not send") and settles it (`settleReactionRequest`) with the outcome: `confirmed` after the source's
 *   read-back is stored, `unconfirmed` when Brief cannot know the result, `{ failed: reason }` when the source refused
 *   it or Brief did not send it. Recovery after a relaunch settles too. Nothing sends a request two times.
 * - Announce. After each settle, and after each other change of a record's requests or stored reactions, the writer
 *   calls `reactionWriters.announce(recordId)`. That is the `onMessageReactionsChanged` event that the handler sends.
 * - `dispatch` must not throw. When it throws, the handler settles the row `failed` with `not-dispatched`.
 * - `canReact(db, recordId)` must cover the account state (enabled, idle, signed in or linked, the helper store at the
 *   needed version) and the source's own rules (for Slack, an archived conversation or one the user is not a member
 *   of). The handler checks the record, its deletion mark and requireChatAccount itself. `canReact` runs on main for
 *   each live message of a reader page and before each accept.
 * - `canReact` must not throw and must be cheap: no helper process, no network, a few indexed rows for each message,
 *   and account facts cached across one page. The live detail overlay still catches a throw and shows that message
 *   as `helper-unavailable`, so one writer cannot break a reader page.
 */
import type { Db } from '../../db/index';
import type { ReactionRequestRow } from '../../db/reactions/reactionRequests';
import type { ChatMessage } from '../../shared/web/chat';
import type { ReactionAvailability } from '../../shared/web/messageReactions';
import type { InspectionDetail } from '../../shared/web/sourceInspection';

export type ReactionSource = 'slack' | 'whatsapp';
export interface ReactionWriter {
  source: ReactionSource;
  /** Send an accepted request. Called one time for each new row, after the accept commits. Must not throw. */
  dispatch(row: ReactionRequestRow): void;
  /** Whether the user can react to this live record now, else why not. */
  canReact(db: Db, recordId: string): ReactionAvailability;
}
export interface ReactionWriterRegistry {
  /** Registers the source's writer, replacing an earlier one. The returned function removes it again. */
  register(writer: ReactionWriter): () => void;
  writer(source: ReactionSource): ReactionWriter | null;
  /** The writer's answer for a record, or `helper-unavailable` when the source has no writer. */
  canReact(db: Db, source: ReactionSource, recordId: string): ReactionAvailability;
  /** `onMessageReactionsChanged` for this record, to every Brief window. The handler and the writers share it. */
  announce(recordId: string): void;
}

const HELPER_UNAVAILABLE: ReactionAvailability = { ok: false, reason: 'helper-unavailable' };

export function createReactionWriterRegistry(deps: { announce(recordId: string): void }): ReactionWriterRegistry {
  const writers = new Map<ReactionSource, ReactionWriter>();
  return {
    register(writer) {
      writers.set(writer.source, writer);
      return () => {
        if (writers.get(writer.source) === writer) writers.delete(writer.source);
      };
    },
    writer: (source) => writers.get(source) ?? null,
    canReact(db, source, recordId) {
      const writer = writers.get(source);
      return writer ? writer.canReact(db, recordId) : HELPER_UNAVAILABLE;
    },
    announce: (recordId) => deps.announce(recordId),
  };
}

/**
 * A live Slack or WhatsApp detail with `canReact` set from the registry. Every other detail is returned unchanged. A
 * frozen Ask copy never passes here, so it has no `canReact`.
 */
export function withReactionAvailability<D extends InspectionDetail>(
  registry: ReactionWriterRegistry,
  db: Db | null | undefined,
  detail: D,
): D {
  if (detail.source !== 'slack' && detail.source !== 'whatsapp') return detail;
  let canReact: ReactionAvailability = HELPER_UNAVAILABLE;
  try {
    if (db) canReact = registry.canReact(db, detail.source, detail.id);
  } catch {
    // A writer broke its contract (canReact must not throw): this message takes no reaction, the page still reads.
  }
  return { ...detail, canReact };
}

/** A live message detail overlay, as main applies it to every reader host (add-emoji-reactions-and-picker D2). */
export type LiveMessageDetail = <D extends NonNullable<ChatMessage['detail']>>(detail: D) => D;

/** Each message's detail through the overlay; a message without a detail (abbreviated) is unchanged. */
export function overlayMessageDetails(messages: ChatMessage[], overlay: LiveMessageDetail | undefined): ChatMessage[] {
  return overlay ? messages.map((m) => (m.detail ? { ...m, detail: overlay(m.detail) } : m)) : messages;
}
