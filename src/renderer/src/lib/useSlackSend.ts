import { useCallback, useEffect, useRef, useState } from 'react';
import type { SlackSendAction, SlackSendAttempt } from '../../../shared/web/slackSend';
import { liveTestRefusalIn, liveTestRefusalText } from '../../../shared/web/liveTestRefusal';
import { brief } from './brief.js';

/** Durable Slack delivery state. Reading and subscribing never authorize a post. */
export function useSlackSend(draftId: string | null, accountId: string | null, readAllAccountAttempts = false) {
  const [attempts, setAttempts] = useState<SlackSendAttempt[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const readSequence = useRef(0);
  const pending = useRef<{ key: string; promise: Promise<SlackSendAttempt> } | null>(null);

  const refresh = useCallback(
    async (heldId?: string): Promise<void> => {
      const sequence = ++readSequence.current;
      if (!accountId) {
        setAttempts([]);
        return;
      }
      try {
        const result = await brief().slackSendAttempts({
          accountId,
          ...(draftId && !readAllAccountAttempts ? { draftId } : {}),
          limit: 50,
        });
        // An explicit recovery action may address an older attempt beyond the first page.
        const held = heldId ? await brief().slackSendAttempt?.(heldId) : null;
        if (sequence === readSequence.current) {
          setAttempts(
            held && !result.items.some((item) => item.id === held.id) ? [...result.items, held] : result.items,
          );
          setError('');
        }
      } catch {
        if (sequence === readSequence.current) setError('Could not read delivery status. Retry.');
      }
    },
    [accountId, draftId, readAllAccountAttempts],
  );

  useEffect(() => {
    void refresh();
    if (!accountId) return;
    const unsubscribe = brief().onSlackSendChanged?.((change) => {
      if (change.accountId === accountId) void refresh();
    });
    return () => {
      ++readSequence.current;
      unsubscribe?.();
    };
  }, [accountId, refresh]);

  const perform = useCallback(
    (key: string, action: SlackSendAction): Promise<SlackSendAttempt> => {
      if (pending.current?.key === key) return pending.current.promise;
      const work = brief()
        .slackSendAction(action)
        .then(async (result) => {
          await refresh(result.id);
          return result;
        })
        .catch((cause: unknown) => {
          const refusal = liveTestRefusalIn(cause);
          setError(
            refusal
              ? liveTestRefusalText(refusal)
              : cause instanceof Error && cause.message
                ? cause.message
                : 'The delivery action failed. Your draft remains saved.',
          );
          throw cause;
        })
        .finally(() => {
          if (pending.current?.promise === work) pending.current = null;
          setBusy(false);
        });
      pending.current = { key, promise: work };
      setBusy(true);
      setError('');
      return work;
    },
    [refresh],
  );

  const send = useCallback(
    (revision: number, currentDraftId: string | null = draftId): Promise<SlackSendAttempt> => {
      if (!currentDraftId) return Promise.reject(new Error('Draft unavailable'));
      return perform(`send:${currentDraftId}:${revision}`, {
        action: 'send',
        draftId: currentDraftId,
        revision,
        requestId: crypto.randomUUID(),
      });
    },
    [draftId, perform],
  );
  const retry = useCallback(
    (attemptId: string): Promise<SlackSendAttempt> =>
      perform(`retry:${attemptId}`, { action: 'retry', attemptId, requestId: crypto.randomUUID() }),
    [perform],
  );
  const check = useCallback(
    (attemptId: string): Promise<SlackSendAttempt> => perform(`check:${attemptId}`, { action: 'check', attemptId }),
    [perform],
  );
  const resend = useCallback(
    (attemptId: string, revision: number): Promise<SlackSendAttempt> => {
      if (!draftId) return Promise.reject(new Error('Draft unavailable'));
      return perform(`resend:${attemptId}:${draftId}:${revision}`, {
        action: 'resend',
        attemptId,
        draftId,
        revision,
        requestId: crypto.randomUUID(),
        acknowledgeDuplicateRisk: true,
      });
    },
    [draftId, perform],
  );
  const cancel = useCallback(
    (attemptId: string): Promise<SlackSendAttempt> => perform(`cancel:${attemptId}`, { action: 'cancel', attemptId }),
    [perform],
  );

  return { attempts, busy, error, refresh, send, retry, check, resend, cancel };
}
