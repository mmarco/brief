import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatDraft } from '../../../shared/web/chat';
import type { ImessageBatch, ImessageSendService } from '../../../shared/web/imessageSend';
import { brief, type BriefApi } from './brief';
import { liveTestRefusalIn, liveTestRefusalText } from '../../../shared/web/liveTestRefusal';

export function useImessageDelivery(input: {
  draft: ChatDraft | null;
  accountId?: string | null;
  draftId?: string | null;
  conversationGuid?: string | null;
}) {
  const accountId = input.draft?.accountId ?? input.accountId ?? null;
  const draftId = input.draft?.id ?? input.draftId ?? null;
  const conversationGuid = input.conversationGuid ?? null;
  const key = `${accountId ?? ''}:${draftId ?? ''}:${conversationGuid ?? ''}`;
  const scope = useRef(key);
  scope.current = key;
  const sequence = useRef(0);
  const pending = useRef<{ key: string; promise: Promise<ImessageBatch | null> } | null>(null);
  const [batches, setBatches] = useState<ImessageBatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    pending.current = null;
    setBusy(false);
    setBatches([]);
    setError('');
  }, [key]);

  const refresh = useCallback(
    async (heldBatchId?: string, background = false): Promise<void> => {
      const ticket = ++sequence.current;
      const requestedScope = key;
      if (!accountId) {
        setBatches([]);
        return;
      }
      try {
        const api = background ? brief().backgroundReads : brief();
        const result = await api.imessageBatches({
          accountId,
          ...(draftId ? { draftId } : {}),
          ...(conversationGuid ? { conversationGuid } : {}),
          limit: 50,
        });
        const held = heldBatchId ? await brief().imessageBatch(accountId, heldBatchId) : null;
        if (ticket !== sequence.current || scope.current !== requestedScope) return;
        const items = result.items.filter(
          (batch) =>
            (!draftId || batch.draftId === draftId) &&
            (!conversationGuid || (batch.target.kind === 'conversation' && batch.target.guid === conversationGuid)),
        );
        setBatches(
          held && !items.some((item) => item.id === held.id) && (!draftId || held.draftId === draftId)
            ? [held, ...items]
            : items,
        );
        setError('');
      } catch {
        if (ticket === sequence.current && scope.current === requestedScope)
          setError('Could not read Messages delivery status. Retry.');
      }
    },
    [accountId, draftId, conversationGuid, key],
  );

  useEffect(() => {
    void refresh();
    if (!accountId) return;
    const unsubscribe = brief().onImessageSendChanged((change) => {
      if (change.accountId === accountId && scope.current === key) void refresh(change.batchId, true);
    });
    return () => {
      ++sequence.current;
      unsubscribe();
    };
  }, [accountId, key, refresh]);

  const perform = useCallback(
    (actionKey: string, action: Parameters<BriefApi['imessageSendAction']>[0]): Promise<ImessageBatch | null> => {
      if (pending.current?.key === actionKey) return pending.current.promise;
      const startScope = scope.current;
      const work = brief()
        .imessageSendAction(action)
        .then((batch) => {
          if (scope.current === startScope) {
            if (batch) setBatches((current) => [batch, ...current.filter((item) => item.id !== batch.id)]);
            void refresh(batch?.id);
          }
          return batch;
        })
        .catch((cause: unknown) => {
          if (scope.current === startScope)
            setError(
              liveTestRefusalIn(cause)
                ? liveTestRefusalText(liveTestRefusalIn(cause)!)
                : 'Could not confirm this Messages action. Check Messages and review the saved draft before trying again.',
            );
          throw cause;
        })
        .finally(() => {
          if (pending.current?.promise === work) {
            pending.current = null;
            if (scope.current === startScope) setBusy(false);
          }
        });
      pending.current = { key: actionKey, promise: work };
      setBusy(true);
      setError('');
      return work;
    },
    [refresh],
  );

  const send = useCallback(
    (draft: ChatDraft, expectedService: ImessageSendService) =>
      perform(`accept:${draft.id}:${draft.revision}:${expectedService}`, {
        action: 'accept',
        draftId: draft.id,
        revision: draft.revision,
        expectedService,
        requestId: crypto.randomUUID(),
      }),
    [perform],
  );
  const check = useCallback(
    (batchId: string, partId: string) => {
      if (!accountId) return Promise.reject(new Error('Messages account unavailable'));
      return perform(`check:${batchId}:${partId}`, { action: 'check', accountId, batchId, partId });
    },
    [accountId, perform],
  );
  const mutate = useCallback(
    (
      action: 'retry' | 'repeat-uncertain' | 'send-remaining' | 'cancel',
      batchId: string,
      revision: number,
      partId?: string,
    ) => {
      if (!accountId) return Promise.reject(new Error('Messages account unavailable'));
      const base = { accountId, batchId, revision, requestId: crypto.randomUUID() };
      return perform(
        `${action}:${batchId}:${partId ?? ''}:${revision}`,
        action === 'repeat-uncertain'
          ? { ...base, action, partId: partId!, duplicateRiskApproved: true as const }
          : action === 'retry'
            ? { ...base, action, partId: partId! }
            : { ...base, action },
      );
    },
    [accountId, perform],
  );
  const convertReply = useCallback(
    (draft: ChatDraft) =>
      perform(`convert:${draft.id}:${draft.revision}`, {
        action: 'convert-reply',
        draftId: draft.id,
        revision: draft.revision,
        requestId: crypto.randomUUID(),
      }),
    [perform],
  );
  const openMessages = useCallback(async (heldAccountId: string, batchId: string): Promise<string> => {
    const result = await brief().openImessageInMessages({ kind: 'batch', accountId: heldAccountId, batchId });
    return result.instruction;
  }, []);
  return {
    batches,
    busy,
    error,
    refresh,
    send,
    check,
    retry: (batchId: string, partId: string, revision: number) => mutate('retry', batchId, revision, partId),
    sendRemaining: (batchId: string, revision: number) => mutate('send-remaining', batchId, revision),
    cancel: (batchId: string, revision: number) => mutate('cancel', batchId, revision),
    /** Called only from the duplicate-risk confirmation dialog, so it carries the user's acknowledgement (D7). */
    repeatUncertain: (batchId: string, partId: string, revision: number) =>
      mutate('repeat-uncertain', batchId, revision, partId),
    convertReply,
    openMessages,
  };
}
