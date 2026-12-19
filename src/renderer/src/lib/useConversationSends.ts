import { useEffect, useState } from 'react';
import type { ChatDraft, ChatSendDismissal } from '../../../shared/web/chat';
import type { ImessageBatch, ImessagePartState } from '../../../shared/web/imessageSend';
import type { SlackSendAttempt, SlackSendState } from '../../../shared/web/slackSend';
import type { SourceKind } from '../../../shared/web/sourceDescriptors';
import type {
  WhatsappBatch,
  WhatsappGroupCreationResult,
  WhatsappOperation,
  WhatsappOperationState,
} from '../../../shared/web/whatsappSend';
import { brief } from './brief';

/** The delivery state a conversation shows under one sent part (messaging-polish D4). */
export type ConversationSendState = 'sending' | 'sent' | 'not-sent' | 'uncertain' | 'waiting';

/** One part of a send from Brief, read from its source's own send store. */
export interface ConversationSend {
  partId: string;
  source: SourceKind;
  /** When Brief authorized the part's send. Parts of one batch keep their batch order. */
  dispatchedAt: number;
  /** The stored native identity: WhatsApp message id, iMessage GUID or Slack `ts`. */
  nativeMessageId: string | null;
  state: ConversationSendState;
  /** The service the source names, such as iMessage or SMS; null where the source has one service. */
  service: string | null;
  /** The WhatsApp or iMessage batch, or the Slack attempt. */
  batchId: string;
  revision: number;
  accountId: string;
  draftId: string;
  kind: 'text' | 'file' | 'create-group';
  /** What the part sends, as the send store holds it: its text, or its file's name. Null when the store has none. */
  text: string | null;
  filename: string | null;
  /** The source's failure code. Only SentMessageState turns it into words; a code never reaches the page. */
  errorCode: string | null;
  /** A later part replaced this one (Retry or Send again). It keeps its state and offers no action of its own. */
  superseded: boolean;
  /**
   * Set on the last shown part of a batch that is not replaced, when the batch has parts that never left Brief:
   * Send remaining and Cancel remaining show under it. `after-check`: WhatsApp sends the rest only after every
   * earlier part is sent, so Send remaining waits.
   */
  remaining: 'none' | 'ready' | 'after-check';
  /**
   * The batch still has work that never left Brief: parts waiting to send, or a Messages part refused before it ran.
   * Its parts offer no Dismiss until that work is sent or cancelled, so Send remaining and Cancel remaining stay.
   */
  batchUnsent: boolean;
  /** Slack: the post is acknowledged but not yet in the imported history; Sync sent message reads it. */
  syncPending: boolean;
  /**
   * The part is Not sent or Not confirmed, and its draft still exists and cannot send because of it. Such a part never
   * hides: dismissal and upgrade rows are ignored for it, and it offers no Dismiss, so its Check, Send again or Retry
   * stay reachable. Once the draft is gone or unblocked, hiding applies as before (messaging-polish D9).
   */
  blocksDraft: boolean;
  /** A WhatsApp group creation: its membership result and any group the user chose after an uncertain creation. */
  group?: { result: WhatsappGroupCreationResult | null; userSelectedGroupJid: string | null };
}

export interface ConversationSendRef {
  source: SourceKind;
  accountId: string;
  nativeConversationId: string;
  /** Slack: the thread whose replies to read. Without it, only sends to the conversation's own history are read. */
  parentId?: string | null;
}
/** The sends of one draft: New message shows them while the conversation identity is unknown (chat-navigation). */
export interface DraftSendRef {
  source: SourceKind;
  accountId: string;
  draftId: string;
}
type SendScope = ({ kind: 'conversation' } & ConversationSendRef) | ({ kind: 'draft' } & DraftSendRef);

/**
 * The newest sends of the conversation or draft per source. This covers the sends that D9 shows; an older unresolved
 * send beyond this page of a very busy conversation does not show here.
 */
const LIMIT = 50;
/** One more read after a failed read, so a passing error never hides an unresolved part until the next change. */
const RETRY_MS = 2_000;

const WHATSAPP_STATE: Record<Exclude<WhatsappOperationState, 'cancelled'>, ConversationSendState> = {
  prepared: 'waiting',
  waiting: 'waiting',
  uploading: 'sending',
  sending: 'sending',
  sent: 'sent',
  'failed-before-dispatch': 'not-sent',
  uncertain: 'uncertain',
};
const IMESSAGE_STATE: Record<Exclude<ImessagePartState, 'cancelled'>, ConversationSendState> = {
  prepared: 'waiting',
  dispatching: 'sending',
  accepted: 'sent',
  observed: 'sent',
  'failed-before-dispatch': 'not-sent',
  uncertain: 'uncertain',
};
const SLACK_STATE: Record<SlackSendState, ConversationSendState> = {
  prepared: 'waiting',
  waiting: 'waiting',
  dispatching: 'sending',
  acknowledged: 'sent',
  rejected: 'not-sent',
  uncertain: 'uncertain',
};
/** A part Messages refused before it ran: Send remaining is its recovery, not Retry. */
const IMESSAGE_AUTOMATION_DENIED = 'imessage-automation-denied';

/**
 * Which parts of one batch show, and under which part its Send remaining and Cancel remaining show.
 * - Parts that left Brief show. Parts that never left it stay behind Send remaining.
 * - When no shown part is left that a later part did not replace, the waiting parts show themselves.
 * - The controls go under the last shown part that is not replaced, so a replaced part never hides them.
 */
function layout<T>(
  parts: T[],
  waiting: (part: T) => boolean,
  replaced: (part: T) => boolean,
): { shown: T[]; anchor: T | undefined } {
  const left = parts.filter((part) => !waiting(part));
  const shown = left.some((part) => !replaced(part)) ? left : parts;
  return { shown, anchor: [...shown].reverse().find((part) => !replaced(part)) };
}

function whatsappSends(batches: WhatsappBatch[]): ConversationSend[] {
  const all = batches.flatMap((batch) => batch.operations);
  const replaced = new Set(all.flatMap((part) => (part.lineage ? [part.lineage.parentOperationId] : [])));
  // A slot is sent when its part or any later attempt of it is sent: main's rule for Send remaining.
  const slotSent = (part: WhatsappOperation): boolean => {
    const root = part.lineage?.rootOperationId ?? part.id;
    return all.some(
      (other) => (other.id === root || other.lineage?.rootOperationId === root) && other.state === 'sent',
    );
  };
  return batches.flatMap((batch) => {
    // A replaced part that never left Brief says nothing its successor does not: it leaves the list.
    const parts = batch.operations.filter(
      (part) => part.state !== 'cancelled' && !(replaced.has(part.id) && part.state === 'failed-before-dispatch'),
    );
    const isWaiting = (part: WhatsappOperation): boolean => part.state === 'prepared' || part.state === 'waiting';
    const { shown, anchor } = layout(parts, isWaiting, (part) => replaced.has(part.id));
    const unsent = parts.filter(isWaiting);
    const firstUnsent = Math.min(...unsent.map((part) => part.partIndex));
    const remaining: ConversationSend['remaining'] =
      !unsent.length || parts.some((part) => part.state === 'sending' || part.state === 'uploading')
        ? 'none'
        : batch.operations.some((part) => part.partIndex < firstUnsent && !slotSent(part))
          ? 'after-check'
          : 'ready';
    return shown.map((part): ConversationSend => ({
      partId: part.id,
      source: 'whatsapp',
      dispatchedAt: batch.createdAt ?? 0,
      nativeMessageId: part.nativeMessageId,
      state: WHATSAPP_STATE[part.state as Exclude<WhatsappOperationState, 'cancelled'>],
      service: null,
      batchId: batch.id,
      revision: batch.revision,
      accountId: batch.accountId,
      draftId: batch.draftId,
      kind: part.kind,
      text: part.text ?? null,
      filename: part.filename ?? null,
      errorCode: part.errorCode,
      superseded: replaced.has(part.id),
      remaining: part === anchor ? remaining : 'none',
      batchUnsent: unsent.length > 0,
      syncPending: false,
      blocksDraft: false,
      ...(part.kind === 'create-group'
        ? { group: { result: part.groupResult ?? null, userSelectedGroupJid: part.userSelectedGroupJid ?? null } }
        : {}),
    }));
  });
}

function imessageSends(batches: ImessageBatch[]): ConversationSend[] {
  return batches.flatMap((batch) => {
    const replaced = new Set(batch.parts.flatMap((part) => (part.predecessorId ? [part.predecessorId] : [])));
    const parts = batch.parts.filter(
      (part) => part.state !== 'cancelled' && !(replaced.has(part.id) && part.state === 'failed-before-dispatch'),
    );
    const { shown, anchor } = layout(
      parts,
      (part) => part.state === 'prepared',
      (part) => replaced.has(part.id),
    );
    const denied = parts.some(
      (part) =>
        !replaced.has(part.id) &&
        part.state === 'failed-before-dispatch' &&
        part.errorCode === IMESSAGE_AUTOMATION_DENIED,
    );
    // Messages never waits on an uncertain part: Send remaining leaves it untouched (imessage-sending).
    const remaining: ConversationSend['remaining'] =
      !parts.some((part) => part.state === 'dispatching') && (parts.some((part) => part.state === 'prepared') || denied)
        ? 'ready'
        : 'none';
    const unsent = denied || parts.some((part) => part.state === 'prepared');
    const service = batch.service === 'sms' ? 'SMS' : 'iMessage';
    return shown.map((part): ConversationSend => ({
      partId: part.id,
      source: 'imessage',
      dispatchedAt: part.createdAt,
      nativeMessageId: part.nativeGuid,
      state: IMESSAGE_STATE[part.state as Exclude<ImessagePartState, 'cancelled'>],
      service,
      batchId: batch.id,
      revision: batch.revision,
      accountId: batch.accountId,
      draftId: batch.draftId,
      kind: part.kind,
      text: part.kind === 'text' ? batch.body : null,
      filename: part.file?.filename ?? null,
      errorCode: part.errorCode,
      superseded: replaced.has(part.id),
      remaining: part === anchor ? remaining : 'none',
      batchUnsent: unsent,
      syncPending: false,
      blocksDraft: false,
    }));
  });
}

function slackSends(attempts: SlackSendAttempt[]): ConversationSend[] {
  const replaced = new Set(attempts.flatMap((attempt) => (attempt.predecessorId ? [attempt.predecessorId] : [])));
  return attempts
    .filter((attempt) => !(replaced.has(attempt.id) && attempt.state === 'rejected'))
    .map((attempt): ConversationSend => ({
      partId: attempt.id,
      source: 'slack',
      dispatchedAt: attempt.createdAt,
      nativeMessageId: attempt.receipt?.ts ?? null,
      state: SLACK_STATE[attempt.state],
      service: null,
      batchId: attempt.id,
      revision: attempt.draftRevision,
      accountId: attempt.accountId,
      draftId: attempt.draftId,
      kind: 'text',
      text: attempt.body,
      filename: null,
      errorCode: attempt.error,
      superseded: replaced.has(attempt.id),
      remaining: 'none',
      // An attempt is its own batch: one that has not left Brief is Not sent yet, which offers no Dismiss.
      batchUnsent: false,
      syncPending: attempt.state === 'acknowledged' && !attempt.published,
      blocksDraft: false,
    }));
}

/** The sources whose parts a user can dismiss: the send stores this hook reads (messaging-polish D9). */
type DismissableSource = 'whatsapp' | 'imessage' | 'slack';
const isDismissable = (source: SourceKind): source is DismissableSource =>
  source === 'whatsapp' || source === 'imessage' || source === 'slack';
/** The most part ids one dismissal read asks about (the IPC bound). */
const DISMISSAL_CHUNK = 1000;
/** A window event: a part was dismissed in this window, so each send list reads again. */
const SEND_DISMISSED = 'brief:chat-send-dismissed';

/**
 * Leave out the dismissed parts. A part from before the update (`upgrade`) never shows. A part the user dismissed
 * still shows while it carries its batch's Send remaining and Cancel remaining, so Dismiss never strands a batch's
 * remaining work: it can carry them only when the batch gained that work after the dismissal. A part that blocks its
 * live draft always shows, whatever its dismissal reason.
 */
export function withoutDismissed(
  sends: readonly ConversationSend[],
  dismissed: ReadonlyMap<string, ChatSendDismissal['reason']>,
): ConversationSend[] {
  return sends.filter((send) => {
    const reason = dismissed.get(send.partId);
    return reason === undefined || send.blocksDraft || (reason === 'user' && send.remaining !== 'none');
  });
}

/**
 * Whether a Not sent or Not confirmed part keeps its draft from sending, as the composer and main decide it:
 * - Slack: main refuses every new send from a draft with an uncertain attempt, whatever its revision.
 * - Every source: a failed or uncertain part of the draft's current revision blocks Send until the user acts on it.
 */
function blocksLiveDraft(send: ConversationSend, draft: ChatDraft | null): boolean {
  if (!draft || draft.source !== send.source) return false;
  return draft.revision === send.revision || (send.source === 'slack' && send.state === 'uncertain');
}

/**
 * Mark the parts that block their live draft. Only a Not sent or Not confirmed part that no later part replaced can
 * block. A failed draft read counts as blocked: the part stays reachable and offers no Dismiss.
 */
async function markDraftBlocks(sends: readonly ConversationSend[]): Promise<ConversationSend[]> {
  const candidate = (send: ConversationSend): boolean =>
    !send.superseded && (send.state === 'uncertain' || send.state === 'not-sent');
  const draftIds = [...new Set(sends.filter(candidate).map((send) => send.draftId))];
  if (!draftIds.length) return [...sends];
  const reads = brief('background');
  const drafts = new Map(
    await Promise.all(
      draftIds.map(async (draftId) => {
        try {
          return [draftId, await reads.chatDraft(draftId)] as const;
        } catch {
          return [draftId, undefined] as const;
        }
      }),
    ),
  );
  return sends.map((send) => {
    if (!candidate(send)) return send;
    const draft = drafts.get(send.draftId);
    return { ...send, blocksDraft: draft === undefined || blocksLiveDraft(send, draft) };
  });
}

/** The dismissed parts among the shown parts, with their reasons. Nothing to show asks nothing. */
async function dismissedOf(
  source: SourceKind,
  sends: readonly ConversationSend[],
): Promise<Map<string, ChatSendDismissal['reason']>> {
  const hidden = new Map<string, ChatSendDismissal['reason']>();
  if (!sends.length || !isDismissable(source)) return hidden;
  const ids = sends.map((send) => send.partId);
  for (let start = 0; start < ids.length; start += DISMISSAL_CHUNK) {
    const operationIds = ids.slice(start, start + DISMISSAL_CHUNK);
    for (const row of await brief('background').dismissedChatSends({ source, operationIds }))
      hidden.set(row.operationId, row.reason);
  }
  return hidden;
}

/**
 * Hide one Not sent or Not confirmed part from every later visit (messaging-polish D9). Main writes only the
 * dismissal: nothing is sent, cancelled or changed, and no draft is released. Each send list in this window then
 * reads again.
 */
export async function dismissConversationSend(send: Pick<ConversationSend, 'source' | 'partId'>): Promise<void> {
  if (!isDismissable(send.source)) return;
  await brief().dismissChatSend({ source: send.source, operationId: send.partId });
  window.dispatchEvent(new Event(SEND_DISMISSED));
}

async function readSends(scope: SendScope): Promise<ConversationSend[]> {
  const sends = await markDraftBlocks(await readStoreSends(scope));
  return withoutDismissed(sends, await dismissedOf(scope.source, sends));
}

async function readStoreSends(scope: SendScope): Promise<ConversationSend[]> {
  const reads = brief('background');
  const { accountId } = scope;
  const filter =
    scope.kind === 'conversation' ? { conversation: scope.nativeConversationId } : { draft: scope.draftId };
  switch (scope.source) {
    case 'whatsapp': {
      const page = await reads.whatsappBatches({
        accountId,
        ...(filter.conversation ? { targetJid: filter.conversation } : { draftId: filter.draft! }),
        limit: LIMIT,
      });
      return whatsappSends(
        page.rows.filter(
          (batch) =>
            batch.accountId === accountId &&
            (filter.conversation ? batch.targetJid === filter.conversation : batch.draftId === filter.draft),
        ),
      );
    }
    case 'imessage': {
      const page = await reads.imessageBatches({
        accountId,
        ...(filter.conversation ? { conversationGuid: filter.conversation } : { draftId: filter.draft! }),
        limit: LIMIT,
      });
      return imessageSends(
        page.items.filter(
          (batch) =>
            batch.accountId === accountId &&
            (filter.conversation
              ? // Main matches a direct-recipient batch to its one direct conversation (imessageSendReads).
                batch.target.kind === 'direct' || batch.target.guid === filter.conversation
              : batch.draftId === filter.draft),
        ),
      );
    }
    case 'slack': {
      const parentId = scope.kind === 'conversation' ? (scope.parentId ?? null) : null;
      const page = await reads.slackSendAttempts({
        accountId,
        ...(filter.conversation ? { conversationId: filter.conversation } : { draftId: filter.draft! }),
        limit: LIMIT,
      });
      return slackSends(
        page.items.filter(
          (attempt) =>
            attempt.accountId === accountId &&
            (filter.conversation
              ? // A thread reply belongs to its thread pane, not to the conversation's history.
                attempt.nativeConversationId === filter.conversation && attempt.parentId === parentId
              : attempt.draftId === filter.draft),
        ),
      );
    }
    default:
      return [];
  }
}

function onSendChanged(source: SourceKind, accountId: string, refresh: () => void): () => void {
  const matches = (change: { accountId: string }): void => {
    if (change.accountId === accountId) refresh();
  };
  switch (source) {
    case 'whatsapp':
      return brief().onWhatsappSendChanged(matches);
    case 'imessage':
      return brief().onImessageSendChanged(matches);
    case 'slack':
      return brief().onSlackSendChanged?.(matches) ?? (() => {});
    default:
      return () => {};
  }
}

function useSends(scope: SendScope | null, key: string): ConversationSend[] {
  const [sends, setSends] = useState<ConversationSend[]>([]);
  useEffect(() => {
    setSends([]);
    if (!scope) return;
    let live = true;
    let ticket = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const refresh = (again = true): void => {
      const mine = ++ticket;
      readSends(scope)
        .then((next) => {
          // Array sort is stable: parts of one batch keep their order.
          if (live && mine === ticket) setSends([...next].sort((a, b) => a.dispatchedAt - b.dispatchedAt));
        })
        .catch(() => {
          // A failed read keeps the last list. It reads once more, so an unresolved part does not stay hidden.
          if (live && again && mine === ticket) retry = setTimeout(() => refresh(false), RETRY_MS);
        });
    };
    refresh();
    const unsubscribe = onSendChanged(scope.source, scope.accountId, () => refresh());
    const dismissed = (): void => refresh();
    window.addEventListener(SEND_DISMISSED, dismissed);
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
      unsubscribe();
      window.removeEventListener(SEND_DISMISSED, dismissed);
    };
    // The key holds the scope's identity; the scope object is rebuilt on every render.
  }, [key]);
  return sends;
}

/**
 * The sends from Brief to one conversation, oldest first, read from the existing WhatsApp, Messages and Slack send
 * stores and read again on their change events. Dismissed parts, and every part from before conversations showed
 * sends, are left out (D9). Reading never sends, checks or changes a part.
 */
export function useConversationSends(ref: ConversationSendRef): ConversationSend[] {
  const { source, accountId, nativeConversationId } = ref;
  const parentId = ref.parentId ?? null;
  return useSends(
    { kind: 'conversation', source, accountId, nativeConversationId, parentId },
    JSON.stringify(['conversation', source, accountId, nativeConversationId, parentId]),
  );
}

/** The sends of one draft, oldest first, including later attempts of its parts, less dismissed ones. Null reads nothing. */
export function useDraftSends(ref: DraftSendRef | null): ConversationSend[] {
  return useSends(
    ref ? { kind: 'draft', ...ref } : null,
    ref ? JSON.stringify(['draft', ref.source, ref.accountId, ref.draftId]) : '',
  );
}

/**
 * Where each send shows in a conversation's history. A Sent part whose stored native identity matches an imported
 * message attaches to that message. Every other part stays a pending item, even when an imported message looks the
 * same: an uncertain part has no confirmed identity, and a short visual duplicate is safer than a wrong match (D4).
 */
export function placeConversationSends(
  sends: readonly ConversationSend[],
  messages: ReadonlyArray<{ id: string; nativeId: string }>,
): { pending: ConversationSend[]; attached: Map<string, ConversationSend> } {
  const records = new Map(messages.map((message) => [message.nativeId, message.id]));
  const pending: ConversationSend[] = [];
  const attached = new Map<string, ConversationSend>();
  for (const send of sends) {
    const record = send.state === 'sent' && send.nativeMessageId ? records.get(send.nativeMessageId) : undefined;
    if (record === undefined) pending.push(send);
    else attached.set(record, send);
  }
  return { pending, attached };
}
