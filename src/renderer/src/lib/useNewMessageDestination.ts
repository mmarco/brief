import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { conversationHref, isChatSource } from '../../../shared/web/chat';
import type { NewMessageSend } from '../../../shared/web/newMessageSend';
import { brief } from './brief';
import { useNavigationNavigate } from './navigationHistoryContext';

/**
 * Opens the conversation of a New message send once Brief knows it. Returns true when the check stopped without a
 * conversation (the send settled otherwise, or the reads kept failing), so the composer stops saying Sending. A new
 * `send` object (a Retry that started the send again) restarts a stopped check.
 */
export function useNewMessageDestination(send: NewMessageSend | null, selectedAccountId: string): boolean {
  const navigate = useNavigationNavigate('drilldown');
  const { key } = useLocation();
  const [stopped, setStopped] = useState<NewMessageSend | null>(null);
  useEffect(() => {
    if (!send || send.accountId !== selectedAccountId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checks = 0;
    let failures = 0;
    const check = async (): Promise<void> => {
      const result = await brief()
        .newMessageDestination(send)
        .catch(() => null);
      if (!live) return;
      if (result?.state === 'stopped') {
        setStopped(send);
        return;
      }
      if (result) failures = 0;
      else if (++failures >= 3) {
        setStopped(send);
        return;
      }
      // A chat conversation opens as soon as Brief knows it, before its message is imported; the conversation shows
      // the send until then (messaging-polish D5). Mail still opens the Sent thread only with its record.
      if (result?.state === 'ready' && (result.recordId || isChatSource(result.conversation.source))) {
        const { conversation, recordId } = result;
        const href = isChatSource(conversation.source)
          ? conversationHref(
              {
                source: conversation.source,
                accountId: conversation.accountId,
                nativeConversationId: conversation.identity.id,
              },
              recordId ?? undefined,
            )
          : '/inbox/sent?' +
            new URLSearchParams({
              record: recordId ?? '',
              group: JSON.stringify(conversation),
              source: conversation.source,
              account: conversation.accountId,
            });
        // Replace: Back returns to the view before New message.
        navigate(href, { replace: true });
        return;
      }
      timer = setTimeout(() => void check(), ++checks < 20 ? 750 : 4000);
    };
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [send, selectedAccountId, key, navigate]);
  return !!send && stopped === send;
}
