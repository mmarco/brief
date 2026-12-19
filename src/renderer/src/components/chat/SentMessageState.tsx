import { useEffect, useRef, useState } from 'react';
import { isFailureCode } from '../../../../shared/web/sourceFailureCodes';
import { failureWhat, GENERAL_FAILURE_WHAT } from '../../../../shared/web/sourceFailureCopy';
import { brief } from '../../lib/brief.js';
import type { ConversationSend } from '../../lib/useConversationSends';
import { useSendActions, type SendActions, type SendAgainPreview } from '../../lib/useSendActions';
import { Button } from '../ui/button';
import { WhatsappGroupSelector } from './WhatsappGroupSelector';

/** The app that confirms a send, as the state names it: "Not confirmed by WhatsApp". */
const CONFIRMER: Partial<Record<ConversationSend['source'], string>> = {
  whatsapp: 'WhatsApp',
  imessage: 'Messages',
  slack: 'Slack',
};
const KIND: Record<ConversationSend['kind'], string> = { text: 'Text', file: 'File', 'create-group': 'Create group' };

/**
 * What a send code means, in the catalog's plain words (review S12). A code that is not in the table gives the general
 * text: a code never reaches the page.
 */
const sendFailureWhat = (code: string): string => (isFailureCode(code) ? failureWhat(code) : GENERAL_FAILURE_WHAT);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A part macOS refused before Messages ran it (complete-uat-ws08-compose-sending D6): Not sent, never uncertain. */
const AUTOMATION_DENIED = 'imessage-automation-denied';
const AUTOMATION_DENIED_REASON = "Messages didn't allow Brief to send.";
/** `app` is the name System Settings › Automation lists: the running bundle's, not always "Brief". */
const automationDeniedText = (app: string): string =>
  `${AUTOMATION_DENIED_REASON} Allow ${app} under System Settings › Privacy & Security › Automation › Messages, then choose Send remaining.`;
/** The running bundle's name (`…/Brief-Dev.app` → `Brief-Dev`), or "Brief" when the path names no app bundle. */
function appNameOf(bundlePath: string): string {
  const name = bundlePath.replace(/\/+$/, '').split('/').pop() ?? '';
  return name.endsWith('.app') && name.length > '.app'.length ? name.slice(0, -'.app'.length) : 'Brief';
}
/** System Settings › Privacy & Security › Automation, through main's allowlisted openExternal. */
const AUTOMATION_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation';
const DRAFT_CHANGED = 'The draft changed. Review the current text before sending again.';

function imessageFailureText(code: string): string {
  switch (code) {
    case 'imessage-send-preflight-failed':
      return 'Sending could not start. Review this part before trying again.';
    case 'interrupted':
    case 'imessage-send-response-lost':
    case 'imessage-worker-unavailable':
      return 'The send result is unknown. Check Messages before trying again.';
    default:
      return 'Could not confirm this send. Check Messages before trying again.';
  }
}

/** The reason after the state, in plain words; null when the state says enough. */
function reasonOf(send: ConversationSend): string | null {
  if (!send.errorCode || (send.state !== 'not-sent' && send.state !== 'uncertain')) return null;
  if (send.source === 'imessage')
    return send.errorCode === AUTOMATION_DENIED ? null : imessageFailureText(send.errorCode);
  return capital(sendFailureWhat(send.errorCode));
}

function labelOf(send: ConversationSend): string {
  switch (send.state) {
    case 'sending':
      return 'Sending…';
    case 'sent':
      return 'Sent';
    case 'not-sent':
      return 'Not sent';
    case 'uncertain':
      return `Not confirmed by ${CONFIRMER[send.source] ?? 'the service'}`;
    case 'waiting':
      return 'Not sent yet';
  }
}

export interface SentMessageStateProps extends Partial<SendActions> {
  send: ConversationSend;
  /** Slack: the version of the draft that Send again sends. A change closes an open confirmation. */
  draftVersion?: number | null;
  /** Name the part's kind before its state, for a list without the message beside it. */
  labelled?: boolean;
}

/**
 * The delivery state under one sent part (messaging-polish D4): Sending, Sent, Not sent with Retry, or Not confirmed
 * with Check and Send again, plus Send remaining and Cancel remaining under the part that carries its batch's
 * remaining work. It only calls the actions it is given; it never repeats a send by itself. An action that is not
 * given shows no control. It never claims recipient delivery or reading.
 *
 * Send again always passes the duplicate-risk confirmation. For Slack, the confirmation first shows the exact text
 * that Send again sends (`prepareSendAgain`), and closes when that draft changes; without it Slack offers no Send again.
 */
export function SentMessageState({
  send,
  busy = false,
  draftVersion,
  labelled = false,
  onCheck,
  onRetry,
  prepareSendAgain,
  onSendAgain,
  onSendRemaining,
  onCancelRemaining,
  onResolveGroup,
  onDismiss,
}: SentMessageStateProps): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState<SendAgainPreview | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [appName, setAppName] = useState('Brief');
  const actionable = !send.superseded;
  const uncertain = actionable && send.state === 'uncertain';
  const denied = send.source === 'imessage' && send.state === 'not-sent' && send.errorCode === AUTOMATION_DENIED;
  const recoverDenial = denied && actionable;
  const needsPreview = send.source === 'slack';
  useEffect(() => {
    if (!recoverDenial) return;
    let live = true;
    // A missing or refused bundle path keeps the "Brief" fallback; the copy never names a guessed app.
    void Promise.resolve()
      .then(() => brief().getAppBundlePath())
      .then((path) => {
        if (live) setAppName(appNameOf(path));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [recoverDenial]);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const open = confirming && uncertain;
  useEffect(() => {
    if (open) confirmButton.current?.focus();
  }, [open]);
  // A part that Check settled, or that a later part replaced, is no longer one to send again (review M2).
  useEffect(() => {
    if (!uncertain && confirming) {
      setConfirming(false);
      setPreview(null);
    }
  }, [uncertain, confirming]);
  // The text shown is the text sent: when the draft changes first, the confirmation closes (review I2).
  useEffect(() => {
    if (confirming && preview && draftVersion != null && draftVersion !== preview.version) {
      setConfirming(false);
      setPreview(null);
      setInstruction(DRAFT_CHANGED);
    }
  }, [confirming, preview, draftVersion]);
  const closeConfirm = (): void => {
    setConfirming(false);
    setPreview(null);
    trigger.current?.focus();
  };
  const startSendAgain = async (): Promise<void> => {
    setInstruction('');
    if (!prepareSendAgain) {
      setConfirming(true);
      return;
    }
    setPreparing(true);
    try {
      const next = await prepareSendAgain();
      if (!next) setInstruction('Save the draft in this conversation before sending again.');
      else if (draftVersion != null && next.version !== draftVersion) setInstruction(DRAFT_CHANGED);
      else {
        setPreview(next);
        setConfirming(true);
      }
    } catch {
      setInstruction('Could not read the current draft. Try again.');
    } finally {
      setPreparing(false);
    }
  };
  const reason = reasonOf(send);
  const service = send.source === 'imessage' ? (send.service ?? 'Unknown') : send.service;
  // The batch's remaining work shows even under a replaced part: it never hides controls another part needs.
  const remaining = send.remaining !== 'none';
  const group = send.group;
  // A list names each part: a file by its name when the send store holds it.
  const named = send.kind === 'file' && send.filename ? send.filename : KIND[send.kind];
  const prefix = labelled || send.kind === 'create-group' ? `${named} · ` : '';
  return (
    <div className="chat-sent-state" data-state={send.state}>
      <p className="chat-sent-state__line">
        {prefix}
        {labelOf(send)}
        {service ? ` · ${service}` : ''}
        {reason ? ` · ${reason}` : ''}
        {denied && send.superseded ? ` · ${AUTOMATION_DENIED_REASON}` : ''}
      </p>
      {group?.result && (
        <ul className="chat-sent-state__members" aria-label="Group membership result">
          {group.result.members.map((member) => (
            <li key={member.jid}>
              {member.jid} ·{' '}
              {member.state === 'added'
                ? 'Added'
                : `Not added${member.code ? `: ${sendFailureWhat(member.code)}` : ''}`}
            </li>
          ))}
        </ul>
      )}
      {group?.userSelectedGroupJid && (
        <p className="chat-sent-state__note">
          User-selected group: {group.userSelectedGroupJid}. Creation delivery remains uncertain.
        </p>
      )}
      {recoverDenial && <p className="chat-sent-state__note">{automationDeniedText(appName)}</p>}
      <div className="chat-sent-state__actions">
        {uncertain && onCheck && (
          <Button variant="secondary" size="compact" disabled={busy} aria-label="Check delivery" onClick={onCheck}>
            Check
          </Button>
        )}
        {actionable && send.state === 'sent' && send.syncPending && onCheck && (
          <Button variant="secondary" size="compact" disabled={busy} onClick={onCheck}>
            Sync sent message
          </Button>
        )}
        {uncertain && onSendAgain && (!needsPreview || prepareSendAgain) && (
          <Button
            variant="secondary"
            size="compact"
            disabled={busy || preparing}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              void startSendAgain();
            }}
          >
            Send again…
          </Button>
        )}
        {actionable && send.state === 'not-sent' && !denied && onRetry && (
          <Button variant="secondary" size="compact" disabled={busy} onClick={onRetry}>
            Retry
          </Button>
        )}
        {recoverDenial && (
          <Button
            variant="secondary"
            size="compact"
            onClick={() =>
              void brief()
                .openExternal(AUTOMATION_SETTINGS_URL)
                .catch(() => setInstruction('Could not open System Settings. Open it from the Apple menu.'))
            }
          >
            Open System Settings
          </Button>
        )}
        {actionable && send.source === 'slack' && send.state === 'waiting' && onCancelRemaining && (
          <Button variant="secondary" size="compact" disabled={busy} onClick={onCancelRemaining}>
            Cancel before send
          </Button>
        )}
        {remaining && onSendRemaining && (
          <Button
            variant="secondary"
            size="compact"
            disabled={busy || send.remaining === 'after-check'}
            onClick={onSendRemaining}
          >
            Send remaining
          </Button>
        )}
        {remaining && onCancelRemaining && (
          <Button variant="secondary" size="compact" disabled={busy} onClick={onCancelRemaining}>
            Cancel remaining
          </Button>
        )}
        {/* Dismiss waits while the batch has remaining work or the part blocks its live draft, so it never hides the
            controls that work needs (D9). */}
        {(send.state === 'not-sent' || send.state === 'uncertain') &&
          !send.batchUnsent &&
          !remaining &&
          !send.blocksDraft &&
          onDismiss && (
            <Button variant="ghost" size="compact" disabled={busy} onClick={onDismiss}>
              Dismiss
            </Button>
          )}
      </div>
      {uncertain && send.kind === 'create-group' && !group?.userSelectedGroupJid && onResolveGroup && (
        <WhatsappGroupSelector
          key={`${send.accountId}:${send.partId}`}
          accountId={send.accountId}
          busy={busy}
          onChoose={onResolveGroup}
        />
      )}
      {remaining && send.remaining === 'after-check' && onSendRemaining && (
        <p className="chat-sent-state__note">Send remaining waits until the earlier parts are sent.</p>
      )}
      {open && (
        <div
          className="chat-sent-state__risk"
          role="alertdialog"
          aria-label="Confirm duplicate risk"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              closeConfirm();
            }
          }}
        >
          <p>This message may already have arrived. Sending again could create a duplicate.</p>
          {preview && (
            <>
              <p>Brief will send this text:</p>
              <pre>{preview.body}</pre>
            </>
          )}
          <Button
            variant="secondary"
            size="compact"
            ref={confirmButton}
            disabled={busy}
            onClick={() => {
              const sent = preview;
              closeConfirm();
              onSendAgain?.(sent);
            }}
          >
            Send again despite duplicate risk
          </Button>
          <Button variant="secondary" size="compact" onClick={closeConfirm}>
            Keep checking
          </Button>
        </div>
      )}
      {instruction && <p role="status">{instruction}</p>}
    </div>
  );
}

/**
 * The state of each part of a send, in a list with the part's kind, wired to the existing send actions. New message
 * shows it while the conversation identity is unknown (chat-navigation), so Check and Send again stay reachable.
 */
export function SentMessageStateList({
  sends,
  source,
  accountId,
  slackDraft = null,
}: {
  sends: ConversationSend[];
  source: ConversationSend['source'];
  accountId: string;
  /** Slack: the saved draft that Send again sends. Without it Slack offers no Send again. */
  slackDraft?: { id: string; revision: number } | null;
}): JSX.Element | null {
  const { error, actionsFor } = useSendActions(source, accountId, slackDraft?.id ?? null);
  if (!sends.length) return null;
  return (
    <section className="chat-sent-state-list" aria-label="Sent message state">
      {error && <p role="alert">{error}</p>}
      {sends.map((send) => (
        <SentMessageState
          key={send.partId}
          send={send}
          labelled
          {...actionsFor(send)}
          {...(slackDraft ? { draftVersion: slackDraft.revision } : {})}
        />
      ))}
    </section>
  );
}
