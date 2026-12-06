import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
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
import { ChatComposer } from '../../components/chat/ChatComposer';
import { RecipientInput } from '../../components/chat/RecipientInput';
import { ChatSourceNotice } from '../../components/chat/ChatSourceNotice';
import { CHAT_SOURCE_LABELS } from '../../components/chat/ChatSourceSelector';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { Button, IconButton } from '../../components/ui/button';
import { Icon } from '../../components/ui/Icon';
import { MailComposer } from '../../components/compose/MailComposer';
import { newMessageAccount } from '../../components/inbox/InboxComposePane';
import { useOptionalInboxChoice } from '../../lib/inboxChoice';
import { ComposeLeavePrompt } from '../../components/compose/ComposeLeavePrompt';
import { claimComposer, newComposerKey } from '../../lib/composeRegistry';
import { rendererPlatform } from '../../lib/platform';
import type { InspectionSummary } from '../../../../shared/web/sourceInspection';
import type { ComposeAccount } from '../../../../shared/web/emailCompose';
import { useSlackSend } from '../../lib/useSlackSend';
import { useWhatsappSend } from '../../lib/useWhatsappSend';
import { useImessageDelivery } from '../../lib/useImessageDelivery';
import { ImessageSendControls } from '../../components/chat/ImessageSendControls';
import { SlackSendStatus } from '../../components/chat/SlackSendStatus';
import { WhatsappSendControls } from '../../components/chat/WhatsappSendControls';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
export function ChatComposePage({ unified = false }: { unified?: boolean }): JSX.Element {
  const { draftId } = useParams();
  const [params] = useSearchParams();
  if (draftId) return <LocalDraftEditor key={draftId} id={draftId} />;
  return unified || params.get('compose') === 'message' ? <MessageComposer /> : <NewChat />;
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
}: {
  id: string;
  embedded?: boolean | undefined;
  whatsappAccountId?: string | null;
  flushRef?: { current: (() => Promise<boolean>) | null } | undefined;
  attachOnOpen?: boolean;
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
    [recoveryImessageAccountId, setRecoveryImessageAccountId] = useState<string | null>(null),
    [recoveryWhatsappAccountId, setRecoveryWhatsappAccountId] = useState<string | null>(null),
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
  const retainedDelivery = useSlackSend(id, retainedAccountId);
  const whatsappAccounts = summaries.filter(
    (summary) => summary.source === 'whatsapp' && summary.accountId && summary.phase !== 'cleanup-pending',
  );
  const retainedWhatsapp = useWhatsappSend(
    id,
    draft?.source === 'whatsapp'
      ? draft.accountId
      : (retainedWhatsappAccountId ?? recoveryWhatsappAccountId ?? whatsappAccounts[0]?.accountId ?? null),
  );
  const imessageAccounts = summaries.filter(
    (summary) => summary.source === 'imessage' && summary.accountId && summary.phase !== 'cleanup-pending',
  );
  const retainedImessage = useImessageDelivery({
    draft: draft?.source === 'imessage' ? draft : null,
    accountId: retainedImessageAccountId ?? recoveryImessageAccountId ?? imessageAccounts[0]?.accountId ?? null,
    draftId: id,
  });
  // The held conversation this page's Messages work belongs to: the draft's, or once the draft is gone, its retained
  // batches' (one draft, one conversation). Its held name labels the composer and every later status, as the
  // conversation page does; a direct send names its exact address instead.
  const heldBatch = retainedImessage.batches.find((batch) => batch.target.kind === 'conversation');
  const imessageRef =
    draft?.source === 'imessage'
      ? draft.nativeConversationId
        ? { accountId: draft.accountId, nativeConversationId: draft.nativeConversationId }
        : null
      : !draft && heldBatch?.target.kind === 'conversation'
        ? { accountId: heldBatch.accountId, nativeConversationId: heldBatch.target.guid }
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
  return (
    <Frame
      className={embedded ? 'chat-draft-embedded' : 'chat-page'}
      {...(embedded ? { 'aria-label': 'Local draft', 'data-testid': 'inbox-local-draft' } : {})}
    >
      <header className="chat-page-header">
        <Heading>Local draft</Heading>
        <Link to="/inbox/drafts">Drafts & Sent</Link>
      </header>
      <div className="chat-page-content">
        {error && <p role="alert">{error}</p>}
        {completedImessageOrigin && (
          <p role="status">
            Messages accepted the parts. The completed draft was removed. Check Messages for delivery status.{' '}
            {!draft?.nativeConversationId && <Link to="/chat/new">New Messages message</Link>}
          </p>
        )}
        {discarded && (
          <p role="status" ref={statusRef} tabIndex={-1}>
            This local draft was discarded.
          </p>
        )}
        {(discarded || (!draft && heldAttempt)) && (
          <SlackSendStatus
            attempts={visibleAttempts}
            draftId={null}
            draftRevision={null}
            draftVersion={0}
            busy={retainedDelivery.busy}
            onRetry={(attemptId) => {
              void retainedDelivery.retry(attemptId).catch(() => {});
            }}
            onCheck={(attemptId) => {
              void retainedDelivery.check(attemptId).catch(() => {});
            }}
            onCancel={(attemptId) => {
              void retainedDelivery.cancel(attemptId).catch(() => {});
            }}
            onPrepareResend={async () => null}
            onResend={() => {}}
          />
        )}
        {!draft && CHAT_CAPABILITIES.whatsapp.sending && (
          <WhatsappSendControls
            batches={retainedWhatsapp.batches}
            busy={retainedWhatsapp.busy}
            check={(operationId) => {
              void retainedWhatsapp.check(operationId).catch(() => {});
            }}
            retry={(operationId, revision) => {
              void retainedWhatsapp.retry(operationId, revision).catch(() => {});
            }}
            sendRemaining={(batchId, revision) => {
              void retainedWhatsapp.sendRemaining(batchId, revision).catch(() => {});
            }}
            cancel={(batchId, revision) => {
              void retainedWhatsapp.cancel(batchId, revision).catch(() => {});
            }}
            repeatUncertain={(operationId, revision) => {
              void retainedWhatsapp.repeatUncertain(operationId, revision).catch(() => {});
            }}
            resolveGroup={(operationId, groupJid, revision) => {
              void retainedWhatsapp.resolveGroup(operationId, groupJid, revision).catch(() => {});
            }}
          />
        )}
        {!draft && !retainedWhatsappAccountId && whatsappAccounts.length > 1 && (
          <label className="chat-account-select">
            WhatsApp account for saved send status
            <select
              value={recoveryWhatsappAccountId ?? whatsappAccounts[0]!.accountId!}
              onChange={(event) => setRecoveryWhatsappAccountId(event.target.value)}
            >
              {whatsappAccounts.map((summary) => (
                <option key={summary.accountId!} value={summary.accountId!}>
                  {summary.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {!draft && retainedWhatsapp.error && <p role="alert">{retainedWhatsapp.error}</p>}
        {!draft && (
          <ImessageSendControls
            // The held name when the profile still holds the conversation; otherwise only the GUID identifies it.
            destinationLabel={
              imessageLabel &&
              heldBatch?.target.kind === 'conversation' &&
              imessageLabel.conversation.accountId === heldBatch.accountId &&
              imessageLabel.conversation.nativeConversationId === heldBatch.target.guid
                ? imessageLabel.label
                : null
            }
            batches={retainedImessage.batches}
            busy={retainedImessage.busy}
            openMessages={retainedImessage.openMessages}
            check={(batchId, partId) => {
              void retainedImessage.check(batchId, partId).catch(() => {});
            }}
            retry={(batchId, partId, revision) => {
              void retainedImessage.retry(batchId, partId, revision).catch(() => {});
            }}
            sendRemaining={(batchId, revision) => {
              void retainedImessage.sendRemaining(batchId, revision).catch(() => {});
            }}
            cancel={(batchId, revision) => {
              void retainedImessage.cancel(batchId, revision).catch(() => {});
            }}
            repeatUncertain={(batchId, partId, revision) => {
              void retainedImessage.repeatUncertain(batchId, partId, revision).catch(() => {});
            }}
          />
        )}
        {!draft && retainedImessage.error && <p role="alert">{retainedImessage.error}</p>}
        {!draft && !retainedImessageAccountId && imessageAccounts.length > 1 && (
          <label className="chat-account-select">
            Messages account for saved send status
            <select
              value={recoveryImessageAccountId ?? imessageAccounts[0]!.accountId!}
              onChange={(event) => setRecoveryImessageAccountId(event.target.value)}
            >
              {imessageAccounts.map((summary) => (
                <option key={summary.accountId!} value={summary.accountId!}>
                  {summary.label}
                </option>
              ))}
            </select>
          </label>
        )}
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
        {!draft && !error && !discarded && <p role="status">Opening draft…</p>}
        {draft && (
          <>
            <p>
              {CHAT_SOURCE_LABELS[draft.source]}
              {draft.parentId ? ' · Thread reply' : ''} ·{' '}
              {draft.recipients.map((r) => r.label).join(', ') || draft.nativeConversationId || 'Pending conversation'}
            </p>
            <ChatSourceNotice
              source={draft.source}
              summary={summaries.find((s) => s.accountId === draft.accountId) ?? null}
            />
            {draft.nativeConversationId && (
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
            <ChatComposer
              flushRef={flushRef}
              attachOnOpen={attachOnOpen}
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
            {(!completedImessageOrigin || currentDraftId !== id) && (
              <div className="chat-draft-actions">
                <Button ref={discardButton} variant="secondary" size="compact" onClick={() => setConfirming(true)}>
                  Discard
                </Button>
              </div>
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
const MAIL_SOURCES = { gmail: 'Gmail', 'apple-mail': 'Apple Mail', 'outlook-mail': 'Outlook' };

function MessageComposer(): JSX.Element {
  const { summaries, revision } = useChatState();
  const history = useOptionalNavigationHistory();
  const navigate = useNavigationNavigate('root');
  const [mail, setMail] = useState<ComposeAccount[] | null>(null);
  const [mailUnavailable, setMailUnavailable] = useState(false);
  const [choosing, setChoosing] = useState('');
  const [draft, setDraft] = useState<ChatDraft | null>(null);
  const [attachOnOpen, setAttachOnOpen] = useState(false);
  const flushPrepared = useRef<(() => Promise<boolean>) | null>(null);
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const accounts = summaries.filter(
    (source) =>
      source.accountId &&
      isChatSource(source.source) &&
      source.enabled &&
      !source.linkLost &&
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
  // New message prefers the mail account selected in Inbox, else the first eligible account (email-compose). The
  // composer opens only when that choice is known, so it never prepares a draft on another account first.
  const inbox = useOptionalInboxChoice(),
    choiceKnown = !inbox || inbox.loaded;
  const preferred = mail && inbox && choiceKnown ? newMessageAccount(inbox.choice, mail, []) : mail?.[0];
  const selected = choosing || (choiceKnown ? preferred?.accountId || accounts[0]?.accountId || '' : '');
  const email = mail?.find((item) => item.accountId === selected);
  const chat = accounts.find((item) => item.accountId === selected);
  const close = (): void => {
    if (history?.back) history.go(-1);
    else navigate('/inbox');
  };
  const activate = (accountId: string): void => {
    setChoosing(accountId);
    setDraft(null);
    setAttachOnOpen(false);
    setEditing(false);
  };
  const changeSender = async (accountId: string): Promise<void> => {
    if (editing) {
      setPending(accountId);
      return;
    }
    if (flushPrepared.current) {
      setPreparing(true);
      const saved = await flushPrepared.current().catch(() => false);
      setPreparing(false);
      if (!saved) {
        setPending(accountId);
        return;
      }
    }
    activate(accountId);
  };
  const senderRow = (closeMail?: (after?: () => void) => void, busy = false): JSX.Element => (
    <div className="message-compose__sender">
      <label htmlFor="message-compose-account">Send via</label>
      <div className="message-compose__select">
        <select
          id="message-compose-account"
          aria-label="Send via"
          value={selected}
          disabled={busy || preparing || mail === null || !choiceKnown || (!mail.length && !accounts.length)}
          onChange={(event) => {
            const accountId = event.target.value;
            if (closeMail) closeMail(() => activate(accountId));
            else void changeSender(accountId);
          }}
        >
          {!!selected && !email && !chat && <option value={selected}>Account unavailable</option>}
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
  return (
    <main className="message-compose" data-testid="message-compose">
      <div className="message-compose__column">
        <h1>New message</h1>
        <div className="message-compose__panel">
          {email ? (
            <MailComposer
              key={email.accountId}
              placement="pane"
              target={{ kind: 'new', accountId: email.accountId }}
              account={email}
              onClosed={close}
              renderSender={senderRow}
            />
          ) : (
            <>
              {senderRow()}
              {mail !== null &&
                chat &&
                (draft ? (
                  <LocalDraftEditor id={draft.id} embedded flushRef={flushPrepared} attachOnOpen={attachOnOpen} />
                ) : (
                  <NewChat
                    key={selected}
                    message={{
                      account: chat,
                      onPrepared: (next, attach) => {
                        setAttachOnOpen(attach);
                        setEditing(false);
                        setPreparing(false);
                        setDraft(next);
                      },
                      onEditing: setEditing,
                      onPreparing: setPreparing,
                    }}
                  />
                ))}
              {mailUnavailable && <p role="status">Email accounts are unavailable.</p>}
              {mail !== null && !chat && (
                <p role="status">
                  {selected ? 'This account is unavailable. Choose another account.' : 'No sending accounts available.'}{' '}
                  <Link to="/settings">Settings</Link>
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <ComposeLeavePrompt
        open={pending !== null}
        onKeepEditing={() => setPending(null)}
        onLeave={() => {
          if (pending !== null) activate(pending);
          setPending(null);
        }}
      />
    </main>
  );
}

interface MessagePreparation {
  account: InspectionSummary;
  onPrepared: (draft: ChatDraft, attach: boolean) => void;
  onEditing: (editing: boolean) => void;
  onPreparing: (preparing: boolean) => void;
}

function NewChat({ message }: { message?: MessagePreparation } = {}): JSX.Element {
  const { summaries } = useChatState(),
    navigate = useNavigationNavigate('root'),
    accounts = summaries.filter((s) => s.accountId && isChatSource(s.source) && s.phase !== 'cleanup-pending'),
    [account, setAccount] = useState(message?.account.accountId ?? ''),
    [recipients, setRecipients] = useState<ChatRecipient[]>([]),
    [whatsappPhone, setWhatsappPhone] = useState(''),
    [imessageAddress, setImessageAddress] = useState(''),
    [imessageService, setImessageService] = useState<'' | 'imessage' | 'sms'>(''),
    [whatsappGroup, setWhatsappGroup] = useState(false),
    [whatsappGroupName, setWhatsappGroupName] = useState(''),
    [replacement, setReplacement] = useState<string | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [body, setBody] = useState('');
  const stagedInput = useRef<HTMLTextAreaElement>(null);
  const dirty = Boolean(body || recipients.length || whatsappPhone || whatsappGroupName || imessageAddress);
  const live = useRef(true);
  const staged = useRef({ dirty, busy });
  staged.current = { dirty, busy };
  useEffect(() => {
    message?.onEditing(dirty);
    message?.onPreparing(busy);
  }, [dirty, busy, message?.onEditing, message?.onPreparing]);
  const inMessage = message !== undefined;
  useEffect(() => {
    if (!inMessage) return;
    live.current = true;
    const key = newComposerKey();
    const release = claimComposer(key, {
      focus: () => stagedInput.current?.focus(),
      composeId: () => (staged.current.dirty || staged.current.busy ? key : null),
      close: async () => (staged.current.dirty || staged.current.busy ? 'unsaved' : 'closed'),
      abandon: () => {
        live.current = false;
      },
    });
    return () => {
      live.current = false;
      if (release) release();
    };
  }, [inMessage]);
  const selected = accounts.find((s) => s.accountId === account),
    source = selected?.source;
  useEffect(() => {
    if (!account && accounts[0]?.accountId) setAccount(accounts[0].accountId);
  }, [accounts.map((a) => a.accountId).join(',')]);
  const openPrepared = async (draft: ChatDraft, href: string, attach: boolean): Promise<void> => {
    if (!message) {
      navigate(href);
      return;
    }
    if (!live.current) return;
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
    if (live.current) message.onPrepared(updated, attach);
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
        const draft = whatsappGroup
          ? await brief().whatsappStartDraft({
              mode: 'selected',
              accountId: selected.accountId,
              recipients,
              groupName: whatsappGroupName.trim(),
            })
          : whatsappPhone.trim()
            ? await brief().whatsappStartDraft({
                mode: 'phone',
                accountId: selected.accountId,
                phone: whatsappPhone.trim(),
                selectedIdentity: whatsappPhone.trim(),
              })
            : await brief().whatsappStartDraft({
                mode: 'selected',
                accountId: selected.accountId,
                recipients,
                groupName: null,
              });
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
      ? whatsappGroup
        ? recipients.length >= 2 && Boolean(whatsappGroupName.trim())
        : Boolean(whatsappPhone.trim()) || recipients.length === 1
      : source === 'imessage'
        ? recipients.length > 1 ||
          ((Boolean(imessageAddress.trim()) || recipients.length === 1) &&
            Boolean(imessageService) &&
            !(imessageService === 'sms' && (imessageAddress || recipients[0]?.nativeId)?.includes('@')))
        : recipients.length > 0;
  const fields = (
    <div className={message ? 'message-compose__chat' : 'chat-page-content chat-new-page'}>
      {accounts.length ? (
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
                  setWhatsappGroup(false);
                  setWhatsappGroupName('');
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
              {!message && <ChatSourceNotice source={source} summary={selected} />}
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
                        disabled={busy || whatsappGroup || recipients.length > 0}
                        placeholder="+14155550101"
                        onChange={(event) => setWhatsappPhone(event.target.value)}
                      />
                    </label>
                    <label className="chat-account-select">
                      <input
                        type="checkbox"
                        checked={whatsappGroup}
                        disabled={busy || !!whatsappPhone}
                        onChange={(event) => setWhatsappGroup(event.target.checked)}
                      />{' '}
                      Create a WhatsApp group
                    </label>
                    {whatsappGroup && (
                      <label className="chat-account-select">
                        Group name
                        <input
                          value={whatsappGroupName}
                          maxLength={100}
                          disabled={busy}
                          onChange={(event) => setWhatsappGroupName(event.target.value)}
                        />
                      </label>
                    )}
                  </WhatsappOptions>
                )}
                <Button
                  className="chat-start-draft"
                  disabled={busy || replacement !== null || !canPrepare}
                  onClick={() => void start()}
                >
                  {busy
                    ? 'Preparing…'
                    : source === 'imessage' && recipients.length > 1
                      ? 'Create group in Messages'
                      : message
                        ? canPrepare
                          ? 'Review message'
                          : 'Send'
                        : source === 'whatsapp' || source === 'imessage'
                          ? 'Continue'
                          : 'Start local draft'}
                </Button>
              </div>
              {!message && (
                <p className="muted">
                  {source === 'whatsapp'
                    ? `A verified number or selected local identity prepares a private draft. ${CHAT_CAPABILITIES.whatsapp.sending ? 'Creating a group and sending its first message are separate choices.' : 'WhatsApp sending is currently unavailable.'}`
                    : source === 'imessage'
                      ? 'Review the normalized destination, service and separate message parts before sending. Email works with iMessage only.'
                      : 'An exact, unambiguous participant match opens imported history. Other selections stay a pending local conversation. Sending is unavailable.'}
                </p>
              )}
            </>
          )}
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
