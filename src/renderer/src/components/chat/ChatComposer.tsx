import { useContext as useReplyContext } from 'react';
import { InboxReplyLayout } from '../inbox/InboxReplyLayout';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { rendererRevealLabel } from '../../lib/platform';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useBeforeUnload, useBlocker } from 'react-router-dom';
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
import { ImessageSendControls } from './ImessageSendControls';
import type { ImessageSendService } from '../../../../shared/web/imessageSend';
import { insertMarkers, type ComposerMark } from '../../../../shared/web/composerMarkers';
import {
  ComposerActions,
  ComposerTip,
  ComposerFormatRow,
  composerControlMeta,
  composerControlSet,
  type ComposerControl,
} from '../compose/ComposerControls';
import { EmojiPicker, type PickedEmoji } from '../emoji/EmojiPicker';
import { useRecentEmoji, useSlackEmojiCatalog } from '../emoji/useEmojiPickerData';
import { SlackPreview, slackCatalogEmojiMap } from './SlackComposeTools';
import { SlackMentionPicker } from './SlackMentionPicker';
import { SlackSendStatus, type SlackResendPreview } from './SlackSendStatus';
import { WhatsappSendControls } from './WhatsappSendControls';
import { WhatsappGroupCreation } from './WhatsappGroupCreation';
import { WhatsappMentionPicker } from './WhatsappMentionPicker';
const sameComposition = (
  left: SlackComposition | null | undefined,
  right: SlackComposition | null | undefined,
): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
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
/** The one Messages service wording, shared by the composer header and the send preview. */
const imessageServiceLabel = (service: ImessageSendService | null | undefined): string =>
  service === 'sms' ? 'SMS/MMS' : service === 'imessage' ? 'iMessage' : 'Service unknown';
export function needsChatReplyFocus(request: string | undefined, consumed: string | undefined): boolean {
  return !!request && consumed !== request;
}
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
  flushRef,
  embedded = false,
  contactCompact = false,
  timeline = false,
  carryRef,
  carry,
  onPresentationChange,
  onDraftStarted,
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
  /**
   * Holds this composer's save while it is mounted: a host that unmounts it on its own (a Contact's reply box changing
   * channel) saves the pending text first, since unmounting clears the pending save. Resolves false when not saved.
   */
  flushRef?: { current: (() => Promise<boolean>) | null } | undefined;
  /**
   * In a Contact's reply box (contact-reply): no WhatsApp or Messages send preview, today's save as the time alone, and
   * a field that grows instead of a resize handle. The formatting row and action icons stay (composer-controls).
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
}): JSX.Element {
  const { revision, fileProgress } = useChatState(),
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
  const [consumedFocus, consumeFocus] = useNavigationVisitState<string>(CHAT_REPLY_FOCUS_VISIT_SLOT);
  const [consumedQuote, consumeQuote] = useNavigationVisitState<string>(CHAT_REPLY_QUOTE_VISIT_SLOT);
  const inlineInbox = useReplyContext(InboxReplyLayout);
  const [formatOpen, setFormatOpen] = useState(false);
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
    textarea.current?.focus({ preventScroll: true });
  }, [focusRequest, consumedFocus, consumeFocus]);
  const text = useRef(body),
    mentionMetadata = useRef(composition),
    quoteRef = useRef(quote),
    whatsappMentionsRef = useRef(whatsappMentions),
    editVersion = useRef(0),
    saved = useRef(initial),
    mounted = useRef(true),
    active = useRef<Promise<boolean> | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    blockedRef = useRef(false);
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
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      blockedRef.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let current = true;
    void flush().then((ok) => {
      if (current && blocker.state === 'blocked') {
        if (ok) blocker.proceed();
        else blocker.reset();
      }
    });
    return () => {
      current = false;
    };
  }, [blocker, flush]);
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
          (!slack || sameComposition(mentionMetadata.current, current.slackComposition));
        saved.current = null;
        if (whatsapp) setReleasedWhatsappDraftId(current.id);
        setDraft(null);
        setConflict(null);
        setError('');
        // The sent text goes with its mention spans: a box left empty with them would stay dirty and save spans past
        // the end of an empty body.
        if (unchangedText) {
          text.current = '';
          mentionMetadata.current = null;
          setBody('');
          setComposition(null);
        }
        setStatus(unchangedText ? '' : 'Saving…');
        if (imessage && !target.nativeConversationId)
          setNotice(
            'Messages accepted the parts. Check Messages for delivery status. Choose the recipient and service again to start another message.',
          );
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
    if (!(await flush(true))) return;
    try {
      await work(saved.current!.id);
      await reload();
    } catch {
      setError('File action failed. Retry or review this account in Settings.');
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
      await delivery.send(current.revision, current.id);
      setNotice('');
    } catch {
      setNotice('Could not start delivery. Your saved text remains here.');
    }
  };
  const sendWhatsapp = async (): Promise<void> => {
    if (!whatsappSending) return;
    if (!whatsappReady) {
      setNotice('Review the WhatsApp preview and wait for ready files before sending.');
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
      await whatsappDelivery.send(current.revision, reviewedFilePreview?.previewId);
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
        setNotice('Could not start WhatsApp delivery. Your saved draft remains here.');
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
      await imessageDelivery.send(current, reviewedService);
    } catch {
      setNotice('Could not confirm Messages delivery. Check Messages before trying again.');
    }
  };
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
  const createWhatsappGroup = async (): Promise<void> => {
    if (!whatsappSending) return;
    if (!(await flush(true))) return;
    const current = saved.current;
    if (!current?.whatsappPreparation?.group || current.nativeConversationId) return;
    try {
      await whatsappDelivery.createGroup(current.revision);
      await reload();
      setNotice('Review group membership, then send your message separately.');
    } catch {
      setNotice('Could not create the WhatsApp group. Check the saved operation before trying again.');
    }
  };
  const prepareResend = async (attemptId: string): Promise<SlackResendPreview | null> => {
    const attempt = visibleAttempts.find((item) => item.id === attemptId);
    if (
      !attempt ||
      !target.nativeConversationId ||
      attempt.nativeConversationId !== target.nativeConversationId ||
      attempt.parentId !== target.parentId ||
      attempt.accountId !== target.accountId
    ) {
      setNotice('The Slack destination changed. Review this draft before sending again.');
      return null;
    }
    if (draft?.files.length) {
      setNotice('Remove attached files before sending text to Slack.');
      return null;
    }
    if (!text.current.trim()) {
      setNotice('Write a message before sending.');
      return null;
    }
    try {
      serializeSlackComposition(text.current, mentionMetadata.current);
    } catch {
      setNotice('Review the message formatting or length before sending.');
      return null;
    }
    const version = editVersion.current;
    if (!(await flush(true))) return null;
    const current = saved.current;
    if (
      version !== editVersion.current ||
      !current ||
      (current.id !== attempt.draftId && recoveredAttempt?.id !== attempt.id) ||
      current.files.length ||
      current.nativeConversationId !== attempt.nativeConversationId ||
      current.parentId !== attempt.parentId ||
      current.accountId !== attempt.accountId
    ) {
      setNotice('The draft changed. Review the current text before sending again.');
      return null;
    }
    setNotice('');
    return {
      body: current.body,
      revision: current.revision,
      nativeConversationId: current.nativeConversationId,
      parentId: current.parentId,
      teamId: attempt.teamId,
      editVersion: version,
    };
  };
  const confirmResend = (attemptId: string, preview: SlackResendPreview): void => {
    const current = saved.current;
    if (
      editVersion.current !== preview.editVersion ||
      !current ||
      current.revision !== preview.revision ||
      current.body !== preview.body ||
      current.nativeConversationId !== preview.nativeConversationId ||
      current.parentId !== preview.parentId ||
      text.current !== preview.body ||
      !sameComposition(mentionMetadata.current, current.slackComposition)
    ) {
      setNotice('The draft changed. Review the current text before sending again.');
      return;
    }
    void delivery.resend(attemptId, preview.revision).catch(() => {});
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
    queueMicrotask(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(mentionRange.start + label.length, mentionRange.start + label.length);
    });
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
    const caret = textarea.current?.selectionStart ?? body.length;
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
    queueMicrotask(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(start + visible.length, start + visible.length);
    });
  };
  // composer-controls: only the controls this source can send. WhatsApp mention is for groups only.
  const whatsappGroup = whatsapp && !!(draft?.nativeConversationId ?? target.nativeConversationId)?.endsWith('@g.us');
  const controlSet = composerControlSet(target.source, { group: whatsappGroup });
  const lockedReason = directImessageLocked ? 'Check Messages before another send.' : null;
  // Markers go in as ordinary draft text through the same edit path as typing, so mention metadata moves with them.
  const format = (mark: ComposerMark): void => {
    const input = textarea.current;
    if (!input || (!slack && !whatsapp)) return;
    const next = insertMarkers(body, input.selectionStart, input.selectionEnd, mark, slack ? 'slack' : 'whatsapp');
    edit(next.body, slack ? editSlackComposition(body, next.body, composition) : null);
    if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, next.body, whatsappMentions));
    setMentionRange(null);
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(next.caret, next.caret);
    });
  };
  // Slack Mention types `@` at the cursor, which opens the people picker as typing it does.
  const startSlackMention = (): void => {
    const input = textarea.current;
    if (!input) return;
    const caret = input.selectionEnd;
    const prefix = caret > 0 && !/[\s(]/.test(body[caret - 1]!) ? ' ' : '';
    const nextBody = body.slice(0, caret) + prefix + '@' + body.slice(caret);
    const at = caret + prefix.length;
    edit(nextBody, editSlackComposition(body, nextBody, composition));
    setMentionRange({ start: at, end: at + 1, query: '' });
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(at + 1, at + 1);
    });
  };
  // composer-controls: the chosen emoji goes in as ordinary draft text at the cursor, or in place of the selection,
  // through the same edit path as typing, so mention spans move and the draft saves as usual. Nothing is sent.
  const openEmoji = (): void => {
    const input = textarea.current;
    emojiSelection.current = input ? { start: input.selectionStart, end: input.selectionEnd } : null;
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
    const end = Math.min(held?.end ?? input.selectionEnd, body.length);
    const start = Math.min(held?.start ?? input.selectionStart, end);
    const nextBody = body.slice(0, start) + inserted + body.slice(end);
    edit(nextBody, slack ? editSlackComposition(body, nextBody, composition) : null);
    if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, nextBody, whatsappMentions));
    setMentionRange(null);
    recentEmoji.record(picked, slack ? target.accountId : undefined);
    // After the whole inserted text: an emoji can be more than one UTF-16 code unit.
    const caret = start + inserted.length;
    emojiCaret.current = caret;
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  };
  // The popover returns focus to its trigger when it closes; after a pick, focus goes back to the field instead.
  const emojiCloseFocus = (event: Event): void => {
    const caret = emojiCaret.current;
    emojiCaret.current = null;
    const input = textarea.current;
    if (caret === null || !input) return;
    event.preventDefault();
    input.focus();
    input.setSelectionRange(caret, caret);
  };
  const formatControls: ComposerControl[] = controlSet.format.map((mark) => ({
    id: mark,
    ...composerControlMeta(mark, target.source),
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
    return [{ ...meta, pressed: showSlackPreview, onActivate: () => setShowSlackPreview((open) => !open) }];
  });
  const attach = actionControls.find((action) => action.id === 'attach');
  const attachedOnOpen = useRef(false);
  useEffect(() => {
    if (!attachOnOpen || attachedOnOpen.current || !attach || attach.disabled) return;
    attachedOnOpen.current = true;
    attach.onActivate();
  }, [attach, attachOnOpen]);
  const unknownDelivery =
    visibleAttempts.some((attempt) => attempt.state === 'uncertain') ||
    whatsappBatches.some((batch) => batch.operations.some((operation) => operation.state === 'uncertain')) ||
    imessageDelivery.batches.some((batch) => batch.parts.some((part) => part.state === 'uncertain'));
  const presentationError =
    error ||
    delivery.error ||
    whatsappDelivery.error ||
    imessageDelivery.error ||
    (unknownDelivery ? 'Outcome unknown. Open reply to review delivery before sending again.' : null);
  const presentationStatus =
    notice ||
    (delivery.busy || whatsappDelivery.busy || imessageDelivery.busy
      ? 'Sending…'
      : visibleAttempts.length || whatsappBatches.length || imessageDelivery.batches.length
        ? 'Delivery details available. Open reply to review.'
        : status || null);
  const hasDraft = !!draft || !!body || !!quote;
  const empty = !body.trim() && !draft?.files.length;
  const timelineIdle = timeline && empty && !regionFocused;
  const timelineQuoteOnly = timelineIdle && whatsapp && !!quote;
  const inlineDraftNote = timelineIdle && slack && !reply;
  const localDraftNote =
    (slack || whatsappSending || imessage) && offerSend
      ? 'Local draft · Send only when ready'
      : offerSend
        ? 'Local draft · Sending is unavailable'
        : 'Local draft · Saved on this Mac';
  const compactFormats = ['bold', 'italic', 'code', 'link'];
  const shownFormats = timelineIdle
    ? formatControls.filter((control) => slack && compactFormats.includes(control.id))
    : formatControls;
  const shownActions = timelineIdle
    ? actionControls.filter((control) => (slack ? reply : control.id !== 'mention'))
    : actionControls;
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
    !!recoveredAttempt ||
    !!presentationError ||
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
      {imessage && (
        <div className="chat-imessage-destination">
          <p>
            {imessageServiceLabel(knownImessageService)}
            {knownImessageService ? '' : ' · refresh this conversation before sending'}
            {' · To '}
            {chatDestinationLabel(target, draft, conversationLabel)}
          </p>
          {draft?.parentId && (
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
      <div hidden={(contactCompact && !expanded) || (!!inlineInbox && !formatOpen)}>
        <ComposerFormatRow controls={shownFormats} label={slack ? 'Slack formatting' : 'WhatsApp formatting'} />
      </div>
      <textarea
        ref={textarea}
        className={embedded ? 'chat-composer__field--embedded' : undefined}
        aria-label={reply ? 'Reply message' : 'Message'}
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
        onChange={(event) => {
          const next = event.target.value;
          edit(next, slack ? editSlackComposition(body, next, composition) : null);
          if (next.trim()) onDraftStarted?.();
          if (whatsapp) setWhatsappMentions(editWhatsappMentions(body, next, whatsappMentions));
          if (slack && !(event.nativeEvent as InputEvent).isComposing) {
            const caret = event.target.selectionStart;
            const prefix = next.slice(0, caret);
            const match = /(?:^|[\s(])@([^\s@]{0,200})$/.exec(prefix);
            const insideCode = prefix.split('`').length % 2 === 0;
            setMentionRange(
              match && !insideCode ? { start: caret - match[1]!.length - 1, end: caret, query: match[1]! } : null,
            );
          } else setMentionRange(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void (offerSend
              ? slack
                ? sendSlack()
                : whatsappSending
                  ? sendWhatsapp()
                  : imessage
                    ? sendImessage()
                    : unavailable()
              : flush(true));
          }
        }}
      />
      {slack && showSlackPreview && <SlackPreview body={body} composition={composition} emoji={slackPreviewEmoji} />}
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
        <ul className="chat-draft-files">
          {draft.files.map((file) => {
            const progress = fileProgress[file.id];
            return (
              <li key={file.id}>
                <strong>{file.filename}</strong>
                <span>
                  {file.state === 'pending'
                    ? progress
                      ? `Copying ${Math.min(100, Math.round((progress.copied / Math.max(1, progress.total)) * 100))}%`
                      : 'Staging…'
                    : file.state === 'ready'
                      ? `${file.bytes?.toLocaleString() ?? 'Unknown'} bytes · Ready`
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
      {!embedded && whatsapp && (body.trim() || !!draft?.files.length) && (
        <section className="chat-whatsapp-preview" aria-label="WhatsApp send preview">
          <h3>WhatsApp send preview</h3>
          <ol>
            {body.trim() && (
              <li>
                Text · once
                {whatsappMentions.length
                  ? ` · ${whatsappMentions.length} selected ${whatsappMentions.length === 1 ? 'mention' : 'mentions'}`
                  : ''}
                {quote ? ' · quoted reply' : ''}
              </li>
            )}
            {draft?.files.map((file) => (
              <li key={file.id}>
                {file.filename} ·{' '}
                {file.state !== 'ready' || file.bytes === null || file.bytes > WHATSAPP_MAX_FILE_BYTES
                  ? 'Unavailable or still staging'
                  : reviewedFilePreview
                    ? (() => {
                        const actual = reviewedFilePreview.files.find((item) => item.id === file.id);
                        return actual?.documentFallback
                          ? 'Document fallback'
                          : actual
                            ? actual.presentation[0]!.toUpperCase() + actual.presentation.slice(1)
                            : 'Inspecting…';
                      })()
                    : 'Inspecting…'}
                {quote && !body.trim() && file === draft.files[0] ? ' · quoted reply' : ''}
              </li>
            ))}
          </ol>
          <p>Files follow in this order. Their verified presentation is shown above.</p>
          {!whatsappReady && <p role="status">Review text length, file readiness and group creation before Send.</p>}
        </section>
      )}
      {embedded && whatsapp && (body.trim() || !!draft?.files.length) && !whatsappReady && (
        <p role="status">Review text length, file readiness and group creation before Send.</p>
      )}
      {!embedded && imessage && (body.trim() || !!draft?.files.length) && (
        <section className="chat-whatsapp-preview" aria-label="Messages send preview">
          <h3>{imessageServiceLabel(knownImessageService)} · send preview</h3>
          <p>To {chatDestinationLabel(target, draft, conversationLabel)}</p>
          <ol>
            {body.trim() && <li>Text · separate message</li>}
            {draft?.files.map((file) => (
              <li key={file.id}>
                {file.filename} · separate message ·{' '}
                {file.state === 'ready' && file.bytes !== null && file.bytes <= 100 * 1024 * 1024
                  ? 'Ready'
                  : 'Unavailable or still staging'}
              </li>
            ))}
          </ol>
          <p>Text goes first, then each file in order. A partial send may leave later parts unsent.</p>
        </section>
      )}
      {slack && !!draft?.files.length && <p role="status">Remove attached files before sending text to Slack.</p>}
      <div className="chat-composer__actions">
        {leading}
        {inlineInbox && shownFormats.length > 0 && (
          <ComposerTip label="Text formatting">
            <button
              type="button"
              className="mail-compose-tools"
              aria-label="Text formatting"
              aria-expanded={formatOpen}
              onClick={() => setFormatOpen((value) => !value)}
            >
              <Icon name="text_format" size={16} />
            </button>
          </ComposerTip>
        )}
        <span hidden={contactCompact && !expanded}>
          <ComposerActions controls={shownActions} />
        </span>
        <span
          className={`chat-composer__status${timelineQuoteOnly && !error ? ' brief-visually-hidden' : ''}`}
          role="status"
        >
          {status}
          {draft && !dirty
            ? ` · ${embedded ? formatListDate(draft.updatedAt, false, Date.now()) : formatRecordDate(draft.updatedAt, false)}`
            : ''}
        </span>
        {inlineDraftNote && <span className="chat-composer__timeline-note">{localDraftNote}</span>}
        {offerSend && (!whatsapp || whatsappSending) ? (
          <Button
            className="chat-send"
            title={
              slack
                ? 'Send this saved message to Slack'
                : whatsapp
                  ? 'Send this saved message to WhatsApp'
                  : imessage
                    ? 'Send these separate messages through Messages'
                    : 'Sending is unavailable; saves your local draft'
            }
            disabled={
              ((inlineInbox || contactCompact || timeline) && empty) ||
              (whatsapp
                ? !whatsappReady || whatsappDelivery.busy
                : imessage
                  ? !imessageReady ||
                    imessageDelivery.busy ||
                    imessageDelivery.batches.some((batch) => batch.revision === draft?.revision)
                  : slack &&
                    (!!draft?.files.length ||
                      delivery.busy ||
                      visibleAttempts.some(
                        (attempt) =>
                          ['prepared', 'waiting', 'dispatching', 'uncertain', 'rejected'].includes(attempt.state) ||
                          (attempt.state === 'acknowledged' &&
                            attempt.draftId === draft?.id &&
                            attempt.draftRevision === draft?.revision),
                      )))
            }
            onClick={() =>
              void (slack ? sendSlack() : whatsappSending ? sendWhatsapp() : imessage ? sendImessage() : unavailable())
            }
          >
            {inlineInbox ? (
              <>
                <span className="brief-visually-hidden">Send</span>
                <Icon name="send" size={16} />
              </>
            ) : (
              'Send'
            )}
            {!inlineInbox && contactCompact && <Icon name="send" size={16} />}
          </Button>
        ) : null}
      </div>
      {slack && (
        <SlackSendStatus
          attempts={visibleAttempts}
          draftId={draft?.id ?? null}
          draftRevision={draft?.revision ?? null}
          draftVersion={editVersion.current}
          resendableAttemptId={recoveredAttempt?.id ?? null}
          busy={delivery.busy}
          onRetry={(id) => {
            void delivery.retry(id).catch(() => {});
          }}
          onCheck={(id) => {
            void delivery.check(id).catch(() => {});
          }}
          onCancel={(id) => {
            void delivery.cancel(id).catch(() => {});
          }}
          onPrepareResend={prepareResend}
          onResend={confirmResend}
        />
      )}
      {whatsappSending && draft?.whatsappPreparation?.group && !draft.nativeConversationId && (
        <WhatsappGroupCreation
          name={draft.whatsappPreparation.group.name}
          members={draft.whatsappPreparation.group.members}
          busy={whatsappDelivery.busy}
          onCreate={() => void createWhatsappGroup()}
        />
      )}
      {whatsappSending && (
        <WhatsappSendControls
          batches={whatsappBatches}
          busy={whatsappDelivery.busy}
          check={(id) => {
            void whatsappDelivery.check(id).catch(() => {});
          }}
          retry={(id, revision) => {
            void whatsappDelivery.retry(id, revision).catch(() => {});
          }}
          sendRemaining={(id, revision) => {
            void whatsappDelivery.sendRemaining(id, revision).catch(() => {});
          }}
          cancel={(id, revision) => {
            void whatsappDelivery.cancel(id, revision).catch(() => {});
          }}
          repeatUncertain={(id, revision) => {
            void whatsappDelivery.repeatUncertain(id, revision).catch(() => {});
          }}
          resolveGroup={(id, groupJid, revision) => {
            void whatsappDelivery.resolveGroup(id, groupJid, revision).catch(() => {});
          }}
        />
      )}
      {imessage && (
        <ImessageSendControls
          destinationLabel={chatDestinationLabel(target, draft, conversationLabel)}
          batches={imessageDelivery.batches}
          busy={imessageDelivery.busy}
          openMessages={imessageDelivery.openMessages}
          check={(batchId, partId) => {
            void imessageDelivery.check(batchId, partId).catch(() => {});
          }}
          retry={(batchId, partId, revision) => {
            void imessageDelivery.retry(batchId, partId, revision).catch(() => {});
          }}
          sendRemaining={(batchId, revision) => {
            void imessageDelivery.sendRemaining(batchId, revision).catch(() => {});
          }}
          cancel={(batchId, revision) => {
            void imessageDelivery.cancel(batchId, revision).catch(() => {});
          }}
          repeatUncertain={(batchId, partId, revision) => {
            void imessageDelivery.repeatUncertain(batchId, partId, revision).catch(() => {});
          }}
        />
      )}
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
      {imessage && directAttemptedId && directImessageLocked && (
        <p role="status">
          Check Messages before another send. <Link to="/chat/new">Start a new Messages message</Link>
        </p>
      )}
      {!inlineDraftNote && (
        <p className={`chat-local-note${timelineIdle && whatsapp ? ' brief-visually-hidden' : ''}`}>{localDraftNote}</p>
      )}
    </section>
  );
}
