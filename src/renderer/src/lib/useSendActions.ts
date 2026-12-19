import { useEffect, useState } from 'react';
import type { SourceConversationRef } from '../../../shared/web/chat';
import type { SourceKind } from '../../../shared/web/sourceDescriptors';
import { brief } from './brief';
import { dismissConversationSend, type ConversationSend } from './useConversationSends';
import { useImessageDelivery } from './useImessageDelivery';
import { useSlackSend } from './useSlackSend';
import { useWhatsappSend } from './useWhatsappSend';

/** The text Slack Send again will send: the saved draft revision that `resend` sends. */
export interface SendAgainPreview {
  body: string;
  version: number;
}

/** The controls of one shown part, bound to the existing send actions of its source. */
export interface SendActions {
  busy: boolean;
  onCheck?: () => void;
  onRetry?: () => void;
  prepareSendAgain?: () => Promise<SendAgainPreview | null>;
  onSendAgain?: (preview: SendAgainPreview | null) => void;
  onSendRemaining?: () => void;
  onCancelRemaining?: () => void;
  onResolveGroup?: (groupJid: string) => void;
  /** Hide a Not sent or Not confirmed part from the conversation (D9). Changes no send and releases no draft. */
  onDismiss?: () => void;
}

const quiet = (work: Promise<unknown>): void => void work.catch(() => {});

/**
 * The saved Slack draft that Send again sends: the conversation's draft, or the thread's draft when `parentId` names a
 * thread. It reads again on each local change (`revision`). Other sources need no draft for their send actions.
 */
export function useSlackSendAgainDraft(
  ref: SourceConversationRef,
  parentId: string | null,
  revision: number,
): { id: string; revision: number } | null {
  const [draft, setDraft] = useState<{ id: string; revision: number } | null>(null);
  const { source, accountId, nativeConversationId } = ref;
  useEffect(() => {
    if (source !== 'slack') return;
    let current = true;
    void brief()
      .chatDraftForConversation({ source, accountId, nativeConversationId }, parentId)
      .then(
        (held) => {
          if (current) setDraft(held ? { id: held.id, revision: held.revision } : null);
        },
        () => {
          if (current) setDraft(null);
        },
      );
    return () => {
      current = false;
    };
  }, [source, accountId, nativeConversationId, parentId, revision]);
  return draft;
}

/**
 * The existing WhatsApp, Messages and Slack send actions for the shown parts of one account. Each action is the one
 * the old send panels called: nothing here sends by itself. Slack Send again sends the saved draft `slackDraftId`,
 * so it is offered only with that draft, and only after its exact text is shown (prepareSendAgain).
 */
export function useSendActions(
  source: SourceKind,
  accountId: string,
  slackDraftId: string | null = null,
): { error: string; actionsFor: (send: ConversationSend) => SendActions } {
  const whatsapp = useWhatsappSend(null, source === 'whatsapp' ? accountId : null);
  const imessage = useImessageDelivery({ draft: null, accountId: source === 'imessage' ? accountId : null });
  const slack = useSlackSend(slackDraftId, source === 'slack' ? accountId : null);
  const actionsFor = (send: ConversationSend): SendActions => {
    switch (send.source) {
      case 'whatsapp':
        return {
          busy: whatsapp.busy,
          onCheck: () => quiet(whatsapp.check(send.partId)),
          onRetry: () => quiet(whatsapp.retry(send.partId, send.revision)),
          onSendAgain: () => quiet(whatsapp.repeatUncertain(send.partId, send.revision)),
          onSendRemaining: () => quiet(whatsapp.sendRemaining(send.batchId, send.revision)),
          onCancelRemaining: () => quiet(whatsapp.cancel(send.batchId, send.revision)),
          onResolveGroup: (groupJid) => quiet(whatsapp.resolveGroup(send.partId, groupJid, send.revision)),
          onDismiss: () => quiet(dismissConversationSend(send)),
        };
      case 'imessage':
        return {
          busy: imessage.busy,
          onCheck: () => quiet(imessage.check(send.batchId, send.partId)),
          onRetry: () => quiet(imessage.retry(send.batchId, send.partId, send.revision)),
          onSendAgain: () => quiet(imessage.repeatUncertain(send.batchId, send.partId, send.revision)),
          onSendRemaining: () => quiet(imessage.sendRemaining(send.batchId, send.revision)),
          onCancelRemaining: () => quiet(imessage.cancel(send.batchId, send.revision)),
          onDismiss: () => quiet(dismissConversationSend(send)),
        };
      case 'slack':
        return {
          busy: slack.busy,
          onCheck: () => quiet(slack.check(send.partId)),
          onRetry: () => quiet(slack.retry(send.partId)),
          onCancelRemaining: () => quiet(slack.cancel(send.partId)),
          onDismiss: () => quiet(dismissConversationSend(send)),
          ...(slackDraftId
            ? {
                prepareSendAgain: async (): Promise<SendAgainPreview | null> => {
                  const draft = await brief().chatDraft(slackDraftId);
                  return draft && draft.source === 'slack' ? { body: draft.body, version: draft.revision } : null;
                },
                onSendAgain: (preview: SendAgainPreview | null) => {
                  if (preview) quiet(slack.resend(send.partId, preview.version));
                },
              }
            : {}),
        };
      default:
        return { busy: false };
    }
  };
  return { error: whatsapp.error || imessage.error || slack.error, actionsFor };
}
