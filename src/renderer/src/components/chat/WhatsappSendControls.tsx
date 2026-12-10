import { Button } from '../ui/button';
import { useState } from 'react';
import { WhatsappGroupSelector } from './WhatsappGroupSelector';
import type { WhatsappBatch, WhatsappOperation } from '../../../../shared/web/whatsappSend';
import { isFailureCode } from '../../../../shared/web/sourceFailureCodes';
import { failureWhat, GENERAL_FAILURE_WHAT } from '../../../../shared/web/sourceFailureCopy';

/**
 * What a send code means, in the catalog's plain words (review S12). A code that is not in the table gives the general
 * text: a code never reaches the page.
 */
const sendFailureWhat = (code: string): string => (isFailureCode(code) ? failureWhat(code) : GENERAL_FAILURE_WHAT);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const label = (part: WhatsappOperation): string => {
  const kind = part.kind === 'create-group' ? 'Create group' : part.kind === 'text' ? 'Text' : 'File';
  const state = {
    prepared: 'Ready',
    waiting: 'Waiting',
    uploading: 'Uploading',
    sending: 'Sending',
    sent: 'Sent',
    'failed-before-dispatch': 'Failed before sending',
    uncertain: 'Delivery uncertain',
    cancelled: 'Cancelled',
  }[part.state];
  return `${part.partIndex + 1}. ${kind} · ${state}`;
};

export function WhatsappSendControls({
  batches,
  busy,
  check,
  retry,
  sendRemaining,
  cancel,
  repeatUncertain,
  resolveGroup,
}: {
  batches: WhatsappBatch[];
  busy: boolean;
  check: (operationId: string) => void;
  retry: (operationId: string, revision: number) => void;
  sendRemaining: (batchId: string, revision: number) => void;
  cancel: (batchId: string, revision: number) => void;
  repeatUncertain: (operationId: string, revision: number) => void;
  resolveGroup: (operationId: string, groupJid: string, revision: number) => void;
}): JSX.Element | null {
  const [confirm, setConfirm] = useState<string | null>(null);
  if (!batches.length) return null;
  return (
    <section className="chat-send-status" aria-label="WhatsApp delivery status">
      {batches.map((batch) => (
        <div className="chat-send-status__batch" key={batch.id}>
          <h3>Saved send · revision {batch.revision}</h3>
          <ol>
            {batch.operations.map((part) => (
              <li key={part.id}>
                <span>{label(part)}</span>
                {part.errorCode && <span> · {capital(sendFailureWhat(part.errorCode))}</span>}
                {part.state === 'sent' && part.synchronizationPending && <span> · Waiting for import</span>}
                {part.groupResult && (
                  <ul aria-label="Group membership result">
                    {part.groupResult.members.map((member) => (
                      <li key={member.jid}>
                        {member.jid} ·{' '}
                        {member.state === 'added'
                          ? 'Added'
                          : `Not added${member.code ? `: ${sendFailureWhat(member.code)}` : ''}`}
                      </li>
                    ))}
                  </ul>
                )}
                {part.userSelectedGroupJid && (
                  <p>User-selected group: {part.userSelectedGroupJid}. Creation delivery remains uncertain.</p>
                )}
                {part.state === 'uncertain' && (
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={busy}
                    aria-label={`Check ${part.kind} delivery`}
                    onClick={() => check(part.id)}
                  >
                    Check
                  </Button>
                )}
                {part.kind === 'create-group' && part.state === 'uncertain' && !part.userSelectedGroupJid && (
                  <WhatsappGroupSelector
                    key={`${batch.accountId}:${part.id}`}
                    accountId={batch.accountId}
                    busy={busy}
                    onChoose={(groupJid) => resolveGroup(part.id, groupJid, batch.revision)}
                  />
                )}
                {part.state === 'failed-before-dispatch' && (
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={busy}
                    onClick={() => retry(part.id, batch.revision)}
                  >
                    Retry
                  </Button>
                )}
                {part.state === 'uncertain' && (
                  <Button variant="secondary" size="compact" disabled={busy} onClick={() => setConfirm(part.id)}>
                    Send again…
                  </Button>
                )}
                {confirm === part.id && (
                  <div role="alertdialog" aria-label="Confirm duplicate risk">
                    <p>This part may already have arrived. Sending again could create a duplicate.</p>
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={busy}
                      onClick={() => {
                        setConfirm(null);
                        repeatUncertain(part.id, batch.revision);
                      }}
                    >
                      Send again despite duplicate risk
                    </Button>
                    <Button variant="secondary" size="compact" onClick={() => setConfirm(null)}>
                      Keep checking
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          {batch.operations.some((part) => part.state === 'prepared' || part.state === 'waiting') && (
            <>
              <Button
                variant="secondary"
                size="compact"
                disabled={busy || batch.operations.some((part) => part.state === 'uncertain')}
                aria-label="Send remaining parts"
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
        </div>
      ))}
    </section>
  );
}
