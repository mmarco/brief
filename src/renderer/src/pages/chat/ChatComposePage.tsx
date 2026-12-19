import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { RootLink as Link } from '../../components/NavigationLink.js';
import { useNavigationNavigate, useOptionalNavigationHistory } from '../../lib/navigationHistoryContext.js';
import {
  CHAT_CAPABILITIES,
  conversationHref,
  isChatSource,
  type ChatDraft,
  type ChatRecipient,
  type SourceConversation,
} from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { ChatComposer, NewTeamsComposer, type ChatSendStarted } from '../../components/chat/ChatComposer';
import { ConversationComposer } from '../../components/chat/ConversationComposer';
import { TeamsConversationScope } from '../../components/chat/teamsChat';
import { RecipientInput } from '../../components/chat/RecipientInput';
import { CHAT_SOURCE_LABELS } from '../../components/chat/ChatSourceSelector';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { Button, IconButton } from '../../components/ui/button';
import { Icon } from '../../components/ui/Icon';
import { MailComposer } from '../../components/compose/MailComposer';
import { newMessageAccount } from '../../components/inbox/InboxComposePane';
import { useOptionalInboxChoice } from '../../lib/inboxChoice';
import { ComposeLeavePrompt } from '../../components/compose/ComposeLeavePrompt';
import { claimComposer, newComposerKey, onFreshNewMessage } from '../../lib/composeRegistry';
import { rendererPlatform } from '../../lib/platform';
import type { InspectionSummary } from '../../../../shared/web/sourceInspection';
import type { ComposeAccount } from '../../../../shared/web/emailCompose';
import { useSlackSend } from '../../lib/useSlackSend';
import { useWhatsappSend } from '../../lib/useWhatsappSend';
import { useImessageDelivery } from '../../lib/useImessageDelivery';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import type { NewMessageSend } from '../../../../shared/web/newMessageSend';
import { useNewMessageDestination } from '../../lib/useNewMessageDestination';
import { useDraftSends } from '../../lib/useConversationSends';
import { SentMessageStateList } from '../../components/chat/SentMessageState';
import { DRAFTS_PANEL_ID, DraftsPanel } from '../../components/chat/DraftsPanel';
import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
export function ChatComposePage({ unified = false }: { unified?: boolean }): JSX.Element {
  const { draftId } = useParams();
  const [params] = useSearchParams();
  // One New message frame for a new message and a saved draft (messaging-polish D7). React Router keeps the element of
  // sibling routes, so each route keys its own frame: nothing of one composition carries into the next.
  if (draftId) return <MessageComposer key={`draft:${draftId}`} routeDraftId={draftId} />;
  // Every New message entry opens `?compose=message`. Plain `/chat/new` (the earlier New chat page) has no entry in the app.
  return unified || params.get('compose') === 'message' ? <MessageComposer key="new" /> : <NewChat />;
}
/**
 * A local chat draft's editable composer. Embedded in the Inbox reader pane (Inbox › Drafts), it drops the page
 * frame. Eligible Slack drafts retain explicit Send; other sources remain local drafts.
 */
export function LocalDraftEditor({
  id,
  embedded = false,
  whatsappAccountId = null,
  flushRef,
  attachOnOpen = false,
  newMessage = false,
  sendOnOpen = false,
  onSendStarted,
  destinationStopped = false,
  onDraftLoaded,
}: {
  id: string;
  embedded?: boolean | undefined;
  whatsappAccountId?: string | null;
  flushRef?: { current: (() => Promise<boolean>) | null } | undefined;
  attachOnOpen?: boolean;
  newMessage?: boolean;
  sendOnOpen?: boolean;
  onSendStarted?: (send: ChatSendStarted) => void;
  /** New message: Brief stopped waiting for the conversation of the send started here. */
  destinationStopped?: boolean;
  /** New message: reports each read of the draft, so the frame shows the draft's account. */
  onDraftLoaded?: ((draft: ChatDraft) => void) | undefined;
}): JSX.Element {
  const [draft, setDraft] = useState<ChatDraft | null>(null),
    [currentDraftId, setCurrentDraftId] = useState(id),
    [completedImessageOrigin, setCompletedImessageOrigin] = useState(false),
    [imessageService, setImessageService] = useState<'imessage' | 'sms' | null>(null),
    [imessageConversation, setImessageConversation] = useState<SourceConversation | null>(null),
    [error, setError] = useState(''),
    [confirming, setConfirming] = useState(false),
    [discarded, setDiscarded] = useState(false),
    [retainedAccountId, setRetainedAccountId] = useState<string | null>(null),
    [retainedWhatsappAccountId, setRetainedWhatsappAccountId] = useState<string | null>(whatsappAccountId),
    [retainedImessageAccountId, setRetainedImessageAccountId] = useState<string | null>(null),
    // New message: a send started here. Once its draft completes, Brief waits for the conversation identity.
    [sendStarted, setSendStarted] = useState<ChatSendStarted | null>(null),
    [heldAttempt, setHeldAttempt] = useState<SlackSendAttempt | null>(null),
    [restoredAttempt, setRestoredAttempt] = useState<SlackSendAttempt | null>(null),
    // Read when the dialog closes (a tick after the state): a discard sends focus to its status, anything else
    // back to Discard (the dialog has no Radix trigger to return to).
    discardedRef = useRef(false),
    statusRef = useRef<HTMLParagraphElement>(null),
    discardButton = useRef<HTMLButtonElement>(null),
    draftRef = useRef<ChatDraft | null>(null),
    { summaries, revision } = useChatState();
  draftRef.current = draft;
  const draftLoaded = useRef(onDraftLoaded);
  draftLoaded.current = onDraftLoaded;
  const requestSend = useRef<(() => Promise<void>) | null>(null);
  const sendRequested = useRef(false);
  useEffect(() => {
    if (!sendOnOpen || !draft || sendRequested.current || !requestSend.current) return;
    sendRequested.current = true;
    void requestSend.current();
  }, [sendOnOpen, draft]);
  const retainedDelivery = useSlackSend(id, retainedAccountId);
  const whatsappAccounts = summaries.filter(
    (summary) => summary.source === 'whatsapp' && summary.accountId && summary.phase !== 'cleanup-pending',
  );
  const retainedWhatsapp = useWhatsappSend(
    id,
    draft?.source === 'whatsapp'
      ? draft.accountId
      : (retainedWhatsappAccountId ?? whatsappAccounts[0]?.accountId ?? null),
  );
  const imessageAccounts = summaries.filter(
    (summary) => summary.source === 'imessage' && summary.accountId && summary.phase !== 'cleanup-pending',
  );
  const retainedImessage = useImessageDelivery({
    draft: draft?.source === 'imessage' ? draft : null,
    accountId: retainedImessageAccountId ?? imessageAccounts[0]?.accountId ?? null,
    draftId: id,
  });
  // The held conversation of the draft's Messages work. Its held name labels the composer, as the conversation page
  // does; a direct send names its exact address instead. Send state shows under the sent message in the conversation.
  const imessageRef =
    draft?.source === 'imessage' && draft.nativeConversationId
      ? { accountId: draft.accountId, nativeConversationId: draft.nativeConversationId }
      : null;
  useEffect(() => {
    if (!imessageRef) {
      setImessageService(null);
      setImessageConversation(null);
      return;
    }
    let current = true;
    void brief()
      .chatHistory({ conversation: { source: 'imessage', ...imessageRef }, limit: 1 })
      .then((history) => {
        if (!current) return;
        setImessageService(history.conversation.imessageService ?? null);
        setImessageConversation(history.conversation);
      })
      .catch(() => {
        if (!current) return;
        setImessageService(null);
        setImessageConversation(null);
      });
    return () => {
      current = false;
    };
    // The reference is rebuilt each render; its two fields are the identity.
  }, [imessageRef?.accountId, imessageRef?.nativeConversationId]);
  // A conversation the reader returns without a name (only its service) labels nothing.
  const heldName = typeof imessageConversation?.label === 'string' ? imessageConversation.label.trim() : '';
  const imessageLabel =
    imessageConversation && heldName ? { conversation: imessageConversation, label: heldName } : null;
  useEffect(() => {
    // A discarded draft is gone: nothing to read again.
    if (discarded || restoredAttempt) return;
    let current = true;
    void brief()
      .chatDraft(currentDraftId)
      .then(async (next) => {
        if (!current) return;
        if (next) {
          setDraft(next);
          draftLoaded.current?.(next);
          if (next.source === 'whatsapp') setRetainedWhatsappAccountId(next.accountId);
          if (next.source === 'imessage') setRetainedImessageAccountId(next.accountId);
          setError('');
          return;
        }
        const held = draftRef.current;
        if (held?.source === 'imessage' && held.id === currentDraftId) {
          const batches = await brief()
            .imessageBatches({ accountId: held.accountId, draftId: currentDraftId, limit: 50 })
            .catch(() => null);
          if (!current) return;
          if (
            batches?.items.some(
              (batch) =>
                batch.draftId === held.id &&
                batch.revision === held.revision &&
                batch.parts.length > 0 &&
                batch.parts.every(
                  (part) =>
                    batch.parts.some((later) => later.predecessorId === part.id) ||
                    part.state === 'accepted' ||
                    part.state === 'observed',
                ),
            )
          ) {
            setCompletedImessageOrigin(true);
            setError('');
            return;
          }
        }
        const attempt = await brief()
          .slackSendDraftAttempt(currentDraftId)
          .catch(() => null);
        if (!current) return;
        setDraft(null);
        setHeldAttempt(attempt);
        setRetainedAccountId(attempt?.accountId ?? null);
        setError(attempt ? '' : 'This local draft was removed.');
      })
      .catch((failure: unknown) => {
        if (current) {
          const code = failure instanceof Error ? failure.message : '';
          if (['chat-account-removing', 'unknown-account'].some((c) => code.includes(c))) setDraft(null);
          setError('This draft is unavailable. Review the source in Settings.');
        }
      });
    return () => {
      current = false;
    };
  }, [currentDraftId, revision, discarded, restoredAttempt]);
  // Explicit Discard (chat-local-drafts): the draft and its private attachment copies go, after a confirmation.
  const discard = async (target: ChatDraft): Promise<void> => {
    try {
      await brief().discardChatDraft(target.id, target.revision);
      if (target.source === 'slack') setRetainedAccountId(target.accountId);
      if (target.source === 'whatsapp') setRetainedWhatsappAccountId(target.accountId);
      if (target.source === 'imessage') setRetainedImessageAccountId(target.accountId);
      setRestoredAttempt(null);
      discardedRef.current = true;
      setDiscarded(true);
      setDraft(null);
      setError('');
    } catch {
      setError('The draft changed or is unavailable. Refresh before discarding.');
    } finally {
      setConfirming(false);
    }
  };
  const retainedAttempts = retainedDelivery.attempts.filter((item) => item.draftId === id);
  const visibleAttempts =
    heldAttempt && !retainedAttempts.some((item) => item.id === heldAttempt.id)
      ? [...retainedAttempts, heldAttempt]
      : retainedAttempts;
  const attempt = visibleAttempts.find((item) => item.state === 'uncertain') ?? visibleAttempts[0];
  const restore = async (): Promise<void> => {
    if (!attempt || attempt.state !== 'uncertain') return;
    try {
      const next = await brief().saveChatDraft({
        revision: 0,
        target: {
          source: 'slack',
          accountId: attempt.accountId,
          nativeConversationId: attempt.nativeConversationId,
          parentId: attempt.parentId,
          recipients: [],
        },
        body: attempt.body,
        slackComposition: attempt.composition,
      });
      setRestoredAttempt(attempt);
      setDraft(next);
      setDiscarded(false);
      setError('');
    } catch {
      setError('Could not restore this local draft. Check the Slack account and retry.');
    }
  };
  const Frame = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  // New message is one clean card (composer-controls, D8): Send via, To, the message, attachment chips and the footer
  // with Discard and Send. The Drafts header, the source line and the conversation link stay in Inbox Drafts and on
  // the standalone page. After Send, the card says Sending until Brief knows the conversation and opens it.
  const sentHere = newMessage && !!sendStarted && !discarded;
  // The sent draft completed and is gone: Sending while Brief waits for the conversation, Sent once it stops waiting.
  const sentDraftGone = sentHere && !draft;
  const waitingForConversation = sentDraftGone && !destinationStopped;
  // A reopened draft (after a relaunch, or from Drafts) whose sends have no known conversation keeps their state here,
  // so a part that needs Check, Send again or Send remaining stays in reach (chat-navigation).
  const heldSends: ChatSendStarted | null =
    !sentHere &&
    draft &&
    !draft.nativeConversationId &&
    (draft.source === 'slack' || draft.source === 'whatsapp' || draft.source === 'imessage')
      ? { source: draft.source, accountId: draft.accountId, draftId: draft.id, attemptId: '' }
      : null;
  const shownSends = (sentHere ? sendStarted : null) ?? heldSends;
  const discardable = !completedImessageOrigin || currentDraftId !== id;
  const discardControl = (
    <Button ref={discardButton} variant="secondary" size="compact" onClick={() => setConfirming(true)}>
      Discard
    </Button>
  );
  return (
    <Frame
      className={embedded ? 'chat-draft-embedded' : 'chat-page'}
      {...(embedded ? { 'aria-label': 'Local draft', 'data-testid': 'inbox-local-draft' } : {})}
    >
      {!newMessage && (
        <header className="chat-page-header">
          <Heading>Local draft</Heading>
          <Link to="/inbox/drafts">Drafts & Sent</Link>
        </header>
      )}
      <div className="chat-page-content">
        {error && !sentDraftGone && <p role="alert">{error}</p>}
        {completedImessageOrigin && !sentHere && (
          <p role="status">
            Messages accepted the parts. The completed draft was removed. Check Messages for delivery status.{' '}
            {!draft?.nativeConversationId && <Link to="/chat/new?compose=message">New Messages message</Link>}
          </p>
        )}
        {shownSends && (
          <NewMessageSendState
            send={shownSends}
            progress={sentDraftGone ? (waitingForConversation ? 'sending' : 'sent') : null}
            slackDraft={draft?.source === 'slack' ? { id: draft.id, revision: draft.revision } : null}
          />
        )}
        {discarded && (
          <p role="status" ref={statusRef} tabIndex={-1}>
            This local draft was discarded.
          </p>
        )}
        {!draft && retainedWhatsapp.error && <p role="alert">{retainedWhatsapp.error}</p>}
        {!draft && retainedImessage.error && <p role="alert">{retainedImessage.error}</p>}
        {!draft && attempt?.state === 'uncertain' && (
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              void restore();
            }}
          >
            Restore local draft
          </Button>
        )}
        {!draft && !error && !discarded && !sentDraftGone && <p role="status">Opening draft…</p>}
        {draft && (
          <>
            {!newMessage && (
              <p>
                {CHAT_SOURCE_LABELS[draft.source]}
                {draft.parentId ? ' · Thread reply' : ''} ·{' '}
                {draft.recipients.map((r) => r.label).join(', ') ||
                  draft.nativeConversationId ||
                  'Pending conversation'}
              </p>
            )}
            {!newMessage && draft.nativeConversationId && (
              <Link
                to={conversationHref(
                  { ...draft, nativeConversationId: draft.nativeConversationId },
                  undefined,
                  draft.parentId ?? undefined,
                )}
              >
                Open conversation
              </Link>
            )}
            {draft.source === 'teams' && !draft.nativeConversationId ? (
              // A new Teams chat's draft opens in the new-chat composer of its account (5.11).
              <NewTeamsChatDraft draftId={draft.id} />
            ) : draft.source === 'teams' && draft.nativeConversationId ? (
              // A Teams draft sends only through the Teams action owner: its destination's composer, with the Teams
              // facts of its conversation (unify-teams-shared-surfaces 5.6).
              <TeamsConversationScope
                conversation={{
                  source: 'teams',
                  accountId: draft.accountId,
                  nativeConversationId: draft.nativeConversationId,
                }}
                revision={revision}
              >
                <ConversationComposer
                  conversation={{
                    source: 'teams',
                    accountId: draft.accountId,
                    nativeConversationId: draft.nativeConversationId,
                  }}
                  parent={draft.parentId ?? null}
                  replyQuote={null}
                  imessageService={null}
                />
              </TeamsConversationScope>
            ) : (
              <ChatComposer
                flushRef={flushRef}
                attachOnOpen={attachOnOpen}
                newMessage={newMessage}
                requestSendRef={requestSend}
                {...(onSendStarted || newMessage
                  ? {
                      onSendStarted: (send: ChatSendStarted) => {
                        if (newMessage) setSendStarted(send);
                        onSendStarted?.(send);
                      },
                    }
                  : {})}
                {...(newMessage ? { destinationStopped } : {})}
                {...(newMessage && discardable ? { trailing: discardControl } : {})}
                initial={draft}
                target={draft}
                imessageService={imessageService}
                conversationLabel={imessageLabel}
                onDraftReplaced={(next) => {
                  if (next.source !== 'imessage') return;
                  setCurrentDraftId(next.id);
                  setDraft(next);
                }}
                reply={!!draft.parentId}
                {...(embedded
                  ? {
                      offerSend:
                        (draft.source === 'slack' && !!draft.nativeConversationId) ||
                        draft.source === 'whatsapp' ||
                        draft.source === 'imessage',
                    }
                  : {})}
                {...(restoredAttempt ? { recoveredAttempt: restoredAttempt } : {})}
              />
            )}
            {discardable && (!newMessage || draft.source === 'teams') && (
              <div className="chat-draft-actions">{discardControl}</div>
            )}
          </>
        )}
        {/* Outside the draft block: a discard closes the dialog before the draft goes, so focus is placed, not lost. */}
        <Dialog open={confirming && !!draft} onOpenChange={setConfirming}>
          <DialogContent
            role="alertdialog"
            className="chat-discard-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (discardedRef.current ? statusRef.current : discardButton.current)?.focus();
            }}
          >
            <DialogTitle className="chat-discard-dialog__title">Discard local draft?</DialogTitle>
            <DialogDescription className="chat-discard-dialog__lede">
              Discard this draft and its private attachment copies? Nothing is sent or changed in the source.
            </DialogDescription>
            <div className="chat-discard-dialog__footer">
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Keep draft
              </Button>
              {draft && <Button onClick={() => void discard(draft)}>Discard draft</Button>}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </Frame>
  );
}
/**
 * The state of each part of the send started in New message, with Check, Retry, Send again and Send remaining. It shows
 * while New message waits for the conversation identity, so a part that needs attention is never out of reach
 * (chat-navigation "New destination with an unknown conversation identity").
 */
function NewMessageSendState({
  send,
  progress,
  slackDraft,
}: {
  send: ChatSendStarted;
  /**
   * The sent draft is gone: Sending while Brief waits for the conversation, Sent once it stops waiting. Neither shows
   * while a part is not confirmed or not sent.
   */
  progress: 'sending' | 'sent' | null;
  slackDraft: { id: string; revision: number } | null;
}): JSX.Element | null {
  const sends = useDraftSends({ source: send.source, accountId: send.accountId, draftId: send.draftId });
  // A part that is not confirmed or not sent says so in its own state line. The page then adds no progress line: it
  // never claims Sending or Sent beside that state, also while Brief still waits for a new conversation.
  const attention = sends.some((part) => part.state === 'uncertain' || part.state === 'not-sent');
  return (
    <>
      {progress && !attention && <p role="status">{progress === 'sending' ? 'Sending…' : 'Sent'}</p>}
      <SentMessageStateList sends={sends} source={send.source} accountId={send.accountId} slackDraft={slackDraft} />
    </>
  );
}
const MAIL_SOURCES = { gmail: 'Gmail', 'apple-mail': 'Apple Mail', 'outlook-mail': 'Outlook' };

/**
 * The last Drafts list that a read returned. Each draft switch mounts a new New message frame: the frame starts from
 * this list, so the panel and its count never flash empty while the next read runs.
 */
let lastLocalDrafts: InboxOutboxRow[] | null = null;

/** Every local chat draft, as Inbox › Drafts & Sent lists it (messaging-polish D7). */
async function readLocalDrafts(): Promise<InboxOutboxRow[]> {
  const rows: InboxOutboxRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await brief().inboxDrafts({
      choice: { kind: 'group', group: 'messaging' },
      limit: 50,
      ...(cursor ? { cursor } : {}),
    });
    rows.push(...result.rows.filter((row) => row.kind === 'local-draft' && row.draftId));
    cursor = result.next;
    if (!cursor) break;
  }
  return rows;
}

/**
 * A reply draft belongs to an existing conversation: it was started there (it names no recipients of its own) or it
 * quotes a message. It opens in that conversation's composer, so its target and quote stay exact (messaging-polish D7).
 */
function replyDraftHref(draft: ChatDraft): string | null {
  const quote = draft.whatsappPreparation?.quote ?? null;
  const nativeConversationId = draft.nativeConversationId ?? quote?.chatJid ?? null;
  if (!nativeConversationId || (!quote && draft.recipients.length > 0)) return null;
  return conversationHref(
    { source: draft.source, accountId: draft.accountId, nativeConversationId },
    undefined,
    draft.parentId ?? undefined,
  );
}

function MessageComposer({ routeDraftId }: { routeDraftId?: string | undefined } = {}): JSX.Element {
  const { summaries, revision } = useChatState();
  const history = useOptionalNavigationHistory();
  const navigate = useNavigationNavigate('root');
  const location = useLocation();
  // A draft chosen in the panel opens with the panel still open.
  const [draftsOpen, setDraftsOpen] = useState(() => (location.state as { drafts?: unknown } | null)?.drafts === true);
  // Null until a read answers: only a successful empty read shows "No drafts".
  const [localDrafts, setLocalDrafts] = useState<InboxOutboxRow[] | null>(() => lastLocalDrafts);
  const routeOpen = !!routeDraftId;
  useEffect(() => {
    let current = true;
    // A failed read keeps the last list: it never claims that there are no drafts.
    void readLocalDrafts().then(
      (rows) => {
        lastLocalDrafts = rows;
        if (current) setLocalDrafts(rows);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [revision]);
  const [mail, setMail] = useState<ComposeAccount[] | null>(null);
  const [mailUnavailable, setMailUnavailable] = useState(false);
  const [teamsAccounts, setTeamsAccounts] = useState<{ key: string; address: string }[]>([]);
  // The account chosen on a draft's address carries into the New message that replaces it.
  const [choosing, setChoosing] = useState(() => {
    const account = (location.state as { account?: unknown } | null)?.account;
    return typeof account === 'string' ? account : '';
  });
  const [draft, setDraft] = useState<ChatDraft | null>(null);
  const [attachOnOpen, setAttachOnOpen] = useState(false);
  const [sendOnOpen, setSendOnOpen] = useState(false);
  const [sentAttempt, setSentAttempt] = useState<NewMessageSend | null>(null);
  /** Counts the new messages started on this page after a send: the mail composer mounts again for each one. */
  const [fresh, setFresh] = useState(0);
  useEffect(
    () =>
      onFreshNewMessage(() => {
        setSentAttempt(null);
        setFresh((count) => count + 1);
      }),
    [],
  );
  const flushPrepared = useRef<(() => Promise<boolean>) | null>(null);
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  // What runs when the user leaves unsaved New message text: another account or another draft.
  const [pending, setPending] = useState<{ leave: () => void } | null>(null);
  // Leave anyway here abandons the staged New message, the way the navigation guard's Leave anyway does. Its route
  // change then passes the guard without a second question.
  const abandonStaged = useRef<(() => void) | null>(null);
  const accounts = summaries.filter(
    (source) =>
      source.accountId &&
      isChatSource(source.source) &&
      // A new Teams chat starts in NewTeamsComposer, listed from the Teams accounts below, until the shared new-chat
      // composer takes Teams destinations.
      source.source !== 'teams' &&
      source.enabled &&
      source.phase !== 'cleanup-pending' &&
      (source.source !== 'imessage' || rendererPlatform() === 'darwin'),
  );
  useEffect(() => {
    let active = true;
    void brief()
      .composeAccounts()
      .then(
        (rows) => {
          if (active) {
            setMail(rows);
            setMailUnavailable(false);
          }
        },
        () => {
          if (active) {
            setMail([]);
            setMailUnavailable(true);
          }
        },
      );
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    let current = true;
    void brief()
      .readTeamsView({})
      .then(
        (view) => {
          if (current) setTeamsAccounts(view.accounts);
        },
        () => {
          if (current) setTeamsAccounts([]);
        },
      );
    return () => {
      current = false;
    };
  }, [revision]);
  // New message prefers the mail account selected in Inbox, else the first eligible account (email-compose). The
  // composer opens only when that choice is known, so it never prepares a draft on another account first.
  const inbox = useOptionalInboxChoice(),
    choiceKnown = !inbox || inbox.loaded;
  const preferred = mail && inbox && choiceKnown ? newMessageAccount(inbox.choice, mail, []) : mail?.[0];
  // A draft of the route shows its own account once read; until then no account is chosen, so no composer prepares
  // a draft on another account.
  const selected =
    choosing || (routeOpen ? '' : choiceKnown ? preferred?.accountId || accounts[0]?.accountId || '' : '');
  const email = routeOpen ? undefined : mail?.find((item) => item.accountId === selected);
  const chat = accounts.find((item) => item.accountId === selected);
  const teams = routeOpen ? undefined : teamsAccounts.find((item) => item.key === selected);
  // The account of a route draft that New message does not offer (a Teams draft), named rather than "unavailable".
  const routeAccount = routeOpen ? summaries.find((item) => item.accountId === selected) : undefined;
  const destinationStopped = useNewMessageDestination(sentAttempt, selected);
  const close = (): void => {
    if (history?.back) history.go(-1);
    else navigate('/inbox');
  };
  const activate = (accountId: string): void => {
    if (routeOpen) {
      // Another account leaves the draft: its address gives way to a New message on that account, so the URL matches
      // the composer and the draft's row opens it again.
      navigate('/chat/new?compose=message', { replace: true, state: { account: accountId, drafts: draftsOpen } });
      return;
    }
    setChoosing(accountId);
    setDraft(null);
    setAttachOnOpen(false);
    setSendOnOpen(false);
    setSentAttempt(null);
    setEditing(false);
  };
  /**
   * Saves the open draft's pending text, then runs `leave`. Unsaved text that is not a draft yet asks first. When the
   * open draft cannot save, `stay` keeps the user in the editor with its save error and offers no Leave anyway
   * (chat-local-drafts "A chat save fails"); `ask` keeps the leave question, as Send via does on main.
   */
  const leaveComposer = async (leave: () => void, onSaveFailure: 'ask' | 'stay' = 'ask'): Promise<void> => {
    if (editing) {
      setPending({ leave });
      return;
    }
    if (flushPrepared.current) {
      setPreparing(true);
      const saved = await flushPrepared.current().catch(() => false);
      setPreparing(false);
      if (!saved) {
        if (onSaveFailure === 'ask') setPending({ leave });
        return;
      }
    }
    leave();
  };
  const changeSender = (accountId: string): Promise<void> => leaveComposer(() => activate(accountId));
  const openDraftId = routeOpen ? routeDraftId : (draft?.id ?? null);
  const openDraft = async (draftId: string): Promise<void> => {
    const chosen = await brief()
      .chatDraft(draftId)
      .catch(() => null);
    const reply = chosen ? replyDraftHref(chosen) : null;
    if (reply) navigate(reply);
    else navigate(`/chat/draft/${encodeURIComponent(draftId)}`, { replace: true, state: { drafts: true } });
  };
  // The mail composer's own close, which saves or asks about its draft before it runs what follows.
  const closeMailRef = useRef<((after?: () => void) => void) | null>(null);
  const chooseDraft = (row: InboxOutboxRow): void => {
    const draftId = row.draftId;
    if (!draftId || draftId === openDraftId) return;
    const leave = (): void => void openDraft(draftId);
    if (email && closeMailRef.current) closeMailRef.current(leave);
    else void leaveComposer(leave, 'stay');
  };
  const senderRow = (closeMail?: (after?: () => void) => void, busy = false): JSX.Element => {
    closeMailRef.current = closeMail ?? null;
    return (
      <div className="message-compose__sender">
        <label htmlFor="message-compose-account">Send via</label>
        <div className="message-compose__select">
          <select
            id="message-compose-account"
            aria-label="Send via"
            value={selected}
            disabled={
              busy ||
              preparing ||
              mail === null ||
              !choiceKnown ||
              (!mail.length && !accounts.length && !teamsAccounts.length)
            }
            onChange={(event) => {
              const accountId = event.target.value;
              if (closeMail) closeMail(() => activate(accountId));
              else void changeSender(accountId);
            }}
          >
            {!!selected && !email && !chat && !teams && (
              <option value={selected}>
                {routeAccount
                  ? `${CHAT_SOURCE_LABELS[routeAccount.source as keyof typeof CHAT_SOURCE_LABELS] ?? routeAccount.source} · ${routeAccount.label}`
                  : 'Account unavailable'}
              </option>
            )}
            {!selected && (
              <option value="">{mail === null || !choiceKnown ? 'Loading accounts…' : 'Choose an account'}</option>
            )}
            {mail?.map((item) => (
              <option key={item.accountId} value={item.accountId}>
                {MAIL_SOURCES[item.provider]} · {item.address}
              </option>
            ))}
            {accounts.map((item) => (
              <option key={item.accountId!} value={item.accountId!}>
                {CHAT_SOURCE_LABELS[item.source as keyof typeof CHAT_SOURCE_LABELS]} · {item.label}
              </option>
            ))}
            {teamsAccounts.map((item) => (
              <option key={item.key} value={item.key}>
                Microsoft Teams · {item.address}
              </option>
            ))}
          </select>
          <Icon name="arrow_drop_down" size={16} />
        </div>
        <IconButton
          type="button"
          size="compact"
          variant="ghost"
          label="Close"
          disabled={busy || preparing}
          onClick={() => (closeMail ? closeMail() : close())}
        >
          <Icon name="close" size={18} />
        </IconButton>
      </div>
    );
  };
  const draftCount = localDrafts?.length ?? 0;
  return (
    <main className="message-compose" data-testid="message-compose">
      <div className={`message-compose__column${draftsOpen ? ' message-compose__column--drafts' : ''}`}>
        <div className="message-compose__title">
          <h1>New message</h1>
          <Button
            type="button"
            variant="ghost"
            size="compact"
            className="message-compose__drafts"
            aria-expanded={draftsOpen}
            aria-controls={DRAFTS_PANEL_ID}
            onClick={() => setDraftsOpen((open) => !open)}
          >
            <Icon name="draft" size={18} />
            <span className="message-compose__drafts-label">{draftCount ? `Drafts · ${draftCount}` : 'Drafts'}</span>
          </Button>
        </div>
        <div className="message-compose__layout">
          <div className="message-compose__panel">
            {email ? (
              <MailComposer
                key={`${email.accountId}:${fresh}`}
                placement="pane"
                target={{ kind: 'new', accountId: email.accountId }}
                account={email}
                onClosed={close}
                onSendStarted={(attemptId, draftId) =>
                  setSentAttempt({ source: email.provider, accountId: email.accountId, draftId, attemptId })
                }
                renderSender={senderRow}
              />
            ) : (
              <>
                {senderRow()}
                {routeOpen && (
                  <LocalDraftEditor
                    key={routeDraftId}
                    id={routeDraftId}
                    embedded
                    newMessage
                    flushRef={flushPrepared}
                    onSendStarted={setSentAttempt}
                    destinationStopped={destinationStopped}
                    onDraftLoaded={(loaded) => setChoosing(loaded.accountId)}
                  />
                )}
                {mail !== null && teams && (
                  <NewTeamsComposer
                    key={teams.key}
                    account={teams.key}
                    onEditing={setEditing}
                    onPreparing={setPreparing}
                    onConversationReady={({ accountId, nativeConversationId, messageId }) =>
                      navigate(conversationHref({ source: 'teams', accountId, nativeConversationId }, messageId), {
                        replace: true,
                      })
                    }
                  />
                )}
                {mail !== null &&
                  chat &&
                  !routeOpen &&
                  (draft ? (
                    <LocalDraftEditor
                      key={draft.id}
                      id={draft.id}
                      embedded
                      newMessage
                      sendOnOpen={sendOnOpen}
                      flushRef={flushPrepared}
                      attachOnOpen={attachOnOpen}
                      onSendStarted={setSentAttempt}
                      destinationStopped={destinationStopped}
                    />
                  ) : (
                    <NewChat
                      key={selected}
                      message={{
                        account: chat,
                        onPrepared: (next, attach, send) => {
                          setAttachOnOpen(attach);
                          setSendOnOpen(send);
                          setEditing(false);
                          setPreparing(false);
                          setDraft(next);
                        },
                        onEditing: setEditing,
                        onPreparing: setPreparing,
                        abandonRef: abandonStaged,
                      }}
                    />
                  ))}
                {mailUnavailable && <p role="status">Email accounts are unavailable.</p>}
                {mail !== null && !chat && !teams && !routeOpen && (
                  <p role="status">
                    {selected
                      ? 'This account is unavailable. Choose another account.'
                      : 'No sending accounts available.'}{' '}
                    <Link to="/settings">Settings</Link>
                  </p>
                )}
              </>
            )}
          </div>
          {draftsOpen && (
            <DraftsPanel
              drafts={localDrafts}
              openDraftId={openDraftId ?? null}
              onChoose={chooseDraft}
              onClose={() => setDraftsOpen(false)}
            />
          )}
        </div>
      </div>
      <ComposeLeavePrompt
        open={pending !== null}
        onKeepEditing={() => setPending(null)}
        onLeave={() => {
          abandonStaged.current?.();
          pending?.leave();
          setPending(null);
        }}
      />
    </main>
  );
}

interface MessagePreparation {
  account: InspectionSummary;
  onPrepared: (draft: ChatDraft, attach: boolean, send: boolean) => void;
  onEditing: (editing: boolean) => void;
  onPreparing: (preparing: boolean) => void;
  /** Receives the staged composer's Leave anyway (its registered `abandon`), for the page's own leave question. */
  abandonRef?: { current: (() => void) | null };
}

function NewChat({ message }: { message?: MessagePreparation } = {}): JSX.Element {
  const { summaries } = useChatState(),
    navigate = useNavigationNavigate('root'),
    // A new Teams chat starts in NewTeamsComposer, listed from the Teams accounts below.
    accounts = summaries.filter(
      (s) => s.accountId && isChatSource(s.source) && s.source !== 'teams' && s.phase !== 'cleanup-pending',
    ),
    [account, setAccount] = useState(message?.account.accountId ?? ''),
    [recipients, setRecipients] = useState<ChatRecipient[]>([]),
    [whatsappPhone, setWhatsappPhone] = useState(''),
    [imessageAddress, setImessageAddress] = useState(''),
    [imessageService, setImessageService] = useState<'' | 'imessage' | 'sms'>(''),
    [replacement, setReplacement] = useState<string | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [body, setBody] = useState('');
  const [teamsAccounts, setTeamsAccounts] = useState<{ key: string; address: string }[]>([]);
  const stagedInput = useRef<HTMLTextAreaElement>(null);
  const dirty = Boolean(body || recipients.length || whatsappPhone || imessageAddress);
  const live = useRef(true);
  const staged = useRef({ dirty, busy, token: '' });
  staged.current = {
    dirty,
    busy,
    token: JSON.stringify([account, body, recipients, whatsappPhone, imessageAddress, imessageService]),
  };
  useEffect(() => {
    message?.onEditing(dirty);
    message?.onPreparing(busy);
  }, [dirty, busy, message?.onEditing, message?.onPreparing]);
  const inMessage = message !== undefined;
  const abandonRef = message?.abandonRef;
  useEffect(() => {
    live.current = true;
    const key = newComposerKey();
    // Abandoned staged work holds nothing more: a later leave check neither waits for it nor asks about it again.
    const holds = (): boolean => live.current && (staged.current.dirty || staged.current.busy);
    const abandon = (): void => {
      live.current = false;
    };
    const release = claimComposer(key, {
      focus: () => stagedInput.current?.focus(),
      editToken: () => staged.current.token,
      composeId: () => (holds() ? key : null),
      close: async () => (holds() ? 'unsaved' : 'closed'),
      abandon,
    });
    if (abandonRef) abandonRef.current = abandon;
    return () => {
      live.current = false;
      if (abandonRef?.current === abandon) abandonRef.current = null;
      if (release) release();
    };
  }, [inMessage, abandonRef]);
  const selected = accounts.find((s) => s.accountId === account),
    source = selected?.source;
  const selectedTeams = teamsAccounts.find((item) => item.key === account);
  useEffect(() => {
    if (message) return;
    let current = true;
    void brief()
      .readTeamsView({})
      .then(
        (view) => {
          if (current) setTeamsAccounts(view.accounts);
        },
        () => {
          if (current) setTeamsAccounts([]);
        },
      );
    return () => {
      current = false;
    };
  }, [message]);
  useEffect(() => {
    if (!account && accounts[0]?.accountId) setAccount(accounts[0].accountId);
  }, [accounts.map((a) => a.accountId).join(',')]);
  const openPrepared = async (draft: ChatDraft, href: string, attach: boolean): Promise<void> => {
    if (!live.current) return;
    if (!message) {
      // This explicit preparation has already persisted its selected recipients.
      staged.current.dirty = false;
      staged.current.busy = false;
      navigate(href);
      return;
    }
    if (body.trim() && draft.body.trim()) {
      setError(
        'A draft already exists for this conversation. Clear this message or open the existing draft from Inbox.',
      );
      return;
    }
    const updated = !body.trim()
      ? draft
      : draft.source === 'whatsapp' && !draft.nativeConversationId
        ? await brief().whatsappSavePendingDraft({ draftId: draft.id, revision: draft.revision, body })
        : await brief().saveChatDraft({
            id: draft.id,
            revision: draft.revision,
            target: {
              source: draft.source,
              accountId: draft.accountId,
              nativeConversationId: draft.nativeConversationId,
              parentId: draft.parentId,
              recipients: draft.recipients,
            },
            body,
            ...(draft.imessagePreparation
              ? {
                  imessagePreparation: { ...draft.imessagePreparation, draftRevision: draft.revision + 1 },
                }
              : {}),
          });
    const verified = updated.source !== 'whatsapp' || !whatsappPhone.trim();
    const send =
      !attach && verified && !!updated.body.trim() && (updated.source !== 'slack' || !!updated.nativeConversationId);
    if (live.current) message.onPrepared(updated, attach, send);
  };
  const start = async (attach = false): Promise<void> => {
    if (!selected?.accountId || !isChatSource(source)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (source === 'imessage') {
        if (recipients.length > 1) {
          const draft = await brief().saveChatDraft({
            revision: 0,
            target: { source, accountId: selected.accountId, nativeConversationId: null, parentId: null, recipients },
            body: message ? body : '',
          });
          const result = await brief().openImessageInMessages({
            kind: 'new-group',
            draftId: draft.id,
            revision: draft.revision,
          });
          setNotice(result.instruction);
          return;
        }
        const address = imessageAddress.trim() || recipients[0]?.nativeId;
        if (!address || !imessageService) return;
        const draft = await brief().imessageStartDraft({
          accountId: selected.accountId,
          address,
          service: imessageService,
        });
        await openPrepared(draft, `/chat/draft/${draft.id}`, attach);
        return;
      }
      if (source === 'whatsapp') {
        const draft = whatsappPhone.trim()
          ? await brief().whatsappStartDraft({
              mode: 'phone',
              accountId: selected.accountId,
              phone: whatsappPhone.trim(),
              selectedIdentity: whatsappPhone.trim(),
            })
          : await brief().whatsappStartDraft({ mode: 'selected', accountId: selected.accountId, recipients });
        await openPrepared(
          draft,
          draft.nativeConversationId
            ? conversationHref({ ...draft, nativeConversationId: draft.nativeConversationId })
            : `/chat/draft/${draft.id}`,
          attach,
        );
        return;
      }
      if (!recipients.length) return;
      const match = await brief().matchChatRecipients(source, selected.accountId, recipients),
        existing = match ? await brief().chatDraftForConversation(match, null) : null;
      const draft =
        existing ??
        (await brief().saveChatDraft({
          revision: 0,
          target: {
            source,
            accountId: selected.accountId,
            nativeConversationId: match?.nativeConversationId ?? null,
            parentId: null,
            recipients,
          },
          body: '',
        }));
      await openPrepared(draft, match ? conversationHref(match) : `/chat/draft/${draft.id}`, attach);
    } catch {
      setError('Could not prepare this local draft. Recipients or account may have changed.');
    } finally {
      setBusy(false);
    }
  };
  const canPrepare =
    source === 'whatsapp'
      ? Boolean(whatsappPhone.trim()) || recipients.length === 1
      : source === 'imessage'
        ? recipients.length > 1 ||
          ((Boolean(imessageAddress.trim()) || recipients.length === 1) &&
            Boolean(imessageService) &&
            !(imessageService === 'sms' && (imessageAddress || recipients[0]?.nativeId)?.includes('@')))
        : recipients.length > 0;
  // New message: one line beside Send says why Send is blocked, and the chosen Messages service shows beside Send.
  const imessageDestination = imessageAddress.trim() || recipients[0]?.nativeId || '';
  const blockedReason =
    message && source === 'imessage' && imessageService === 'sms' && imessageDestination.includes('@')
      ? 'Email works with iMessage only.'
      : null;
  const fields = (
    <div className={message ? 'message-compose__chat' : 'chat-page-content chat-new-page'}>
      {accounts.length || teamsAccounts.length ? (
        <>
          {!message && (
            <label className="chat-account-select">
              Source account
              <select
                value={account}
                disabled={busy}
                onChange={(event) => {
                  const next = event.target.value;
                  if (recipients.length) setReplacement(next);
                  else {
                    setAccount(next);
                    setError('');
                    setNotice('');
                  }
                }}
              >
                {accounts.map((s) => (
                  <option key={s.accountId!} value={s.accountId!}>
                    {CHAT_SOURCE_LABELS[s.source as keyof typeof CHAT_SOURCE_LABELS]} · {s.label}
                  </option>
                ))}
                {teamsAccounts.map((item) => (
                  <option key={item.key} value={item.key}>
                    Microsoft Teams · {item.address}
                  </option>
                ))}
              </select>
            </label>
          )}
          {replacement !== null && (
            <div role="alert">
              <p>Changing accounts replaces these recipients. They cannot carry across accounts.</p>
              <Button
                variant="secondary"
                size="compact"
                onClick={() => {
                  setRecipients([]);
                  setWhatsappPhone('');
                  setImessageAddress('');
                  setImessageService('');
                  setAccount(replacement);
                  setReplacement(null);
                }}
              >
                Replace recipients
              </Button>
              <Button variant="secondary" size="compact" onClick={() => setReplacement(null)}>
                Keep current account
              </Button>
            </div>
          )}
          {selected && isChatSource(source) && (
            <>
              <div className={message ? 'message-compose__to' : undefined}>
                {message && <span>To</span>}
                <RecipientInput
                  source={source}
                  placeholder={message ? 'Add a recipient...' : undefined}
                  accountId={account}
                  recipients={recipients}
                  onChange={setRecipients}
                  disabled={busy || (source === 'imessage' && !!imessageAddress)}
                />
              </div>
              {source === 'imessage' && (
                <>
                  <label className="chat-account-select">
                    New Messages address
                    <input
                      type="text"
                      aria-label="New Messages address"
                      autoComplete="off"
                      value={imessageAddress}
                      disabled={busy || recipients.length > 0}
                      placeholder="Phone number or email"
                      onChange={(event) => setImessageAddress(event.target.value)}
                    />
                  </label>
                  {recipients.length <= 1 && (
                    <label className="chat-account-select">
                      Service
                      <select
                        aria-label="Messages service"
                        value={imessageService}
                        disabled={busy}
                        onChange={(event) => setImessageService(event.target.value as '' | 'imessage' | 'sms')}
                      >
                        <option value="">Choose service</option>
                        <option value="imessage">iMessage</option>
                        <option
                          value="sms"
                          disabled={Boolean((imessageAddress || recipients[0]?.nativeId)?.includes('@'))}
                        >
                          SMS/MMS
                        </option>
                      </select>
                    </label>
                  )}
                  {recipients.length > 1 && (
                    <p>New group chats are created in Messages. Brief will open Messages for you.</p>
                  )}
                </>
              )}
              {message && (
                <textarea
                  ref={stagedInput}
                  className="message-compose__body"
                  aria-label="Message"
                  placeholder="Write your message..."
                  value={body}
                  disabled={busy}
                  onChange={(event) => setBody(event.target.value)}
                />
              )}
              <div className={message ? 'message-compose__actions' : undefined}>
                {message && (source === 'whatsapp' || source === 'imessage') && (
                  <IconButton
                    size="compact"
                    variant="ghost"
                    label="Attach files"
                    title={canPrepare ? 'Attach files' : 'Choose a recipient before attaching files'}
                    disabled={busy || !canPrepare || (source === 'imessage' && recipients.length > 1)}
                    onClick={() => void start(true)}
                  >
                    <Icon name="attach_file" size={18} />
                  </IconButton>
                )}
                {source === 'whatsapp' && (
                  <WhatsappOptions compact={message !== undefined}>
                    <label className="chat-account-select">
                      New WhatsApp number
                      <input
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        value={whatsappPhone}
                        disabled={busy || recipients.length > 0}
                        placeholder="+14155550101"
                        onChange={(event) => setWhatsappPhone(event.target.value)}
                      />
                    </label>
                  </WhatsappOptions>
                )}
                {blockedReason && <span className="chat-composer__blocked">{blockedReason}</span>}
                {message && source === 'imessage' && imessageService && recipients.length <= 1 && (
                  <span className="chat-composer__service">{imessageService === 'sms' ? 'SMS' : 'iMessage'}</span>
                )}
                <Button
                  className="chat-start-draft"
                  disabled={
                    busy ||
                    replacement !== null ||
                    !canPrepare ||
                    (!!message &&
                      !body.trim() &&
                      !whatsappPhone.trim() &&
                      !(source === 'imessage' && recipients.length > 1))
                  }
                  onClick={() => void start()}
                >
                  {busy
                    ? 'Preparing…'
                    : source === 'imessage' && recipients.length > 1
                      ? 'Create group in Messages'
                      : message
                        ? source === 'whatsapp' && whatsappPhone.trim()
                          ? 'Verify number'
                          : 'Send'
                        : source === 'whatsapp' || source === 'imessage'
                          ? 'Continue'
                          : 'Start local draft'}
                </Button>
              </div>
              {!message && (
                <p className="muted">
                  {source === 'whatsapp'
                    ? `A verified number or selected local identity prepares a private draft. ${!CHAT_CAPABILITIES.whatsapp.sending ? 'WhatsApp sending is currently unavailable.' : 'Brief does not create WhatsApp groups.'}`
                    : source === 'imessage'
                      ? 'Review the normalized destination, service and separate message parts before sending. Email works with iMessage only.'
                      : 'An exact, unambiguous participant match opens imported history. Other selections stay a pending local conversation. Sending is unavailable.'}
                </p>
              )}
            </>
          )}
          {selectedTeams && <NewTeamsComposer key={selectedTeams.key} account={selectedTeams.key} />}
        </>
      ) : (
        <p>
          No Chat accounts imported. <Link to="/chat/sources">Connect a source</Link>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
  return message ? (
    fields
  ) : (
    <main className="chat-page">
      <header className="chat-page-header">
        <h1>New chat</h1>
        <p>Prepare a local message to known recipients.</p>
      </header>
      {fields}
    </main>
  );
}

function WhatsappOptions({ compact, children }: { compact: boolean; children: ReactNode }): JSX.Element {
  return compact ? (
    <details className="message-compose__options">
      <summary>WhatsApp recipient options</summary>
      {children}
    </details>
  ) : (
    <>{children}</>
  );
}

/** A new Teams chat's saved draft, opened in the new-chat composer of the Microsoft account it belongs to. */
function NewTeamsChatDraft({ draftId }: { draftId: string }): JSX.Element {
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void brief()
      .getNewTeamsChatDraft({ id: draftId })
      .then(
        (draft) => {
          if (current) setAccount(draft?.account ?? null);
        },
        () => {
          if (current) setAccount(null);
        },
      );
    return () => {
      current = false;
    };
  }, [draftId]);
  if (account === undefined) return <p role="status">Opening draft…</p>;
  if (account === null) return <p role="alert">This draft is unavailable.</p>;
  return <NewTeamsComposer key={draftId} account={account} draftId={draftId} />;
}
