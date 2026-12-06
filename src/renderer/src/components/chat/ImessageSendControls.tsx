import { useEffect, useRef, useState } from 'react';
import type { ImessageBatch } from '../../../../shared/web/imessageSend';
import { brief } from '../../lib/brief.js';
import { Button } from '../ui/button';

const stateLabel = {
  prepared: 'Waiting',
  dispatching: 'Sending',
  accepted: 'Accepted by Messages · awaiting history',
  observed: 'In message history',
  'failed-before-dispatch': 'Not sent',
  uncertain: 'Delivery uncertain',
  cancelled: 'Cancelled',
} as const;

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

function failureText(code: string): string {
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

export function ImessageSendControls({
  destinationLabel,
  batches,
  busy,
  check,
  retry,
  sendRemaining,
  cancel,
  repeatUncertain,
  openMessages,
}: {
  /**
   * The conversation as the composer header names it (`chatDestinationLabel`). `null` only where nothing else
   * identifies it (a removed draft's held status), and the conversation's internal GUID is shown instead.
   */
  destinationLabel: string | null;
  batches: ImessageBatch[];
  busy: boolean;
  check: (batchId: string, partId: string) => void;
  retry: (batchId: string, partId: string, revision: number) => void;
  sendRemaining: (batchId: string, revision: number) => void;
  cancel: (batchId: string, revision: number) => void;
  repeatUncertain: (batchId: string, partId: string, revision: number) => void;
  openMessages?: (accountId: string, batchId: string) => Promise<string>;
}): JSX.Element | null {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const [appName, setAppName] = useState('Brief');
  const hasDenial = batches.some((batch) =>
    batch.parts.some((part) => part.state === 'failed-before-dispatch' && part.errorCode === AUTOMATION_DENIED),
  );
  useEffect(() => {
    if (!hasDenial) return;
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
  }, [hasDenial]);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (confirm) confirmButton.current?.focus();
  }, [confirm]);
  const closeConfirm = (): void => {
    setConfirm(null);
    trigger.current?.focus();
  };
  if (!batches.length) return null;
  return (
    <section className="chat-send-status" aria-label="Messages delivery status">
      {batches.map((batch) => (
        <div className="chat-send-status__batch" key={batch.id}>
          <h3>
            {batch.service === 'sms' ? 'SMS/MMS' : 'iMessage'} · saved send · revision {batch.revision}
          </h3>
          <p>To {batch.target.kind === 'direct' ? batch.target.address : (destinationLabel ?? batch.target.guid)}</p>
          {openMessages && batch.parts.some((part) => part.state === 'accepted' || part.state === 'uncertain') && (
            <Button
              variant="secondary"
              size="compact"
              disabled={busy}
              onClick={() =>
                void openMessages(batch.accountId, batch.id)
                  .then(setInstruction)
                  .catch(() => setInstruction('Could not open Messages. Try again.'))
              }
            >
              Open Messages
            </Button>
          )}
          <ol>
            {batch.parts.map((part) => {
              const actionable = !batch.parts.some((later) => later.predecessorId === part.id);
              const denied = part.state === 'failed-before-dispatch' && part.errorCode === AUTOMATION_DENIED;
              return (
                <li key={part.id}>
                  <span>
                    {part.index + 1}. {part.kind === 'text' ? 'Text' : (part.file?.filename ?? 'File')} ·{' '}
                    {stateLabel[part.state]}
                  </span>
                  {part.errorCode && !denied && <span> · {failureText(part.errorCode)}</span>}
                  {denied && !actionable && <span> · {AUTOMATION_DENIED_REASON}</span>}
                  {denied && actionable && (
                    <div className="chat-send-status__recovery">
                      <p>{automationDeniedText(appName)}</p>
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
                    </div>
                  )}
                  {part.state === 'accepted' && !part.nativeGuid && (
                    <span> · No matching history message yet. Inspect this part in Messages.</span>
                  )}
                  {actionable && (part.state === 'accepted' || part.state === 'uncertain') && (
                    <Button variant="secondary" size="compact" disabled={busy} onClick={() => check(batch.id, part.id)}>
                      Check
                    </Button>
                  )}
                  {actionable && part.state === 'failed-before-dispatch' && !denied && (
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={busy}
                      onClick={() => retry(batch.id, part.id, batch.revision)}
                    >
                      Retry
                    </Button>
                  )}
                  {actionable && part.state === 'uncertain' && (
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={busy}
                      onClick={(event) => {
                        trigger.current = event.currentTarget;
                        setConfirm(part.id);
                      }}
                    >
                      Send again…
                    </Button>
                  )}
                  {actionable && confirm === part.id && (
                    <div
                      role="alertdialog"
                      aria-modal="true"
                      aria-label="Confirm duplicate risk"
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          closeConfirm();
                        }
                      }}
                    >
                      <p>This part may already have been sent. Sending again could create a duplicate.</p>
                      <Button
                        variant="secondary"
                        size="compact"
                        ref={confirmButton}
                        disabled={busy}
                        onClick={() => {
                          closeConfirm();
                          repeatUncertain(batch.id, part.id, batch.revision);
                        }}
                      >
                        Send again despite duplicate risk
                      </Button>
                      <Button variant="secondary" size="compact" onClick={closeConfirm}>
                        Keep checking
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {batch.parts.some(
            (part) =>
              !batch.parts.some((later) => later.predecessorId === part.id) &&
              (part.state === 'prepared' || part.state === 'failed-before-dispatch'),
          ) && (
            <>
              <Button
                variant="secondary"
                size="compact"
                disabled={busy}
                onClick={() => sendRemaining(batch.id, batch.revision)}
              >
                Send remaining
              </Button>
              <Button
                variant="secondary"
                size="compact"
                disabled={busy}
                onClick={() => cancel(batch.id, batch.revision)}
              >
                Cancel remaining
              </Button>
            </>
          )}
          <p>Messages acceptance and history do not confirm recipient delivery.</p>
        </div>
      ))}
      {instruction && <p role="status">{instruction}</p>}
    </section>
  );
}
