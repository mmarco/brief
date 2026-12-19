import type { TeamsDraft, TeamsDraftTarget } from '../../../../shared/web/teamsDraft';
import type { TeamsConversation, TeamsPermissions } from '../../../../shared/web/teamsView';
import { liveTestRefusalIn, liveTestRefusalText, type LiveTestRefusal } from '../../../../shared/web/liveTestRefusal';
import { useContext as useReplyContext } from 'react';
import { InboxReplyLayout } from '../inbox/InboxReplyLayout';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { rendererRevealLabel } from '../../lib/platform';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useBeforeUnload } from 'react-router-dom';
import { claimComposer, registerLocalDraft } from '../../lib/composeRegistry';
import {
  CHAT_DRAFT_TEXT_BYTES,
  CHAT_DRAFT_FILE_LIMIT,
  CHAT_CAPABILITIES,
  type ChatDraft,
  type ChatDraftTarget,
  type ChatRecipient,
  type SourceConversationRef,
} from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { useNavigationVisitState } from '../../lib/navigationHistoryContext';
import { formatListDate, formatRecordDate } from '../../lib/listDate';
import type { TextCarry, TextCarryRef } from '../../lib/textCarry';
import type { ComposerPresentation } from '../../lib/composerPresentation';
import { chatDestinationLabel } from '../../lib/chatDestinationLabel';
import {
  editSlackComposition,
  serializeSlackComposition,
  type SlackComposition,
} from '../../../../shared/web/slackCompose';
import type { SlackMentionSuggestion, SlackSendAttempt } from '../../../../shared/web/slackSend';
import type {
  WhatsappBatch,
  WhatsappQuoteRef,
  WhatsappDraftPreparation,
  WhatsappMentionSpan,
  WhatsappSendResult,
} from '../../../../shared/web/whatsappSend';
import {
  editWhatsappMentions,
  WHATSAPP_MAX_MENTIONS,
  WHATSAPP_MAX_TEXT_BYTES,
  WHATSAPP_MAX_FILES,
  WHATSAPP_MAX_FILE_BYTES,
} from '../../../../shared/web/whatsappCompose';
import { useSlackSend } from '../../lib/useSlackSend';
import { useWhatsappSend } from '../../lib/useWhatsappSend';
import { useImessageDelivery } from '../../lib/useImessageDelivery';
import type { ImessageSendService } from '../../../../shared/web/imessageSend';
import { formatShortSize } from '../../../../shared/web/fileSize';
import { insertMarkers, type ComposerMark } from '../../../../shared/web/composerMarkers';
import { RichChatEditor, type RichChatEditorHandle } from './RichChatEditor';
import { ChatLinkDialog, prepareChatLink } from './ChatLinkDialog';
import {
  ComposerActions,
  ComposerFormatRow,
  composerControlMeta,
  composerControlSet,
  type ComposerControl,
} from '../compose/ComposerControls';
import { EmojiPicker, type PickedEmoji } from '../emoji/EmojiPicker';
import { useRecentEmoji, useSlackEmojiCatalog } from '../emoji/useEmojiPickerData';
import { SlackPreview, slackCatalogEmojiMap } from './SlackComposeTools';
import { SlackMentionPicker } from './SlackMentionPicker';
import { WhatsappMentionPicker } from './WhatsappMentionPicker';
const sameComposition = (
  left: SlackComposition | null | undefined,
  right: SlackComposition | null | undefined,
): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
const FORMAT_EDIT_NOTICE = 'This edit crosses formatting. Use Edit source to change the original text.';
const WAIT_FOR_FILES = 'Wait for ready files before sending.';
/** A send part left Brief and its outcome is unknown: its Check and Send again show under the sent message. */
const NOT_CONFIRMED = 'Not confirmed. Check it in the conversation.';
/** A Slack thread reply shows its state under the reply in the thread pane, not in the main history. */
const NOT_CONFIRMED_IN_THREAD = 'Not confirmed. Check the reply in this thread.';
const PARTLY_SENT = 'Partly sent. Check it in the conversation.';
export const CHAT_REPLY_FOCUS_VISIT_SLOT = 'chat:reply-focus-intent';
const CHAT_REPLY_QUOTE_VISIT_SLOT = 'chat:reply-quote-intent';
export const sameQuote = (
  left: WhatsappQuoteRef | null | undefined,
  right: WhatsappQuoteRef | null | undefined,
): boolean =>
  left === right ||
  (!left && !right) ||
  (!!left &&
    !!right &&
    left.accountId === right.accountId &&
    left.chatJid === right.chatJid &&
    left.recordId === right.recordId &&
    left.messageId === right.messageId &&
    left.senderJid === right.senderJid &&
    left.recordRevision === right.recordRevision);
const sameWhatsappMentions = (
  left: readonly WhatsappMentionSpan[] | undefined,
  right: readonly WhatsappMentionSpan[] | undefined,
): boolean => JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
const whatsappFilePreviewKey = (draft: ChatDraft | null): string | null =>
  draft?.source === 'whatsapp' &&
  draft.files.length &&
  draft.files.length <= WHATSAPP_MAX_FILES &&
  draft.files.every((file) => file.state === 'ready' && file.bytes !== null && file.bytes <= WHATSAPP_MAX_FILE_BYTES)
    ? JSON.stringify([
        draft.accountId,
        draft.id,
        draft.revision,
        draft.files.map((file) => [file.id, file.bytes, file.filename]),
      ])
    : null;
/** The send of this saved revision whose every part is Sent, itself or by its newest retry. Main completed its draft. */
const completedWhatsappSend = (batches: readonly WhatsappBatch[], draft: ChatDraft): WhatsappBatch | undefined => {
  const retries = batches.flatMap((batch) => batch.operations).filter((part) => part.lineage);
  const slotSent = (part: WhatsappBatch['operations'][number]): boolean =>
    part.state === 'sent' ||
    retries
      .filter((retry) => retry.lineage!.rootOperationId === part.id)
      .sort((left, right) => right.lineage!.attemptOrdinal - left.lineage!.attemptOrdinal)[0]?.state === 'sent';
  return batches.find(
    (batch) =>
      batch.accountId === draft.accountId &&
      batch.draftId === draft.id &&
      batch.revision === draft.revision &&
      batch.operations.length > 0 &&
      batch.operations.every((part) => part.kind !== 'create-group' && !part.lineage && slotSent(part)),
  );
};
/** The Messages service shown beside Send (composer-controls). An unknown service shows a reason line instead. */
const imessageServiceLabel = (service: ImessageSendService): string => (service === 'sms' ? 'SMS' : 'iMessage');
/** One WhatsApp send part that failed before it left Brief, with nothing of its batch dispatched (D8). */
const failedWhatsappStart = (
  batches: readonly WhatsappBatch[],
  draft: ChatDraft,
): { batch: WhatsappBatch; part: WhatsappBatch['operations'][number] } | undefined => {
  const parts = batches.flatMap((batch) => batch.operations);
  for (const batch of batches) {
    if (
      batch.draftId !== draft.id ||
      batch.revision !== draft.revision ||
      !batch.operations.every((part) =>
        ['prepared', 'waiting', 'failed-before-dispatch', 'cancelled'].includes(part.state),
      )
    )
      continue;
    const part = batch.operations.find(
      (item) =>
        item.state === 'failed-before-dispatch' && !parts.some((later) => later.lineage?.parentOperationId === item.id),
    );
    if (part) return { batch, part };
  }
  return undefined;
};
export function needsChatReplyFocus(request: string | undefined, consumed: string | undefined): boolean {
  return !!request && consumed !== request;
}
export type ChatSendStarted = {
  source: 'slack' | 'whatsapp' | 'imessage';
  accountId: string;
  draftId: string;
  attemptId: string;
};
export function ChatComposer({
  initial,
  target,
  reply = false,
  focusRequest,
  replyQuote = null,
  offerSend = true,
  recoveredAttempt = null,
  imessageService = null,
  conversationLabel = null,
  onDraftReplaced,
  offerFiles = true,
  attachOnOpen = false,
  leading = null,
  trailing = null,
  destinationStopped = false,
  flushRef,
  embedded = false,
  contactCompact = false,
  timeline = false,
  carryRef,
  carry,
  onPresentationChange,
  onDraftStarted,
  newMessage = false,
  requestSendRef,
  onSendStarted,
}: {
  initial: ChatDraft | null;
  target: ChatDraftTarget;
  reply?: boolean;
  focusRequest?: string | undefined;
  replyQuote?: WhatsappQuoteRef | null | undefined;
  /**
   * False where no Send stub is drawn (Inbox › Drafts, chat-local-drafts "Resume a draft from Inbox"): the
   * composer says it saves on this Mac, and Cmd/Ctrl Enter only saves.
   */
  offerSend?: boolean | undefined;
  recoveredAttempt?: SlackSendAttempt | null;
  imessageService?: ImessageSendService | null | undefined;
  conversationLabel?: { conversation: SourceConversationRef; label: string } | null | undefined;
  onDraftReplaced?: ((draft: ChatDraft) => void) | undefined;
  /**
   * False where the host offers no files: Attach files is not drawn. Slack never draws it (its writer refuses files);
   * a Slack draft that already holds files still lists them with Remove.
   */
  offerFiles?: boolean | undefined;
  /** A click on Attach files prepared this draft before the composer could mount. */
  attachOnOpen?: boolean;
  /** Drawn first in the actions row, before the action icons (a Contact's reply box puts its channel picker there). */
  leading?: ReactNode | undefined;
  /** Drawn in the actions row just before the service and Send (New message puts Discard there). */
  trailing?: ReactNode | undefined;
  /** New message: Brief stopped waiting for the conversation of the send started here, so Sending ends. */
  destinationStopped?: boolean | undefined;
  /**
   * Holds this composer's save while it is mounted: a host that unmounts it on its own (a Contact's reply box changing
   * channel) saves the pending text first, since unmounting clears the pending save. Resolves false when not saved.
   */
  flushRef?: { current: (() => Promise<boolean>) | null } | undefined;
  /**
   * In a Contact's reply box (contact-reply): today's save as the time alone, and a field that grows instead of a resize
   * handle. The formatting row and action icons stay (composer-controls).
   */
  embedded?: boolean | undefined;
  /** Contact detail alone can show an idle chat draft in a compact frame. */
  contactCompact?: boolean | undefined;
  /** Use the timeline's compact idle presentation while retaining the editor's controls. */
  timeline?: boolean | undefined;
  /** Registers this composer's text for a Contact's reply box to carry across channels (D6a). */
  carryRef?: TextCarryRef | undefined;
  /** Text carried in from the channel just left: it replaces this draft's text once, and is saved. */
  carry?: string | undefined;
  onPresentationChange?: ((value: ComposerPresentation) => void) | undefined;
  onDraftStarted?: (() => void) | undefined;
  /** Only the shared New message surface sends directly and omits Slack Preview. */
  newMessage?: boolean | undefined;
  /** The host invokes this only for the user's explicit Send click after target preparation. */
  requestSendRef?: { current: (() => Promise<void>) | null } | undefined;
  onSendStarted?: ((attempt: ChatSendStarted) => void) | undefined;
}): JSX.Element {
  const { revision, fileProgress, draftFiles } = useChatState(),
    [body, setBody] = useState(initial?.body ?? ''),
    [composition, setComposition] = useState<SlackComposition | null>(initial?.slackComposition ?? null),
    [quote, setQuote] = useState<WhatsappQuoteRef | null>(initial?.whatsappPreparation?.quote ?? null),
    [whatsappMentions, setWhatsappMentions] = useState<WhatsappMentionSpan[]>(
      initial?.whatsappPreparation?.mentions ?? [],
    ),
    [showWhatsappMentions, setShowWhatsappMentions] = useState(false),
    [draft, setDraft] = useState(initial),
    [status, setStatus] = useState(initial ? 'Saved locally' : ''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [directAttemptedId, setDirectAttemptedId] = useState<string | null>(null),
    // A completed WhatsApp send's draft: its delivery status stays in view until a new draft exists.
    [releasedWhatsappDraftId, setReleasedWhatsappDraftId] = useState<string | null>(null),
    [conflict, setConflict] = useState<ChatDraft | null>(null),
    [filePreview, setFilePreview] = useState<{
      key: string;
      preview: Extract<WhatsappSendResult, { state: 'preview' }>;
    } | null>(null),
    [previewRefresh, setPreviewRefresh] = useState(0),
    [mentionRange, setMentionRange] = useState<{ start: number; end: number; query: string } | null>(null),
    [showSlackPreview, setShowSlackPreview] = useState(false);
  // The send action itself failed, so nothing left Brief: the composer offers Retry (composer-controls, D8).
  const [startFailure, setStartFailure] = useState<string | null>(null);
  // New message only: a send started and Brief waits for the conversation identity, so the composer shows Sending.
  const [newMessageStarted, setNewMessageStarted] = useState<string | null>(null);
  // New message: a WhatsApp send whose first part did not send reports that part; its batch starts the send.
  const [startedWhatsappPart, setStartedWhatsappPart] = useState<string | null>(null);
  // The emoji picker's recent list loads when the picker first opens, not for every composer on a page.
  const [emojiOpened, setEmojiOpened] = useState(false);
  const recentEmoji = useRecentEmoji(emojiOpened);
  // A Slack draft's own workspace custom emoji, for the picker and the preview; read when either first shows. The hook
  // is keyed by account, so another workspace's list never shows here. Other sources have no custom emoji.
  const slackCatalog = useSlackEmojiCatalog(
    target.source === 'slack' && (emojiOpened || showSlackPreview) ? target.accountId : undefined,
  );
  const slackPreviewEmoji = useMemo(() => slackCatalogEmojiMap(slackCatalog), [slackCatalog]);
  /** The field's selection when the picker opened: the picker takes focus, the pick goes where the cursor was. */
  const emojiSelection = useRef<{ start: number; end: number } | null>(null);
  /** The caret after a pick, for the picker's close to put focus back in the field instead of on its trigger. */
  const emojiCaret = useRef<number | null>(null);
  const [regionFocused, setRegionFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const richEditor = useRef<RichChatEditorHandle>(null);
  const richFocused = useRef(false);
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  const [typingMark, setTypingMark] = useState<ComposerMark | null>(null);
  const [linkDialog, setLinkDialog] = useState<ReturnType<typeof prepareChatLink> | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [consumedFocus, consumeFocus] = useNavigationVisitState<string>(CHAT_REPLY_FOCUS_VISIT_SLOT);
  const [consumedQuote, consumeQuote] = useNavigationVisitState<string>(CHAT_REPLY_QUOTE_VISIT_SLOT);
  const inlineInbox = useReplyContext(InboxReplyLayout);
  const slack = target.source === 'slack';
  const whatsapp = target.source === 'whatsapp';
  const imessage = target.source === 'imessage';
  const whatsappSending = whatsapp && CHAT_CAPABILITIES.whatsapp.sending;
  const delivery = useSlackSend(
    slack && draft?.id ? draft.id : null,
    slack ? target.accountId : null,
    !!recoveredAttempt,
  );
  const whatsappDraftId = whatsapp ? (draft?.id ?? releasedWhatsappDraftId) : null;
  const whatsappDelivery = useWhatsappSend(whatsappDraftId, whatsapp ? target.accountId : null);
  // Without a draft the hook reads the account's sends; show only this conversation's, as Slack does.
  const whatsappBatches = whatsappDraftId
    ? whatsappDelivery.batches
    : whatsappDelivery.batches.filter(
        (batch) => !!target.nativeConversationId && batch.targetJid === target.nativeConversationId,
      );
  const imessageDelivery = useImessageDelivery({
    draft: imessage ? draft : null,
    accountId: imessage ? target.accountId : null,
    conversationGuid: imessage && target.nativeConversationId ? target.nativeConversationId : null,
  });
  const knownImessageService = draft?.imessagePreparation?.service ?? imessageService;
  const filePreviewKey = whatsappFilePreviewKey(draft);
  const previewScope = `${target.accountId}:${draft?.id ?? ''}:${draft?.revision ?? -1}`;
  const previewScopeRef = useRef(previewScope);
  previewScopeRef.current = previewScope;
  const reviewedFilePreview =
    filePreviewKey !== null && filePreview?.key === filePreviewKey ? filePreview.preview : null;
  const matchingAttempts = recoveredAttempt
    ? delivery.attempts.filter((attempt) => attempt.id === recoveredAttempt.id || attempt.draftId === draft?.id)
    : draft?.id
      ? delivery.attempts
      : delivery.attempts.filter(
          (attempt) =>
            attempt.nativeConversationId === target.nativeConversationId && attempt.parentId === target.parentId,
        );
  const visibleAttempts =
    recoveredAttempt && !matchingAttempts.some((attempt) => attempt.id === recoveredAttempt.id)
      ? [recoveredAttempt, ...matchingAttempts]
      : matchingAttempts;
  useEffect(() => {
    if (!whatsapp || !focusRequest || !replyQuote || consumedQuote === focusRequest) return;
    consumeQuote(focusRequest);
    setQuote(replyQuote);
    setStatus('Saving…');
  }, [whatsapp, focusRequest, replyQuote, consumedQuote, consumeQuote]);
  useEffect(() => {
    if (!needsChatReplyFocus(focusRequest, consumedFocus)) return;
    consumeFocus(focusRequest!);
    if ((slack || whatsapp) && !sourceOpen) richEditor.current?.focus();
    else textarea.current?.focus({ preventScroll: true });
  }, [focusRequest, consumedFocus, consumeFocus, slack, whatsapp, sourceOpen]);
  const text = useRef(body),
    mentionMetadata = useRef(composition),
    quoteRef = useRef(quote),
    whatsappMentionsRef = useRef(whatsappMentions),
    editVersion = useRef(0),
    saved = useRef(initial),
    mounted = useRef(true),
    active = useRef<Promise<boolean> | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    blockedRef = useRef(false),
    sendingRequest = useRef(false);
  text.current = body;
  mentionMetadata.current = composition;
  quoteRef.current = quote;
  whatsappMentionsRef.current = whatsappMentions;
  const dirty =
    body !== (draft?.body ?? '') ||
    (slack && !sameComposition(composition, draft?.slackComposition)) ||
    (whatsapp &&
      (!sameQuote(quote, draft?.whatsappPreparation?.quote) ||
        !sameWhatsappMentions(whatsappMentions, draft?.whatsappPreparation?.mentions)));
  const whatsappReady =
    !whatsapp ||
    (new TextEncoder().encode(body).length <= WHATSAPP_MAX_TEXT_BYTES &&
      (draft?.files.length ?? 0) <= WHATSAPP_MAX_FILES &&
      (draft?.files ?? []).every(
        (file) => file.state === 'ready' && file.bytes !== null && file.bytes <= WHATSAPP_MAX_FILE_BYTES,
      ) &&
      (!!body.trim() || !!draft?.files.length) &&
      !(draft?.whatsappPreparation?.group && !draft.nativeConversationId) &&
      (!draft?.files.length || !!reviewedFilePreview) &&
      !dirty);
  const imessageReady =
    imessage &&
    !draft?.parentId &&
    !!knownImessageService &&
    (!!body.trim() || !!draft?.files.length) &&
    (draft?.files.length ?? 0) <= CHAT_DRAFT_FILE_LIMIT &&
    (draft?.files ?? []).every(
      (file) => file.state === 'ready' && file.bytes !== null && file.bytes <= 100 * 1024 * 1024,
    ) &&
    ((draft?.nativeConversationId ?? target.nativeConversationId) ||
      (draft?.imessagePreparation?.target.kind === 'direct' &&
        draft.imessagePreparation.directApproved &&
        draft.recipients.length === 1));
  const directImessageLocked =
    imessage &&
    !target.nativeConversationId &&
    (!draft ||
      directAttemptedId === draft.id ||
      imessageDelivery.busy ||
      imessageDelivery.batches.some((batch) => batch.draftId === draft.id));
  blockedRef.current = dirty;
  const apply = (next: ChatDraft): void => {
    if (initial?.id && next.id !== initial.id && next.id !== saved.current?.id) onDraftReplaced?.(next);
    saved.current = next;
    if (mounted.current) setDraft(next);
  };
  const flush = useCallback(
    async (force = false): Promise<boolean> => {
      if (active.current) return active.current;
      const work = async (): Promise<boolean> => {
        if (
          (!force || saved.current) &&
          text.current === (saved.current?.body ?? '') &&
          (!whatsapp || !!saved.current?.whatsappPreparation) &&
          (!slack || sameComposition(mentionMetadata.current, saved.current?.slackComposition)) &&
          (!whatsapp ||
            (sameQuote(quoteRef.current, saved.current?.whatsappPreparation?.quote) &&
              sameWhatsappMentions(whatsappMentionsRef.current, saved.current?.whatsappPreparation?.mentions)))
        )
          return true;
        if (new TextEncoder().encode(text.current).length > CHAT_DRAFT_TEXT_BYTES) {
          setError('Draft text exceeds the local 1 MiB limit. Shorten it before saving.');
          setStatus('Not saved');
          return false;
        }
        try {
          if (mounted.current) {
            setStatus('Saving…');
            setError('');
          }
          do {
            const snapshot = text.current,
              snapshotComposition = mentionMetadata.current,
              snapshotQuote = quoteRef.current,
              snapshotWhatsappMentions = whatsappMentionsRef.current,
              current = saved.current;
            const whatsappPreparation: WhatsappDraftPreparation | null = whatsapp
              ? {
                  version: 1,
                  recipientProofs: current?.nativeConversationId
                    ? []
                    : (current?.whatsappPreparation?.recipientProofs ?? []),
                  conversationJid: current?.nativeConversationId ?? target.nativeConversationId,
                  group: current?.nativeConversationId ? null : (current?.whatsappPreparation?.group ?? null),
                  quote: snapshotQuote,
                  mentions: snapshotWhatsappMentions,
                }
              : null;
            const next =
              whatsapp && current && !current.nativeConversationId
                ? await brief().whatsappSavePendingDraft({
                    draftId: current.id,
                    revision: current.revision,
                    body: snapshot,
                  })
                : await brief().saveChatDraft({
                    ...(current ? { id: current.id } : {}),
                    revision: current?.revision ?? 0,
                    target: {
                      source: target.source,
                      accountId: target.accountId,
                      nativeConversationId:
                        whatsapp && current ? current.nativeConversationId : target.nativeConversationId,
                      parentId: whatsapp && current ? current.parentId : target.parentId,
                      recipients: whatsapp && current ? current.recipients : target.recipients,
                    },
                    body: snapshot,
                    ...(slack ? { slackComposition: snapshotComposition } : {}),
                    ...(whatsapp ? { whatsappPreparation } : {}),
                    ...(imessage && current?.imessagePreparation
                      ? { imessagePreparation: { ...current.imessagePreparation, draftRevision: current.revision + 1 } }
                      : {}),
                  });
            apply(next);
          } while (
            text.current !== saved.current!.body ||
            (slack && !sameComposition(mentionMetadata.current, saved.current!.slackComposition)) ||
            (whatsapp &&
              (!sameQuote(quoteRef.current, saved.current!.whatsappPreparation?.quote) ||
                !sameWhatsappMentions(whatsappMentionsRef.current, saved.current!.whatsappPreparation?.mentions)))
          );
          if (mounted.current) {
            setStatus('Saved locally');
            setConflict(null);
          }
          return true;
        } catch {
          if (mounted.current) {
            setStatus('Not saved');
            setError('Could not save this draft. Your text is still here. Retry or check the saved version.');
          }
          return false;
        }
      };
      const running = work();
      active.current = running;
      try {
        return await running;
      } finally {
        if (active.current === running) active.current = null;
      }
    },
    [
      target.source,
      target.accountId,
      target.nativeConversationId,
      target.parentId,
      JSON.stringify(target.recipients),
      slack,
      whatsapp,
    ],
  );
  useEffect(() => {
    if (!whatsappSending || !filePreviewKey || !draft) {
      setFilePreview(null);
      return;
    }
    let current = true;
    setFilePreview(null);
    if (!draft.whatsappPreparation) {
      void flush(true);
    } else {
      const timer = setTimeout(() => {
        void brief()
          .whatsappSendAction({ action: 'preview', draftId: draft.id, revision: draft.revision })
          .then((result) => {
            if (
              current &&
              result.state === 'preview' &&
              result.draftId === draft.id &&
              result.revision === draft.revision &&
              result.files.length === draft.files.length &&
              result.files.every((file, index) => file.id === draft.files[index]?.id)
            )
              setFilePreview({ key: filePreviewKey, preview: result });
          })
          .catch(() => {
            if (current) setFilePreview(null);
          });
      }, 500);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    }
    return () => {
      current = false;
    };
  }, [whatsappSending, filePreviewKey, !!draft?.whatsappPreparation, flush, previewRefresh]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  // The reply box's carry (D6a): whole-text replacement, so mentions and WhatsApp mention spans drop to plain text.
  const replaceText = (next: string): void => {
    text.current = next;
    mentionMetadata.current = null;
    whatsappMentionsRef.current = [];
    setWhatsappMentions([]);
    edit(next, null);
  };
  const replaceRef = useRef(replaceText);
  replaceRef.current = replaceText;
  useEffect(() => {
    if (!carryRef) return;
    const handle: TextCarry = {
      text: () => text.current,
      exchange: async (next) => {
        if (!(await flush())) return null;
        const previous = text.current;
        replaceRef.current(next);
        return (await flush(true)) ? previous : null;
      },
    };
    carryRef.current = handle;
    return () => {
      if (carryRef.current === handle) carryRef.current = null;
    };
  }, [carryRef, flush]);
  const carried = useRef(false);
  useEffect(() => {
    if (carry === undefined || carried.current) return;
    carried.current = true;
    if (carry === text.current) return;
    replaceRef.current(carry);
    void flush(true);
  }, [carry, flush]);
  useEffect(() => {
    if (!flushRef) return;
    const held = (): Promise<boolean> => flush();
    flushRef.current = held;
    return () => {
      if (flushRef.current === held) flushRef.current = null;
    };
  }, [flushRef, flush]);
  useEffect(() => {
    if (!dirty) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void flush();
    }, 350);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [body, dirty, flush]);
  const fileWork = useRef(0);
  useLayoutEffect(
    () =>
      registerLocalDraft({
        blocks: () => blockedRef.current || !!active.current || fileWork.current > 0,
        editToken: () =>
          JSON.stringify([
            text.current,
            mentionMetadata.current,
            quoteRef.current,
            whatsappMentionsRef.current,
            fileWork.current,
          ]),
        flush: async () => fileWork.current === 0 && (await flush()) && fileWork.current === 0,
      }),
    [flush],
  );
  useBeforeUnload(
    useCallback((event) => {
      if (blockedRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    }, []),
  );
  const reload = useCallback(async (lane: 'foreground' | 'background' = 'foreground'): Promise<void> => {
    const current = saved.current;
    if (!current || active.current) return;
    try {
      const next = await (lane === 'background' ? brief('background') : brief()).chatDraft(current.id);
      if (
        !mounted.current ||
        saved.current?.id !== current.id ||
        saved.current.accountId !== current.accountId ||
        saved.current.revision !== current.revision
      )
        return;
      if (!next) {
        setError('This draft was removed. Your unsaved text remains here.');
        return;
      }
      if (
        next.body === current.body &&
        sameComposition(next.slackComposition, current.slackComposition) &&
        sameQuote(next.whatsappPreparation?.quote, current.whatsappPreparation?.quote) &&
        sameWhatsappMentions(next.whatsappPreparation?.mentions, current.whatsappPreparation?.mentions)
      )
        apply(next);
      else {
        setConflict(next);
        setError('The saved draft changed in another window. Choose which text to keep.');
        setStatus('Not saved');
      }
    } catch {
      if (mounted.current) setError('The draft is unavailable. Your unsaved text remains here.');
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [revision, reload]);
  // Main added, removed or failed a file of this account's drafts, maybe outside this composer: read the draft again.
  useEffect(() => {
    const account = saved.current?.accountId;
    if (draftFiles.sequence && account && draftFiles.accountIds.includes(account)) void reload('background');
  }, [draftFiles, reload]);
  const completedImessageDraft =
    imessage && draft
      ? imessageDelivery.batches.find(
          (batch) =>
            batch.accountId === draft.accountId &&
            batch.draftId === draft.id &&
            batch.revision === draft.revision &&
            batch.parts.length > 0 &&
            batch.parts.every(
              (part) =>
                batch.parts.some((later) => later.predecessorId === part.id) ||
                part.state === 'accepted' ||
                part.state === 'observed',
            ),
        )
      : null;
  // A WhatsApp send of the saved revision with every part Sent: the Sent settlement deleted that revision's draft.
  const completedWhatsappDraft = whatsapp && draft ? completedWhatsappSend(whatsappDelivery.batches, draft) : undefined;
  // A Slack send of the saved revision that Brief has published: publication deleted that revision's draft.
  const publishedSlackAttempt =
    slack && draft
      ? visibleAttempts.find(
          (attempt) =>
            attempt.state === 'acknowledged' &&
            attempt.published &&
            attempt.accountId === draft.accountId &&
            attempt.draftId === draft.id &&
            attempt.draftRevision === draft.revision,
        )
      : undefined;
  // The saved revision a completed send consumed. Its draft is gone, so the composer lets go of it (keeping text typed
  // since, which then saves as a fresh draft) instead of saving into the removed one.
  const completedSend = completedImessageDraft
    ? {
        id: completedImessageDraft.id,
        draftId: completedImessageDraft.draftId,
        revision: completedImessageDraft.revision,
        accountId: completedImessageDraft.accountId,
      }
    : publishedSlackAttempt
      ? {
          id: publishedSlackAttempt.id,
          draftId: publishedSlackAttempt.draftId,
          revision: publishedSlackAttempt.draftRevision,
          accountId: publishedSlackAttempt.accountId,
        }
      : completedWhatsappDraft
        ? {
            id: completedWhatsappDraft.id,
            draftId: completedWhatsappDraft.draftId,
            revision: completedWhatsappDraft.revision,
            accountId: completedWhatsappDraft.accountId,
          }
        : null;
  useEffect(() => {
    if (!completedSend) return;
    const current = saved.current;
    if (
      !current ||
      current.id !== completedSend.draftId ||
      current.revision !== completedSend.revision ||
      current.accountId !== completedSend.accountId
    )
      return;
    let cancelled = false;
    void brief()
      .chatDraft(current.id)
      .then((held) => {
        if (
          cancelled ||
          !mounted.current ||
          held ||
          saved.current?.id !== current.id ||
          saved.current.revision !== current.revision ||
          saved.current.accountId !== current.accountId
        )
          return;
        const unchangedText =
          text.current === current.body &&
          (!slack || sameComposition(mentionMetadata.current, current.slackComposition)) &&
          (!whatsapp ||
            (sameQuote(quoteRef.current, current.whatsappPreparation?.quote) &&
              sameWhatsappMentions(whatsappMentionsRef.current, current.whatsappPreparation?.mentions)));
        saved.current = null;
        if (whatsapp) setReleasedWhatsappDraftId(current.id);
        setDraft(null);
        setConflict(null);
        setError('');
        // The sent text goes with its mention spans and its WhatsApp quote: a box left empty with them would stay dirty,
        // block leaving the page and save spans past the end of an empty body.
        if (unchangedText) {
          text.current = '';
          mentionMetadata.current = null;
          setBody('');
          setComposition(null);
          if (whatsapp) {
            quoteRef.current = null;
            whatsappMentionsRef.current = [];
            setQuote(null);
            setWhatsappMentions([]);
          }
        }
        setStatus(unchangedText ? 'Sent' : 'Saving…');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [completedSend?.id, completedSend?.revision, target.nativeConversationId]);
  useEffect(() => {
    const current = saved.current;
    if (
      current?.files.some((file) => {
        const progress = fileProgress[file.id];
        return (
          file.state === 'pending' &&
          progress?.draftId === current.id &&
          progress.accountId === current.accountId &&
          progress.state !== 'pending'
        );
      })
    )
      void reload('background');
  }, [draft, fileProgress, reload]);
  const fileAction = async (work: (id: string) => Promise<void>): Promise<void> => {
    if (directImessageLocked) return;
    fileWork.current++;
    try {
      if (!(await flush(true))) return;
      await work(saved.current!.id);
      await reload();
    } catch {
      setError('File action failed. Retry or review this account in Settings.');
    } finally {
      fileWork.current--;
    }
  };
  const unavailable = async (): Promise<void> => {
    const saved = await flush(true);
    setNotice(
      saved
        ? 'Sending is unavailable. This message stays a local draft.'
        : 'Sending is unavailable. Your text is still here; retry saving before leaving.',
    );
  };
  const edit = (nextBody: string, nextComposition: SlackComposition | null): void => {
    if (notice === FORMAT_EDIT_NOTICE) setNotice('');
    setNewMessageStarted(null);
    setStartFailure(null);
    ++editVersion.current;
    setBody(nextBody);
    setComposition(nextComposition);
    setStatus('Saving…');
  };
  const sendSlack = async (): Promise<void> => {
    if (!target.nativeConversationId) {
      setNotice('Choose an existing Slack conversation before sending.');
      return;
    }
    if (draft?.files.length) {
      setNotice('Remove attached files before sending text to Slack.');
      return;
    }
    if (!text.current.trim()) {
      setNotice('Write a message before sending.');
      return;
    }
    try {
      serializeSlackComposition(text.current, mentionMetadata.current);
    } catch {
      setNotice('Review the message formatting or length before sending.');
      return;
    }
    if (!(await flush(true))) return;
    const current = saved.current;
    if (!current || current.files.length) {
      setNotice('Remove attached files before sending text to Slack.');
      return;
    }
    try {
      const attempt = await delivery.send(current.revision, current.id);
      if (newMessage) {
        onSendStarted?.({ source: 'slack', accountId: current.accountId, draftId: current.id, attemptId: attempt.id });
        setNewMessageStarted(attempt.id);
      }
      setNotice('');
    } catch (cause) {
      const refusal = liveTestRefusalIn(cause);
      if (refusal) setNotice(liveTestRefusalText(refusal));
      else setStartFailure('Could not start delivery. Your saved text remains here.');
    }
  };
  const sendWhatsapp = async (): Promise<void> => {
    if (!whatsappSending) return;
    if (!whatsappReady) {
      setNotice(WAIT_FOR_FILES);
      return;
    }
    if (!text.current.trim() && !(saved.current?.files.length ?? 0)) {
      setNotice('Write a message or attach a file before sending.');
      return;
    }
    const version = editVersion.current;
    const sendScope = previewScope;
    if (!(await flush(true))) return;
    const current = saved.current;
    if (!current || version !== editVersion.current || current.source !== 'whatsapp') {
      setNotice('The draft changed. Review it before sending.');
      return;
    }
    if (current.whatsappPreparation?.group && !current.whatsappPreparation.conversationJid) {
      setNotice('Create the group first, then review and send your message.');
      return;
    }
    if (
      current.files.length &&
      (whatsappFilePreviewKey(current) !== filePreviewKey ||
        !reviewedFilePreview ||
        reviewedFilePreview.files.length !== current.files.length)
    ) {
      setNotice('The files changed. Review their presentation before sending.');
      return;
    }
    try {
      const result = await whatsappDelivery.send(current.revision, reviewedFilePreview?.previewId);
      if (newMessage && result.state === 'accepted') {
        onSendStarted?.({
          source: 'whatsapp',
          accountId: current.accountId,
          draftId: current.id,
          attemptId: result.batch.id,
        });
        setNewMessageStarted(result.batch.id);
      } else if (newMessage && 'operationId' in result) {
        // A first part that is uncertain or failed returns only its part: its batch is found once the sends reload.
        setStartedWhatsappPart(result.operationId);
      }
      setNotice('');
    } catch (cause) {
      if (
        current.files.length &&
        String(cause).includes('whatsapp-send-preview-stale') &&
        mounted.current &&
        previewScopeRef.current === sendScope &&
        saved.current?.revision === current.revision &&
        whatsappFilePreviewKey(saved.current) === filePreviewKey &&
        editVersion.current === version
      ) {
        setFilePreview(null);
        setPreviewRefresh((value) => value + 1);
        setNotice('The file preview expired or changed. Review its updated presentation, then press Send again.');
      } else if (mounted.current && previewScopeRef.current === sendScope) {
        const refusal = liveTestRefusalIn(cause);
        if (refusal) setNotice(liveTestRefusalText(refusal));
        else setStartFailure('Could not start WhatsApp delivery. Your saved draft remains here.');
      }
    }
  };
  const sendImessage = async (): Promise<void> => {
    if (directImessageLocked) return;
    const version = editVersion.current;
    const reviewedService = knownImessageService;
    if (!(await flush(true))) return;
    const current = saved.current;
    if (
      !current ||
      current.source !== 'imessage' ||
      version !== editVersion.current ||
      (!current.body.trim() && !current.files.length) ||
      current.parentId ||
      current.files.length > CHAT_DRAFT_FILE_LIMIT ||
      current.files.some((file) => file.state !== 'ready' || file.bytes === null || file.bytes > 100 * 1024 * 1024) ||
      !reviewedService
    ) {
      setNotice(
        'The Messages draft changed or is not ready. Review the exact destination, service and files before Send.',
      );
      return;
    }
    if (!target.nativeConversationId) setDirectAttemptedId(current.id);
    try {
      setNotice('');
      const batch = await imessageDelivery.send(current, reviewedService);
      if (newMessage && batch) {
        onSendStarted?.({ source: 'imessage', accountId: current.accountId, draftId: current.id, attemptId: batch.id });
        setNewMessageStarted(batch.id);
      }
    } catch (cause) {
      const refusal = liveTestRefusalIn(cause);
      setNotice(
        refusal
          ? liveTestRefusalText(refusal)
          : 'Could not confirm Messages delivery. Check Messages before trying again.',
      );
    }
  };
  const [startingSend, setStartingSend] = useState(false);
  const requestSend = async (): Promise<void> => {
    if (!offerSend || sendingRequest.current) return;
    sendingRequest.current = true;
    setStartingSend(true);
    setStartFailure(null);
    try {
      await (slack ? sendSlack() : whatsappSending ? sendWhatsapp() : imessage ? sendImessage() : unavailable());
    } finally {
      sendingRequest.current = false;
      setStartingSend(false);
    }
  };
  useEffect(() => {
    if (!newMessage || !requestSendRef) return;
    const request = (): Promise<void> => requestSend();
    requestSendRef.current = request;
    return () => {
      if (requestSendRef.current === request) requestSendRef.current = null;
    };
  });
  const convertImessageReply = async (): Promise<void> => {
    if (!(await flush(true))) return;
    const current = saved.current;
    if (!current?.parentId || current.source !== 'imessage') return;
    try {
      await imessageDelivery.convertReply(current);
      await reload();
      setNotice('Reply target removed. Review this conversation before sending.');
    } catch {
      setNotice('Could not convert this reply. Your saved draft remains here.');
    }
  };
  const chooseMention = (person: SlackMentionSuggestion): void => {
    if (!mentionRange) return;
    const label = `@${person.label}`;
    const nextBody = body.slice(0, mentionRange.start) + label + body.slice(mentionRange.end);
    const kept = editSlackComposition(body, nextBody, composition);
    const nextComposition: SlackComposition = {
      version: 1,
      mentions: [
        ...(kept?.mentions ?? []),
        {
          start: mentionRange.start,
          end: mentionRange.start + label.length,
          userId: person.userId,
          label: person.label,
        },
      ].sort((a, b) => a.start - b.start),
    };
    edit(nextBody, nextComposition);
    setMentionRange(null);
    restoreSelection(mentionRange.start + label.length);
  };
  const chooseWhatsappMention = (person: ChatRecipient): void => {
    if (
      person.source !== 'whatsapp' ||
      person.accountId !== target.accountId ||
      whatsappMentions.length >= WHATSAPP_MAX_MENTIONS ||
      !person.label ||
      person.label.length > 200 ||
      /[\p{Cc}]/u.test(person.label) ||
      !/^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(person.nativeId)
    )
      return;
    const caret = selectedText().start;
    const prefix = caret > 0 && !/\s/.test(body[caret - 1]!) ? ' ' : '';
    const visible = `@${person.label}`;
    const nextBody = body.slice(0, caret) + prefix + visible + body.slice(caret);
    const start = caret + prefix.length;
    setWhatsappMentions(
      [
        ...editWhatsappMentions(body, nextBody, whatsappMentions),
        {
          start,
          end: start + visible.length,
          label: person.label,
          jid: person.nativeId,
        },
      ].sort((a, b) => a.start - b.start),
    );
    ++editVersion.current;
    setBody(nextBody);
    setStatus('Saving…');
    setShowWhatsappMentions(false);
    restoreSelection(start + visible.length);
  };
  // composer-controls: only the controls this source can send. WhatsApp mention is for groups only.
  const whatsappGroup = whatsapp && !!(draft?.nativeConversationId ?? target.nativeConversationId)?.endsWith('@g.us');
  const controlSet = composerControlSet(target.source, { group: whatsappGroup });
  const lockedReason = directImessageLocked ? 'Check Messages before another send.' : null;
  const richActive = (slack || whatsapp) && !sourceOpen;
  const selectedText = (): { start: number; end: number } => {
    if (richActive && richFocused.current)
      return richEditor.current?.getRawSelection() ?? { start: body.length, end: body.length };
    const start = textarea.current?.selectionStart ?? body.length;
    const end = textarea.current?.selectionEnd ?? body.length;
    if (!richActive || start !== end) return { start, end };
    return richEditor.current?.getRawSelection() ?? { start: body.length, end: body.length };
  };
  const restoreSelection = (start: number, end = start): void => {
    pendingSelection.current = { start, end };
  };
  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    if (!selection) return;
    pendingSelection.current = null;
    if (richActive) {
      richEditor.current?.focus();
      richFocused.current = true;
      richEditor.current?.setRawSelection(selection.start, selection.end);
    } else {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(selection.start, selection.end);
    }
  }, [body, richActive, linkDialog]);
  // Markers go in as ordinary draft text through the same edit path as typing, so mention metadata moves with them.
  const format = (mark: ComposerMark): void => {
    if (!slack && !whatsapp) return;
    const selection = selectedText();
    if (slack && mark === 'link') {
      setLinkDialog(prepareChatLink(body, selection));
      return;
    }
    if (richActive && selection.start === selection.end) {
      setTypingMark((current) => (current === mark ? null : mark));
      richEditor.current?.focus();
      richEditor.current?.setRawSelection(selection.start);
      return;
    }
    setTypingMark(null);
    const next = insertMarkers(body, selection.start, selection.end, mark, slack ? 'slack' : 'whatsapp');
    edit(next.body, slack ? editSlackComposition(body, next.body, composition) : null);
    if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, next.body, whatsappMentions));
    setMentionRange(null);
    restoreSelection(next.caret);
  };
  // Slack Mention types `@` at the cursor, which opens the people picker as typing it does.
  const startSlackMention = (): void => {
    const caret = selectedText().end;
    const prefix = caret > 0 && !/[\s(]/.test(body[caret - 1]!) ? ' ' : '';
    const nextBody = body.slice(0, caret) + prefix + '@' + body.slice(caret);
    const at = caret + prefix.length;
    edit(nextBody, editSlackComposition(body, nextBody, composition));
    setMentionRange({ start: at, end: at + 1, query: '' });
    restoreSelection(at + 1);
  };
  // composer-controls: the chosen emoji goes in as ordinary draft text at the cursor, or in place of the selection,
  // through the same edit path as typing, so mention spans move and the draft saves as usual. Nothing is sent.
  const openEmoji = (): void => {
    emojiSelection.current = selectedText();
    setEmojiOpened(true);
  };
  const insertEmoji = (picked: PickedEmoji): void => {
    const input = textarea.current;
    const held = emojiSelection.current;
    emojiSelection.current = null;
    // A custom name belongs to one Slack workspace; no other composer offers or inserts it. A draft that locked while
    // the picker was open (a direct Messages send began) takes no text, as typing would not.
    if (!input || lockedReason || ('custom' in picked && !slack)) return;
    const inserted = 'char' in picked ? picked.char : `:${picked.custom}:`;
    const end = Math.min(held?.end ?? selectedText().end, body.length);
    const start = Math.min(held?.start ?? selectedText().start, end);
    const nextBody = body.slice(0, start) + inserted + body.slice(end);
    edit(nextBody, slack ? editSlackComposition(body, nextBody, composition) : null);
    if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, nextBody, whatsappMentions));
    setMentionRange(null);
    recentEmoji.record(picked, slack ? target.accountId : undefined);
    // After the whole inserted text: an emoji can be more than one UTF-16 code unit.
    const caret = start + inserted.length;
    emojiCaret.current = caret;
    restoreSelection(caret);
  };
  // The popover returns focus to its trigger when it closes; after a pick, focus goes back to the field instead.
  const emojiCloseFocus = (event: Event): void => {
    const caret = emojiCaret.current;
    emojiCaret.current = null;
    const input = textarea.current;
    if (caret === null || !input) return;
    event.preventDefault();
    restoreSelection(caret);
  };
  const formatControls: ComposerControl[] = controlSet.format.map((mark) => ({
    id: mark,
    ...composerControlMeta(mark, target.source),
    pressed: typingMark === mark,
    onActivate: () => format(mark),
  }));
  const actionControls: ComposerControl[] = controlSet.actions.flatMap((id): ComposerControl[] => {
    const meta = { id, ...composerControlMeta(id, target.source) };
    if (id === 'attach')
      return offerFiles && !slack
        ? [
            {
              ...meta,
              disabled:
                lockedReason ??
                ((draft?.files.length ?? 0) >= CHAT_DRAFT_FILE_LIMIT
                  ? `A draft holds up to ${CHAT_DRAFT_FILE_LIMIT} files.`
                  : null),
              onActivate: () => void fileAction((draftId) => brief().addChatDraftFiles(draftId)),
            },
          ]
        : [];
    if (id === 'emoji')
      return [
        {
          ...meta,
          disabled: lockedReason,
          onActivate: openEmoji,
          wrap: (button) => (
            <EmojiPicker
              trigger={button}
              custom={slack ? slackCatalog : undefined}
              accountId={slack ? target.accountId : undefined}
              recent={recentEmoji.recent}
              onPick={insertEmoji}
              onCloseAutoFocus={emojiCloseFocus}
            />
          ),
        },
      ];
    if (id === 'mention')
      return slack
        ? [{ ...meta, onActivate: startSlackMention }]
        : [
            {
              ...meta,
              pressed: showWhatsappMentions,
              disabled:
                whatsappMentions.length >= WHATSAPP_MAX_MENTIONS
                  ? `A message holds up to ${WHATSAPP_MAX_MENTIONS} mentions.`
                  : null,
              onActivate: () => setShowWhatsappMentions((open) => !open),
            },
          ];
    return newMessage
      ? []
      : [{ ...meta, pressed: showSlackPreview, onActivate: () => setShowSlackPreview((open) => !open) }];
  });
  const attach = actionControls.find((action) => action.id === 'attach');
  const attachedOnOpen = useRef(false);
  useEffect(() => {
    if (!attachOnOpen || attachedOnOpen.current || !attach || attach.disabled) return;
    attachedOnOpen.current = true;
    attach.onActivate();
  }, [attach, attachOnOpen]);
  // Routine progress belongs to the action row. Delivery state after dispatch and its recovery controls show under the
  // sent message in the conversation, not here (composer-controls "Show send progress inline", D8).
  const pendingSlack = visibleAttempts.find((attempt) => attempt.state === 'prepared' || attempt.state === 'waiting');
  const whatsappHistory = whatsappBatches.filter(
    (batch) =>
      !batch.operations.length ||
      !batch.operations.every(
        (part) =>
          part.state === 'sending' ||
          part.state === 'uploading' ||
          (whatsappDelivery.busy && (part.state === 'prepared' || part.state === 'waiting')),
      ),
  );
  const messagesHistory = imessageDelivery.batches.filter(
    (batch) =>
      !batch.parts.length ||
      !batch.parts.every(
        (part) => part.state === 'dispatching' || (imessageDelivery.busy && part.state === 'prepared'),
      ),
  );
  // The one send failure a composer keeps: nothing of the send left Brief, and Retry sends it (D8).
  const failedSlack =
    slack && draft
      ? visibleAttempts.find(
          (attempt) =>
            attempt.state === 'rejected' &&
            attempt.draftId === draft.id &&
            attempt.draftRevision === draft.revision &&
            !visibleAttempts.some((later) => later.predecessorId === attempt.id),
        )
      : undefined;
  const failedWhatsapp = whatsappSending && draft ? failedWhatsappStart(whatsappBatches, draft) : undefined;
  const failedMessages =
    imessage && draft
      ? imessageDelivery.batches.find(
          (batch) =>
            batch.draftId === draft.id &&
            batch.revision === draft.revision &&
            batch.parts.some((part) => part.state === 'failed-before-dispatch') &&
            batch.parts.every((part) => ['prepared', 'failed-before-dispatch', 'cancelled'].includes(part.state)),
        )
      : undefined;
  useEffect(() => {
    if (!startedWhatsappPart || !draft) return;
    const batch = whatsappBatches.find((held) => held.operations.some((part) => part.id === startedWhatsappPart));
    if (!batch) return;
    setStartedWhatsappPart(null);
    onSendStarted?.({ source: 'whatsapp', accountId: draft.accountId, draftId: draft.id, attemptId: batch.id });
    setNewMessageStarted(batch.id);
  }, [startedWhatsappPart, whatsappBatches, draft, onSendStarted]);
  // New message: a Retry that succeeds starts the send again, so the destination check restarts and opens the
  // conversation (D5), also in a draft reopened from Drafts. A Slack Retry is a new attempt; WhatsApp and Messages
  // name the send's batch, whose retried parts main follows.
  const sendStartedAgain = (source: ChatSendStarted['source'], attemptId: string | null): void => {
    if (!newMessage || !draft || !attemptId) return;
    onSendStarted?.({ source, accountId: draft.accountId, draftId: draft.id, attemptId });
    setNewMessageStarted(attemptId);
  };
  const sendFailure: { text: string; busy: boolean; retry: () => void } | null = startFailure
    ? { text: startFailure, busy: startingSend, retry: () => void requestSend() }
    : failedSlack
      ? {
          text: 'Not sent.',
          busy: delivery.busy,
          retry: () =>
            void delivery
              .retry(failedSlack.id)
              .then((attempt) => sendStartedAgain('slack', attempt.id))
              .catch(() => {}),
        }
      : failedWhatsapp
        ? {
            text: 'Not sent.',
            busy: whatsappDelivery.busy,
            retry: () =>
              void whatsappDelivery
                .retry(failedWhatsapp.part.id, failedWhatsapp.batch.revision)
                .then(() => sendStartedAgain('whatsapp', newMessageStarted ?? failedWhatsapp.batch.id))
                .catch(() => {}),
          }
        : failedMessages
          ? {
              text: 'Not sent.',
              busy: imessageDelivery.busy,
              retry: () =>
                void imessageDelivery
                  .sendRemaining(failedMessages.id, failedMessages.revision)
                  .then(() => sendStartedAgain('imessage', newMessageStarted ?? failedMessages.id))
                  .catch(() => {}),
            }
          : null;
  // New message: the parts of the send started here. Sending lasts only while Brief waits for its conversation: it
  // ends when a part is uncertain, failed or cancelled, or when the destination check stops (composer-controls, D4).
  const startedParts: string[] = !newMessageStarted
    ? []
    : slack
      ? visibleAttempts.filter((attempt) => attempt.id === newMessageStarted).map((attempt) => attempt.state)
      : whatsapp
        ? whatsappBatches
            .filter((batch) => batch.id === newMessageStarted)
            .flatMap((batch) => batch.operations.map((part) => part.state))
        : imessageDelivery.batches
            .filter((batch) => batch.id === newMessageStarted)
            .flatMap((batch) => batch.parts.map((part) => part.state));
  const waitingForConversation =
    newMessage &&
    !!newMessageStarted &&
    !destinationStopped &&
    !sendFailure &&
    !startedParts.some((state) => ['uncertain', 'failed-before-dispatch', 'cancelled', 'rejected'].includes(state));
  const sending =
    startingSend ||
    !!pendingSlack ||
    visibleAttempts.some((attempt) => attempt.state === 'dispatching') ||
    whatsappHistory.length !== whatsappBatches.length ||
    messagesHistory.length !== imessageDelivery.batches.length ||
    waitingForConversation;
  const pendingImport = whatsappHistory.some((batch) =>
    batch.operations.some((part) => part.state === 'sent' && part.synchronizationPending),
  );
  // A settled send that is not simply Sent: its state shows under the sent message in the conversation.
  const deliveryInConversation =
    visibleAttempts.some((attempt) => attempt.state === 'rejected' || attempt.state === 'uncertain') ||
    whatsappHistory.some(
      (batch) =>
        !batch.operations.length ||
        batch.operations.some((part) => part.state !== 'sent' || part.kind === 'create-group'),
    ) ||
    messagesHistory.some(
      (batch) =>
        !batch.parts.length || batch.parts.some((part) => part.state !== 'accepted' && part.state !== 'observed'),
    );
  const acceptedMessages = messagesHistory.find(
    (batch) =>
      batch.parts.every((part) => part.state === 'accepted' || part.state === 'observed') &&
      batch.parts.some((part) => part.state === 'accepted'),
  );
  const completed = status === 'Sent' && !draft && !body;
  const confirmation =
    imessage && (completed || (completedImessageDraft && !dirty))
      ? !acceptedMessages &&
        messagesHistory.some((batch) => batch.parts.length && batch.parts.every((part) => part.state === 'observed'))
        ? 'In message history'
        : 'Accepted by Messages'
      : completed
        ? whatsapp && pendingImport
          ? 'Sent · Waiting for import'
          : 'Sent'
        : null;
  const progress = pendingSlack?.state === 'waiting' ? 'Waiting for workspace' : 'Sending…';
  const unknownDelivery =
    visibleAttempts.some((attempt) => attempt.state === 'uncertain') ||
    whatsappBatches.some((batch) => batch.operations.some((operation) => operation.state === 'uncertain')) ||
    imessageDelivery.batches.some((batch) => batch.parts.some((part) => part.state === 'uncertain'));
  const presentationError =
    error ||
    delivery.error ||
    whatsappDelivery.error ||
    imessageDelivery.error ||
    (unknownDelivery ? 'Outcome unknown. Check the sent message in the conversation before sending again.' : null);
  const presentationStatus =
    notice ||
    sendFailure?.text ||
    (sending
      ? progress
      : deliveryInConversation
        ? 'Delivery details are in the conversation.'
        : confirmation || status || null);
  const hasDraft = !!draft || !!body || !!quote;
  const empty = !body.trim() && !draft?.files.length;
  const timelineIdle = timeline && empty && !regionFocused;
  const timelineQuoteOnly = timelineIdle && whatsapp && !!quote;
  const canSendDraft = (slack || whatsappSending || imessage) && offerSend;
  // Why Send is disabled: one derived value for every condition, so a disabled Send always has one line beside it
  // (composer-controls). Null means Send is enabled. The text reuses existing wording where it exists.
  const sendBlock = ((): ReactNode => {
    if (!offerSend || (whatsapp && !whatsappSending)) return null;
    if (sending) return progress;
    if ((inlineInbox || contactCompact || timeline) && empty) return 'Write a message before sending.';
    const files = draft?.files ?? [];
    const nothingToSend = !body.trim() && !files.length;
    if (slack) {
      if (files.length) return 'Remove attached files before sending text to Slack.';
      if (delivery.busy) return 'Sending…';
      if (visibleAttempts.some((attempt) => attempt.state === 'uncertain'))
        return target.parentId ? NOT_CONFIRMED_IN_THREAD : NOT_CONFIRMED;
      if (failedSlack) return 'Not sent.';
      if (visibleAttempts.some((attempt) => ['prepared', 'waiting', 'dispatching'].includes(attempt.state)))
        return 'Sending…';
      // A rejected send of an older revision never blocks the edited text (it sends as a new revision).
      if (
        visibleAttempts.some(
          (attempt) =>
            attempt.state === 'acknowledged' &&
            attempt.draftId === draft?.id &&
            attempt.draftRevision === draft?.revision,
        )
      )
        return 'Sent · Waiting for import';
      return null;
    }
    if (whatsapp) {
      if (whatsappDelivery.busy) return 'Sending…';
      const current = draft
        ? whatsappBatches.filter((batch) => batch.draftId === draft.id && batch.revision === draft.revision)
        : [];
      if (current.some((batch) => batch.operations.some((part) => part.state === 'uncertain'))) return NOT_CONFIRMED;
      if (failedWhatsapp) return 'Not sent.';
      if (current.length) return PARTLY_SENT;
      if (new TextEncoder().encode(body).length > WHATSAPP_MAX_TEXT_BYTES)
        return 'The message is too long for WhatsApp.';
      if (files.length > WHATSAPP_MAX_FILES) return `WhatsApp sends up to ${WHATSAPP_MAX_FILES} files.`;
      if (files.some((file) => file.state === 'ready' && file.bytes !== null && file.bytes > WHATSAPP_MAX_FILE_BYTES))
        return 'A file is too large for WhatsApp.';
      if (files.some((file) => file.state !== 'ready' || file.bytes === null)) return WAIT_FOR_FILES;
      if (nothingToSend) return 'Write a message or attach a file before sending.';
      if (draft?.whatsappPreparation?.group && !draft.nativeConversationId)
        return 'Create the group first, then review and send your message.';
      if (files.length && !reviewedFilePreview) return 'Checking the files…';
      if (dirty) return 'Saving…';
      return whatsappReady ? null : 'Review the message before sending.';
    }
    if (imessage) {
      if (imessageDelivery.busy) return 'Sending…';
      const current = imessageDelivery.batches.filter((batch) => batch.revision === draft?.revision);
      if (current.some((batch) => batch.parts.some((part) => part.state === 'uncertain'))) return NOT_CONFIRMED;
      if (failedMessages) return 'Not sent.';
      if (current.length)
        return current.every((batch) => batch.parts.every((part) => ['accepted', 'observed'].includes(part.state)))
          ? (confirmation ?? 'Accepted by Messages')
          : PARTLY_SENT;
      if (directImessageLocked)
        return (
          confirmation ?? (
            <>
              Check Messages before another send.{' '}
              <Link to="/chat/new?compose=message">Start a new Messages message</Link>
            </>
          )
        );
      if (draft?.parentId) return 'This saved native reply cannot be sent as an ordinary message.';
      if (!knownImessageService)
        return (draft?.nativeConversationId ?? target.nativeConversationId)
          ? 'Refresh this conversation before sending'
          : 'Choose iMessage or SMS before sending.';
      if (nothingToSend) return 'Write a message or attach a file before sending.';
      if (files.length > CHAT_DRAFT_FILE_LIMIT) return `A draft holds up to ${CHAT_DRAFT_FILE_LIMIT} files.`;
      if (files.some((file) => file.state === 'ready' && file.bytes !== null && file.bytes > 100 * 1024 * 1024))
        return 'A file is too large for Messages.';
      if (files.some((file) => file.state !== 'ready' || file.bytes === null)) return WAIT_FOR_FILES;
      return imessageReady ? null : 'Choose a recipient before sending.';
    }
    return null;
  })();
  const inlineDraftNote = timelineIdle && slack && !reply;
  const localDraftNote = canSendDraft
    ? 'Local draft · Send only when ready'
    : offerSend
      ? 'Local draft · Sending is unavailable'
      : 'Local draft · Saved on this device';
  const idleHint = canSendDraft && !inlineDraftNote && !body && !completed ? localDraftNote : '';
  const statusText = sending ? progress : (confirmation ?? (status || idleHint));
  const shownFormats = formatControls;
  const shownActions = actionControls;
  const expanded =
    !contactCompact ||
    regionFocused ||
    composing ||
    !!body ||
    !!draft?.files.length ||
    !!quote ||
    showSlackPreview ||
    showWhatsappMentions ||
    !!mentionRange ||
    !!error ||
    !!conflict ||
    !!notice ||
    !!sendFailure ||
    !!recoveredAttempt ||
    !!presentationError ||
    sending ||
    status === 'Saving…' ||
    delivery.busy ||
    whatsappDelivery.busy ||
    imessageDelivery.busy ||
    visibleAttempts.some((attempt) =>
      ['prepared', 'waiting', 'dispatching', 'uncertain', 'rejected'].includes(attempt.state),
    ) ||
    whatsappBatches.some((batch) => batch.operations.some((operation) => operation.state === 'uncertain')) ||
    imessageDelivery.batches.some((batch) => batch.parts.some((part) => part.state === 'uncertain'));
  useEffect(() => {
    onPresentationChange?.({ hasDraft, statusText: presentationStatus, blockingError: presentationError });
  }, [onPresentationChange, hasDraft, presentationStatus, presentationError]);
  const changeBody = (next: string, caret: number, isComposing: boolean): void => {
    edit(next, slack ? editSlackComposition(body, next, composition) : null);
    if (next.trim()) onDraftStarted?.();
    if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, next, whatsappMentions));
    if (slack && !isComposing) {
      const prefix = next.slice(0, caret);
      const match = /(?:^|[\s(])@([^\s@]{0,200})$/.exec(prefix);
      const insideCode = prefix.split('`').length % 2 === 0;
      setMentionRange(
        match && !insideCode ? { start: caret - match[1]!.length - 1, end: caret, query: match[1]! } : null,
      );
    } else setMentionRange(null);
  };
  const composerKeyDown = (event: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    nativeEvent: Event;
    preventDefault: () => void;
  }): void => {
    if (
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      !(event.nativeEvent as KeyboardEvent).isComposing
    ) {
      event.preventDefault();
      void (offerSend ? requestSend() : flush(true));
    }
  };
  return (
    <section
      className={`chat-composer${reply ? ' chat-composer--reply' : ''}${contactCompact ? ' chat-composer--contact-compact' : ''}${timeline ? ' chat-composer--timeline' : ''}`}
      data-idle={timelineIdle || undefined}
      data-source={target.source}
      data-presentation={contactCompact ? (expanded ? 'expanded' : 'compact') : undefined}
      aria-label={reply ? 'Reply draft' : 'Message draft'}
      onFocusCapture={() => (contactCompact || timeline) && setRegionFocused(true)}
      onBlurCapture={(event) => {
        if (!contactCompact && !timeline) return;
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        // The channel menu is portalled. Its trigger stays in this region while the menu is open.
        if (event.currentTarget.querySelector('.contact-reply-picker[data-state="open"]')) return;
        setRegionFocused(false);
      }}
    >
      {(imessage || (newMessage && (slack || whatsapp))) && (
        <div className="chat-imessage-destination">
          <p>To {chatDestinationLabel(target, draft, conversationLabel)}</p>
          {imessage && draft?.parentId && (
            <p role="status">
              Reply in Messages. This saved native reply cannot be sent as an ordinary message.{' '}
              <Button variant="secondary" size="compact" type="button" onClick={() => void convertImessageReply()}>
                Send to conversation instead
              </Button>
            </p>
          )}
        </div>
      )}
      {whatsapp && quote && (
        <div className="chat-composer__quote" role="status">
          Replying to selected WhatsApp message
          <ComposerActions
            controls={[
              {
                id: 'remove-quote',
                icon: 'close',
                label: 'Remove quote',
                onActivate: () => {
                  setQuote(null);
                  setStatus('Saving…');
                },
              },
            ]}
          />
        </div>
      )}
      {(slack || whatsapp) && (
        <div className="chat-rich-editor__toolbar">
          <ComposerFormatRow controls={shownFormats} label={slack ? 'Slack formatting' : 'WhatsApp formatting'} />
          <button
            type="button"
            className="chat-rich-editor__source-toggle"
            onClick={() => {
              richFocused.current = !sourceOpen ? false : true;
              setTypingMark(null);
              if (notice === FORMAT_EDIT_NOTICE) setNotice('');
              setSourceOpen((open) => !open);
              queueMicrotask(() => (sourceOpen ? richEditor.current?.focus() : textarea.current?.focus()));
            }}
          >
            {sourceOpen ? 'Show formatting' : 'Edit source'}
          </button>
        </div>
      )}
      {slack && linkDialog && linkDialog.body === body && (
        <ChatLinkDialog
          initial={linkDialog}
          onCancel={() => {
            setLinkDialog(null);
            restoreSelection(linkDialog.selection.start, linkDialog.selection.end);
          }}
          onSave={(replacement) => {
            const { from, to } = linkDialog;
            const next = body.slice(0, from) + replacement + body.slice(to);
            setLinkDialog(null);
            setTypingMark(null);
            setMentionRange(null);
            edit(next, editSlackComposition(body, next, composition));
            restoreSelection(from + replacement.length);
          }}
        />
      )}
      {richActive && (
        <RichChatEditor
          ref={richEditor}
          typingMark={typingMark}
          onMarkConsumed={() => setTypingMark(null)}
          onFormat={format}
          value={body}
          dialect={slack ? 'slack' : 'whatsapp'}
          label={reply ? 'Reply message' : 'Message'}
          placeholder={reply ? 'Reply…' : 'Write a message…'}
          disabled={directImessageLocked}
          onFocus={() => {
            richFocused.current = true;
          }}
          onChange={(next, caret, composing) => changeBody(next, caret, composing)}
          onBlocked={() => setNotice(FORMAT_EDIT_NOTICE)}
          onKeyDown={composerKeyDown}
          onCompositionStart={() => contactCompact && setComposing(true)}
          onCompositionEnd={() => contactCompact && setComposing(false)}
        />
      )}
      <textarea
        ref={textarea}
        className={`${embedded ? 'chat-composer__field--embedded ' : ''}${richActive ? 'chat-rich-editor__source-hidden' : ''}`}
        style={richActive ? { display: 'none' } : undefined}
        aria-label={richActive ? 'Message source' : reply ? 'Reply message' : 'Message'}
        aria-hidden={richActive || undefined}
        tabIndex={richActive ? -1 : undefined}
        placeholder={
          inlineInbox && slack
            ? reply
              ? 'Reply in thread…'
              : 'Message ' + (conversationLabel?.label ?? 'channel') + '…'
            : reply
              ? slack
                ? 'Reply to thread…'
                : 'Reply…'
              : 'Write a message…'
        }
        value={body}
        disabled={directImessageLocked}
        onCompositionStart={() => contactCompact && setComposing(true)}
        onCompositionEnd={() => contactCompact && setComposing(false)}
        onChange={(event) =>
          changeBody(event.target.value, event.target.selectionStart, (event.nativeEvent as InputEvent).isComposing)
        }
        onKeyDown={composerKeyDown}
      />
      {slack && !newMessage && showSlackPreview && (
        <SlackPreview body={body} composition={composition} emoji={slackPreviewEmoji} />
      )}
      {slack && mentionRange && (
        <SlackMentionPicker
          textarea={textarea}
          accountId={target.accountId}
          query={mentionRange.query}
          onChoose={chooseMention}
          onDismiss={() => setMentionRange(null)}
        />
      )}
      {whatsappGroup && showWhatsappMentions && (
        <div className="chat-whatsapp-mention-tools">
          <WhatsappMentionPicker
            accountId={target.accountId}
            onChoose={chooseWhatsappMention}
            onClose={() => setShowWhatsappMentions(false)}
          />
        </div>
      )}
      {draft?.files.length ? (
        <ul className="chat-draft-files" aria-label="Attachments">
          {draft.files.map((file) => {
            const progress = fileProgress[file.id];
            // The WhatsApp preview result shows on its chip only: a file that WhatsApp takes as a document says so.
            const sendsAsDocument =
              whatsapp && !!reviewedFilePreview?.files.find((item) => item.id === file.id)?.documentFallback;
            return (
              <li key={file.id} className="chat-draft-file">
                <strong>{file.filename}</strong>
                <span>
                  {file.state === 'pending'
                    ? progress
                      ? `Copying ${Math.min(100, Math.round((progress.copied / Math.max(1, progress.total)) * 100))}%`
                      : 'Staging…'
                    : file.state === 'ready'
                      ? [
                          file.bytes === null ? null : formatShortSize(file.bytes),
                          sendsAsDocument ? 'Sends as document' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : file.state === 'missing'
                        ? 'Private copy missing. Remove and attach again.'
                        : 'Staging failed. Remove and attach again.'}
                </span>
                <ComposerActions
                  controls={[
                    ...(file.state === 'ready'
                      ? [
                          {
                            id: 'reveal',
                            icon: 'folder_open',
                            label: rendererRevealLabel(),
                            onActivate: () =>
                              void brief()
                                .revealChatDraftFile(file.id)
                                .catch(() => setError('The private copy is unavailable.')),
                          },
                        ]
                      : []),
                    {
                      id: 'remove',
                      icon: 'close',
                      label: `Remove ${file.filename}`,
                      disabled: lockedReason,
                      onActivate: () =>
                        void fileAction(async () => {
                          await brief().removeChatDraftFile(file.id);
                        }),
                    },
                  ]}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="chat-composer__actions">
        {leading}
        <ComposerActions controls={shownActions} />
        <span
          data-sending={sending || !!confirmation || undefined}
          className={`chat-composer__status${timelineQuoteOnly && !error && !sending ? ' brief-visually-hidden' : ''}`}
          role="status"
        >
          {statusText}
          {!sending && !confirmation && draft && !dirty
            ? ` · ${embedded ? formatListDate(draft.updatedAt, false, Date.now()) : formatRecordDate(draft.updatedAt, false)}`
            : ''}
        </span>
        {imessage && directAttemptedId && directImessageLocked && completed && (
          <Link
            to="/chat/new?compose=message"
            title="Check Messages for delivery status. Choose the recipient and service again."
          >
            New message
          </Link>
        )}
        {pendingSlack && (
          <Button
            type="button"
            variant="ghost"
            size="compact"
            disabled={delivery.busy}
            onClick={() => void delivery.cancel(pendingSlack.id).catch(() => {})}
          >
            Cancel before send
          </Button>
        )}
        {!sending && !completed && inlineDraftNote && (
          <span className="chat-composer__timeline-note">{localDraftNote}</span>
        )}
        {sendFailure ? (
          <span className="chat-composer__failure" role="status">
            {sendFailure.text}{' '}
            <Button variant="secondary" size="compact" disabled={sendFailure.busy} onClick={sendFailure.retry}>
              Retry
            </Button>
          </span>
        ) : sendBlock && sendBlock !== statusText ? (
          // The status already says progress, saving or a confirmation; otherwise the reason gets its own line.
          <span className={`chat-composer__blocked${timelineIdle ? ' brief-visually-hidden' : ''}`}>{sendBlock}</span>
        ) : null}
        {trailing}
        {offerSend && (!whatsapp || whatsappSending) ? (
          <>
            {imessage && knownImessageService && (
              <span className="chat-composer__service">{imessageServiceLabel(knownImessageService)}</span>
            )}
            <Button
              className="chat-send"
              aria-label={sending ? 'Send' : undefined}
              aria-busy={sending || undefined}
              title={
                slack
                  ? 'Send this saved message to Slack'
                  : whatsapp
                    ? 'Send this saved message to WhatsApp'
                    : imessage
                      ? 'Send these separate messages through Messages'
                      : 'Sending is unavailable; saves your local draft'
              }
              disabled={sendBlock !== null}
              onClick={() => void requestSend()}
            >
              {inlineInbox ? (
                <>
                  <span className="brief-visually-hidden">Send</span>
                  <Icon name="send" size={16} />
                </>
              ) : (
                <span>Send</span>
              )}
              {!inlineInbox && contactCompact && <Icon name="send" size={16} />}
            </Button>
          </>
        ) : null}
      </div>
      {slack && delivery.error && <p role="alert">{delivery.error}</p>}
      {whatsapp && whatsappDelivery.error && <p role="alert">{whatsappDelivery.error}</p>}
      {imessage && imessageDelivery.error && <p role="alert">{imessageDelivery.error}</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <Button variant="secondary" size="compact" disabled={directImessageLocked} onClick={() => void flush(true)}>
            Retry save
          </Button>
          <Button variant="secondary" size="compact" onClick={() => void reload()}>
            Check saved version
          </Button>
        </div>
      )}
      {conflict && (
        <div className="chat-draft-conflict">
          <p>Saved version:</p>
          <pre>{conflict.body || '(Empty message)'}</pre>
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              apply(conflict);
              setBody(conflict.body);
              setComposition(conflict.slackComposition ?? null);
              setQuote(conflict.whatsappPreparation?.quote ?? null);
              setWhatsappMentions(conflict.whatsappPreparation?.mentions ?? []);
              setError('');
              setStatus('Saved locally');
              setConflict(null);
            }}
          >
            Use saved version
          </Button>
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              apply(conflict);
              setConflict(null);
              void flush(true);
            }}
          >
            Save my text over this version
          </Button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {!sending && !completed && !inlineDraftNote && !canSendDraft && (
        <p className={`chat-local-note${timelineIdle && whatsapp ? ' brief-visually-hidden' : ''}`}>{localDraftNote}</p>
      )}
    </section>
  );
}

// Each mounted composer owns one immutable destination. Never reuse a post as a reply.
// Both Teams queues recover from rejected writes so the next edit can save.
// Keep the actual result separate from that recovery chain.
function useTeamsSaveCheck(targetKey: string) {
  const latest = useRef<Promise<boolean> | null>(null);
  useLayoutEffect(() => {
    latest.current = null;
    return registerLocalDraft({
      blocks: () => latest.current !== null,
      editToken: () => latest.current,
      flush: async () => {
        while (latest.current) {
          const pending: Promise<boolean> = latest.current;
          const ok = await pending;
          if (pending === latest.current) return ok;
        }
        return true;
      },
    });
  }, [targetKey]);
  return (write: Promise<unknown>) => {
    const result = write.then(
      () => true,
      () => false,
    );
    latest.current = result;
    void result.then((ok) => {
      if (ok && latest.current === result) latest.current = null;
    });
  };
}

export function TeamsDraftComposer({
  target,
  label,
  destination,
  permissions,
  focusRequest,
}: {
  target: TeamsDraftTarget;
  label: string;
  destination?: TeamsConversation;
  permissions?: TeamsPermissions;
  /** A message's Reply asks for focus: the field takes it once the draft loads, and the request is consumed. */
  focusRequest?: string | undefined;
}) {
  const [delivery, setDelivery] = useState<'idle' | 'busy' | 'refused' | 'uncertain' | 'sent' | 'uncleared'>('idle');
  /** The reason of a 'refused' delivery that the live test send guard refused (add-personal-test-profiles D12). */
  const [guardRefusal, setGuardRefusal] = useState<LiveTestRefusal | null>(null);
  const canSend =
    destination &&
    (permissions?.send ?? true) &&
    destination.id === target.conversation &&
    (destination.kind === 'channel' ? !!destination.teamId : target.root === null);
  const locked = delivery === 'uncertain' || delivery === 'busy' || delivery === 'uncleared';
  const { account, conversation, root } = target;
  const [draft, setDraft] = useState<TeamsDraft | null>();
  const [status, setStatus] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [mentions, setMentions] = useState<{ id: string; name: string }[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[] | null>(null);
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [pickerError, setPickerError] = useState('');
  const [showPeople, setShowPeople] = useState(false);
  const trackSave = useTeamsSaveCheck(JSON.stringify([account, conversation, root]));
  const queue = useRef<Promise<TeamsDraft> | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // The picker and file handles are local to this Teams thread. The text queue does not save them.
  const picker = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    const remove = registerLocalDraft({
      blocks: () => picker.current !== null,
      flush: async () => picker.current === null,
    });
    return () => {
      picker.current = null;
      remove();
    };
  }, [account, conversation, root]);
  useLayoutEffect(() => {
    if (!files.length || locked) return;
    const key = JSON.stringify(['teams-files', account, conversation, root]);
    const release = claimComposer(key, {
      focus: () => field.current?.focus(),
      composeId: () => key,
      close: async () => 'unsaved',
      abandon: () => {},
    });
    if (release) return release;
  }, [account, conversation, root, files, locked]);
  const [consumedFocus, consumeFocus] = useNavigationVisitState<string>(CHAT_REPLY_FOCUS_VISIT_SLOT);
  const loaded = !!draft;
  // The same rule as the shared composer: focus once per request, then record it as consumed for this visit.
  useEffect(() => {
    if (!loaded || !needsChatReplyFocus(focusRequest, consumedFocus)) return;
    consumeFocus(focusRequest!);
    field.current?.focus({ preventScroll: true });
  }, [loaded, focusRequest, consumedFocus, consumeFocus]);
  useEffect(() => {
    let current = true;
    const pending = Promise.resolve().then(() => brief().getTeamsDraft({ account, conversation, root }));
    queue.current = pending;
    pending.then(
      (value) => {
        if (current) {
          setDraft(value);
          if (value.pending) setDelivery('uncertain');
        }
      },
      () => {
        if (current) setDraft(null);
      },
    );
    return () => {
      current = false;
    };
  }, [account, conversation, root]);
  if (!draft) return <p role="status">{draft === null ? 'Draft unavailable.' : 'Loading draft…'}</p>;
  async function sendText() {
    if (!canSend || !draft || locked || (!draft.body.trim() && !files.length) || status !== 'saved' || !queue.current)
      return;
    setDelivery('busy');
    setGuardRefusal(null);
    try {
      const frozen = await queue.current;
      if (frozen.body !== draft.body) {
        setDelivery('refused');
        return;
      }
      const channel = destination.kind === 'channel' ? { teamId: destination.teamId!, root } : { root: null };
      const result = await brief().teamsAction({
        accountKey: account,
        attempt: crypto.randomUUID(),
        draft: { version: frozen.version, generation: frozen.generation },
        action: {
          kind: 'send',
          conversation,
          ...channel,
          body: frozen.body,
          mentions: mentions.map((person) => person.id),
          files: files.map((file) => file.id),
        },
      });
      if (result !== 'confirmed') {
        setDelivery(typeof result === 'string' ? result : 'uncertain');
        return;
      }
      try {
        const cleared = await brief().getTeamsDraft({ account, conversation, root });
        if (cleared.pending || cleared.version <= frozen.version || cleared.generation !== frozen.generation)
          throw Error('teams-draft-stale');
        queue.current = Promise.resolve(cleared);
        setDraft(cleared);
        setMentions([]);
        setFiles([]);
        setDelivery('sent');
      } catch {
        setDelivery('uncleared');
      }
    } catch (cause) {
      // A live test guard refusal sent nothing: it reads as refused, with its reason, and the text stays.
      const refusal = liveTestRefusalIn(cause);
      setGuardRefusal(refusal);
      setDelivery(refusal ? 'refused' : 'uncertain');
    }
  }
  function edit(body: string) {
    if (!draft || !queue.current || locked) return;
    setDelivery('idle');
    setDraft({ ...draft, body });
    setMentions([]);
    setStatus('saving');
    const previousSave = queue.current;
    const next = previousSave.then((previous) => brief().saveTeamsDraft({ ...previous, body }));
    // A failed local save never advances the destination version. Keep the last confirmed snapshot.
    trackSave(next);
    const recovered = next.catch(() => previousSave);
    queue.current = recovered;
    next.then(
      () => {
        if (queue.current === recovered) setStatus('saved');
      },
      () => {
        if (queue.current === recovered) setStatus('failed');
      },
    );
  }
  async function openPeople() {
    if (!permissions?.mentions || !canSend || locked) return;
    try {
      const next = await brief().getTeamsRecipients(account);
      setPeople(next);
      setShowPeople(true);
      setPickerError('');
    } catch {
      setPickerError('Mentions are unavailable.');
    }
  }
  function chooseMention(person: { id: string; name: string }) {
    if (!draft || !people?.some((item) => item.id === person.id)) return;
    const heldMentions = mentions;
    const next = `${draft.body}${draft.body && !/\s$/.test(draft.body) ? ' ' : ''}@${person.name} `;
    edit(next);
    setMentions(heldMentions.some((item) => item.id === person.id) ? heldMentions : [...heldMentions, person]);
    setShowPeople(false);
  }
  async function attachFile() {
    if (!permissions?.files || !canSend || locked || picker.current) return;
    const request = Symbol();
    picker.current = request;
    try {
      const picked = await brief().pickTeamsFiles(account, conversation, root);
      if (picker.current !== request) return;
      setFiles((held) => [...held, ...picked.filter((file) => !held.some((old) => old.id === file.id))]);
      setPickerError('');
    } catch {
      if (picker.current === request) setPickerError('Couldn’t attach the file.');
    } finally {
      if (picker.current === request) picker.current = null;
    }
  }
  return (
    <div className="chat-composer chat-composer--timeline teams-draft" data-draft={draft.body ? 'filled' : 'empty'}>
      <textarea
        ref={field}
        rows={2}
        aria-label={label}
        readOnly={locked}
        placeholder={destination?.kind === 'channel' && !target.root ? 'Message #' + destination.name : label}
        value={draft.body}
        onChange={(event) => edit(event.currentTarget.value)}
      />
      <div className="teams-draft__tools">
        {permissions?.mentions && canSend && (
          <Button size="compact" variant="ghost" disabled={locked} onClick={() => void openPeople()}>
            Mention
          </Button>
        )}
        {showPeople && people && (
          <div className="teams-people-picker" aria-label="Mention a person">
            {people.map((person) => (
              <Button key={person.id} size="compact" variant="ghost" onClick={() => chooseMention(person)}>
                {person.name}
              </Button>
            ))}
            {!people.length && <p>No verified people available.</p>}
          </div>
        )}
        {permissions?.files && canSend && (
          <Button size="compact" variant="ghost" disabled={locked} onClick={() => void attachFile()}>
            Attach file
          </Button>
        )}
      </div>
      {files.length > 0 && (
        <ul className="teams-draft-files">
          {files.map((file) => (
            <li key={file.id}>
              {file.name}{' '}
              <Button
                size="compact"
                variant="ghost"
                disabled={locked}
                onClick={() => setFiles((held) => held.filter((item) => item.id !== file.id))}
              >
                Remove {file.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {pickerError && <p role="alert">{pickerError}</p>}
      <div className="chat-composer__actions">
        <span className="chat-composer__status" role="status" data-sending={delivery === 'busy' || undefined}>
          {delivery === 'busy'
            ? 'Sending…'
            : delivery === 'uncertain'
              ? 'Couldn’t confirm delivery. Check Teams before sending again.'
              : delivery === 'uncleared'
                ? 'Sent. Couldn’t clear the draft.'
                : delivery === 'sent'
                  ? 'Sent'
                  : delivery === 'refused'
                    ? guardRefusal
                      ? liveTestRefusalText(guardRefusal)
                      : 'Message not sent. Review the draft and try again.'
                    : status === 'failed'
                      ? 'Couldn’t save. Copy your text before you leave.'
                      : status === 'saving'
                        ? 'Saving…'
                        : canSend
                          ? draft.body
                            ? 'Saved in Brief'
                            : ''
                          : draft.body
                            ? 'Saved in Brief. Sending unavailable.'
                            : 'Draft only. Sending unavailable.'}
        </span>
        {status === 'failed' && (
          <Button size="compact" variant="ghost" onClick={() => edit(draft.body)}>
            Retry
          </Button>
        )}
        {canSend && (
          <Button
            className="teams-draft__send"
            aria-label="Send"
            aria-busy={delivery === 'busy' || undefined}
            size="compact"
            disabled={locked || status !== 'saved' || (!draft.body.trim() && !files.length)}
            onClick={sendText}
          >
            <span>Send</span>
          </Button>
        )}
        {draft.body && (!locked || delivery === 'busy') && (
          <Button size="compact" variant="ghost" disabled={locked} onClick={() => edit('')}>
            Discard draft
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * A new Teams chat (unify-teams-shared-surfaces 5.11). Its text and people are a chat_drafts row of the Teams account
 * (the Teams draft owner), saved on each change at the next revision, so they stay across a relaunch and list in Inbox
 * Drafts. The first send names that saved draft, and main refuses it when the draft changed; the draft goes only when
 * Teams confirms the send. `draftId` opens one saved draft (an Inbox Drafts row), else the account's newest.
 */
export function NewTeamsComposer({
  account,
  draftId,
  onEditing,
  onPreparing,
  onConversationReady,
}: {
  account: string;
  draftId?: string | undefined;
  onEditing?: (editing: boolean) => void;
  onPreparing?: (preparing: boolean) => void;
  onConversationReady?: (target: { accountId: string; nativeConversationId: string; messageId: string }) => void;
}) {
  const [people, setPeople] = useState<{ id: string; name: string }[] | null>(null);
  const [recipients, setRecipients] = useState<{ id: string; name: string }[]>([]);
  const [mentions, setMentions] = useState<string[]>([]);
  const [body, setBody] = useState('');
  const [delivery, setDelivery] = useState<'idle' | 'busy' | 'uncertain' | 'refused' | 'confirmed'>('idle');
  const [error, setError] = useState('');
  const [guardRefusal, setGuardRefusal] = useState<LiveTestRefusal | null>(null);
  // The saved draft's identity and revision, and the save chain that keeps the saves in order.
  const saved = useRef<{ id: string | null; revision: number }>({ id: null, revision: 0 });
  const trackSave = useTeamsSaveCheck(JSON.stringify([account, draftId]));
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const [loaded, setLoaded] = useState(false);
  const [handoff, setHandoff] = useState<{ conversationId: string; messageId: string } | null>(null);
  useEffect(() => {
    let current = true;
    setPeople(null);
    setRecipients([]);
    setMentions([]);
    setLoaded(false);
    saved.current = { id: null, revision: 0 };
    void brief()
      .getTeamsRecipients(account)
      .then(
        (rows) => {
          if (current) setPeople(rows);
        },
        () => {
          if (current) setError('Recipients are unavailable.');
        },
      );
    void brief()
      .getNewTeamsChatDraft(draftId ? { id: draftId } : { account })
      .then(
        (draft) => {
          if (!current) return;
          if (draft) {
            saved.current = { id: draft.id, revision: draft.revision };
            setBody(draft.body);
            setRecipients(draft.recipients);
            // Main reports a first send that is in flight or uncertain. The draft stays locked until it settles.
            if (draft.pending) setDelivery('uncertain');
          }
          setLoaded(true);
        },
        () => {
          if (current) setError('The saved draft could not be opened.');
        },
      );
    return () => {
      current = false;
    };
  }, [account, draftId]);
  /** Saves the text and people as the next revision of the new chat's draft, after any save still in flight. */
  const save = (next: { body: string; recipients: { id: string; name: string }[] }): void => {
    const write = saving.current.then(async () => {
      const result = await brief().saveNewTeamsChatDraft({
        account,
        id: saved.current.id,
        revision: saved.current.revision,
        body: next.body,
        recipients: next.recipients,
      });
      saved.current = { id: result.id, revision: result.revision };
      setError('');
    });
    trackSave(write);
    saving.current = write.catch(() => setError('The draft could not be saved.'));
  };
  useEffect(() => onEditing?.(!!body || recipients.length > 0), [body, recipients, onEditing]);
  useEffect(() => onPreparing?.(delivery === 'busy'), [delivery, onPreparing]);
  useEffect(() => {
    if (!handoff || !onConversationReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = async () => {
      try {
        const view = await brief().readTeamsView({
          account,
          conversation: handoff.conversationId,
          direct: true,
          around: handoff.messageId,
        });
        if (!active) return;
        if (
          view.conversations.some((conversation) => conversation.id === handoff.conversationId) &&
          view.messages.some((message) => message.id === handoff.messageId)
        ) {
          setHandoff(null);
          onConversationReady({
            accountId: account,
            nativeConversationId: handoff.conversationId,
            messageId: handoff.messageId,
          });
          return;
        }
      } catch {
        if (!active) return;
      }
      timer = setTimeout(() => void check(), 1000);
    };
    void check();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [account, handoff, onConversationReady]);
  const locked = !loaded || delivery === 'busy' || delivery === 'uncertain' || delivery === 'confirmed';
  async function send() {
    if (
      locked ||
      !body.trim() ||
      !recipients.length ||
      !people ||
      recipients.some((person) => !people.some((known) => known.id === person.id))
    )
      return;
    setDelivery('busy');
    setGuardRefusal(null);
    try {
      await saving.current;
      const draft = saved.current;
      if (!draft.id) throw Error('teams-draft-stale');
      const attempt = crypto.randomUUID();
      const result = await brief().teamsAction({
        accountKey: account,
        attempt,
        newChat: { id: draft.id, revision: draft.revision },
        action: { kind: 'start', recipients: recipients.map((person) => person.id), body, mentions, files: [] },
      });
      const state = typeof result === 'string' ? result : result.state;
      setDelivery(state);
      if (state === 'confirmed') {
        saved.current = { id: null, revision: 0 };
        setBody('');
        setRecipients([]);
        if (typeof result === 'object' && result.attempt === attempt)
          setHandoff({ conversationId: result.conversationId, messageId: result.messageId });
      }
    } catch (cause) {
      // A live test guard refusal sent nothing: the composer stays open with the text.
      const refusal = liveTestRefusalIn(cause);
      setGuardRefusal(refusal);
      setDelivery(refusal ? 'idle' : 'uncertain');
    }
  }
  const changeRecipients = (next: { id: string; name: string }[]): void => {
    setRecipients(next);
    save({ body, recipients: next });
  };
  return (
    <div className="message-compose__chat teams-new-composer">
      <div className="message-compose__to">
        <span>To</span>
        <div className="teams-people-picker" aria-label="Teams recipients">
          {recipients.map((person) => (
            <Button
              key={person.id}
              size="compact"
              variant="secondary"
              disabled={locked}
              onClick={() => {
                changeRecipients(recipients.filter((item) => item.id !== person.id));
                setMentions((held) => held.filter((id) => id !== person.id));
              }}
            >
              {person.name} ×
            </Button>
          ))}
          {people
            ?.filter((person) => !recipients.some((item) => item.id === person.id))
            .map((person) => (
              <Button
                key={person.id}
                size="compact"
                variant="ghost"
                disabled={locked}
                onClick={() => changeRecipients([...recipients, person])}
              >
                {person.name}
              </Button>
            ))}
        </div>
      </div>
      {/* Without recipients a new chat cannot start: the native Teams adapter supplies none (docs/sources/teams.md). */}
      {people?.length === 0 && (
        <p role="status">Brief cannot start a new Teams chat. Open an existing Teams chat to send a message.</p>
      )}
      <textarea
        className="message-compose__body"
        aria-label="Message"
        placeholder="Write your message..."
        value={body}
        disabled={locked || people?.length === 0}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setBody(next);
          setMentions([]);
          setDelivery('idle');
          save({ body: next, recipients });
        }}
      />
      {recipients.map((person) => (
        <Button
          key={person.id}
          size="compact"
          variant="ghost"
          disabled={locked}
          onClick={() => {
            const next = `${body}${body && !/\s$/.test(body) ? ' ' : ''}@${person.name} `;
            setBody(next);
            setMentions((held) => (held.includes(person.id) ? held : [...held, person.id]));
            save({ body: next, recipients });
          }}
        >
          Mention {person.name}
        </Button>
      ))}
      <div className="message-compose__actions">
        {(delivery === 'busy' || delivery === 'confirmed') && (
          <span className="chat-composer__status" data-sending role="status">
            {delivery === 'busy' ? 'Sending…' : handoff ? 'Sent · Syncing conversation…' : 'Sent'}
          </span>
        )}
        <Button
          aria-label="Send"
          aria-busy={delivery === 'busy' || undefined}
          disabled={locked || !body.trim() || !recipients.length || !people?.length}
          onClick={() => void send()}
        >
          <Icon name="send" size={16} /> <span>Send</span>
        </Button>
      </div>
      {delivery === 'uncertain' && <p role="status">Couldn’t confirm delivery. Check Teams before sending again.</p>}
      {delivery === 'refused' && <p role="status">Message not sent. Review recipients and try again.</p>}
      {guardRefusal && <p role="alert">{liveTestRefusalText(guardRefusal)}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
