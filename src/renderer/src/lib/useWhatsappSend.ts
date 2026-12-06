import { useCallback, useEffect, useRef, useState } from 'react';
import type { WhatsappBatch, WhatsappSendAction, WhatsappSendResult } from '../../../shared/web/whatsappSend';
import { brief } from './brief';

export function useWhatsappSend(draftId: string | null, accountId: string | null) {
  const [batches, setBatches] = useState<WhatsappBatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const scope = useRef(`${accountId ?? ''}:${draftId ?? ''}`);
  const pending = useRef<{ key: string; promise: Promise<WhatsappSendResult> } | null>(null);
  scope.current = `${accountId ?? ''}:${draftId ?? ''}`;

  const refresh = useCallback(
    async (heldBatchId?: string, background = false): Promise<void> => {
      const current = ++sequence.current;
      const requestedScope = `${accountId ?? ''}:${draftId ?? ''}`;
      if (!accountId) {
        setBatches([]);
        return;
      }
      try {
        const api = background ? brief().backgroundReads : brief();
        const result = await api.whatsappBatches({ accountId, ...(draftId ? { draftId } : {}), limit: 50 });
        const held = heldBatchId ? await brief().whatsappBatch(accountId, heldBatchId) : null;
        if (current !== sequence.current || scope.current !== requestedScope) return;
        const rows = draftId ? result.rows.filter((row) => row.draftId === draftId) : result.rows;
        setBatches(
          held &&
            held.accountId === accountId &&
            (!draftId || held.draftId === draftId) &&
            !rows.some((row) => row.id === held.id)
            ? [held, ...rows]
            : rows,
        );
        setError('');
      } catch (cause) {
        if (current !== sequence.current || scope.current !== requestedScope) return;
        if (
          cause instanceof Error &&
          /^(chat-account-removing|whatsapp-send-account-unavailable|unknown-account)$/.test(cause.message)
        )
          setBatches([]);
        setError('Could not read WhatsApp delivery status. Retry.');
      }
    },
    [accountId, draftId],
  );

  useEffect(() => {
    void refresh();
    if (!accountId) return;
    const unsubscribe = brief().onWhatsappSendChanged((change) => {
      if (change.accountId === accountId && scope.current === `${accountId}:${draftId ?? ''}`)
        void refresh(change.batchId, true);
    });
    return () => {
      ++sequence.current;
      unsubscribe();
    };
  }, [accountId, refresh]);

  const perform = useCallback(
    (key: string, action: WhatsappSendAction): Promise<WhatsappSendResult> => {
      if (pending.current?.key === key) return pending.current.promise;
      const startScope = scope.current;
      const work = brief()
        .whatsappSendAction(action)
        .then(async (result) => {
          if (scope.current === startScope) {
            await refresh(result.state === 'accepted' ? result.batch.id : undefined);
          }
          return result;
        })
        .catch((cause: unknown) => {
          if (scope.current === startScope)
            setError(cause instanceof Error && cause.message ? cause.message : 'The WhatsApp action failed.');
          throw cause;
        })
        .finally(() => {
          if (pending.current?.promise === work) {
            pending.current = null;
            if (scope.current === startScope) setBusy(false);
          }
        });
      pending.current = { key, promise: work };
      setBusy(true);
      setError('');
      return work;
    },
    [refresh],
  );

  const send = useCallback(
    (revision: number, previewId?: string): Promise<WhatsappSendResult> => {
      if (!draftId) return Promise.reject(new Error('Draft unavailable'));
      return perform(`accept:${draftId}:${revision}`, {
        action: 'accept',
        draftId,
        revision,
        requestId: crypto.randomUUID(),
        ...(previewId ? { previewId } : {}),
      });
    },
    [draftId, perform],
  );
  const createGroup = useCallback(
    (revision: number): Promise<WhatsappSendResult> => {
      if (!draftId) return Promise.reject(new Error('Draft unavailable'));
      return perform(`create-group:${draftId}:${revision}`, {
        action: 'create-group',
        draftId,
        revision,
        requestId: crypto.randomUUID(),
      });
    },
    [draftId, perform],
  );
  const check = useCallback(
    (operationId: string): Promise<WhatsappSendResult> =>
      perform(`check:${operationId}`, { action: 'check', operationId }),
    [perform],
  );
  const retry = useCallback(
    (operationId: string, revision: number): Promise<WhatsappSendResult> =>
      perform(`retry:${operationId}`, { action: 'retry', operationId, revision, requestId: crypto.randomUUID() }),
    [perform],
  );
  const sendRemaining = useCallback(
    (batchId: string, revision: number): Promise<WhatsappSendResult> =>
      perform(`remaining:${batchId}`, { action: 'send-remaining', batchId, revision, requestId: crypto.randomUUID() }),
    [perform],
  );
  const cancel = useCallback(
    (batchId: string, revision: number): Promise<WhatsappSendResult> =>
      perform(`cancel:${batchId}`, { action: 'cancel', batchId, revision, requestId: crypto.randomUUID() }),
    [perform],
  );
  const repeatUncertain = useCallback(
    (operationId: string, revision: number): Promise<WhatsappSendResult> =>
      perform(`repeat:${operationId}`, {
        action: 'repeat-uncertain',
        operationId,
        revision,
        requestId: crypto.randomUUID(),
        acknowledgeDuplicateRisk: true,
      }),
    [perform],
  );
  const resolveGroup = useCallback(
    (operationId: string, groupJid: string, revision: number): Promise<WhatsappSendResult> =>
      perform(`resolve:${operationId}:${groupJid}`, {
        action: 'resolve-group',
        operationId,
        groupJid,
        revision,
        requestId: crypto.randomUUID(),
      }),
    [perform],
  );

  return {
    batches,
    busy,
    error,
    refresh,
    send,
    createGroup,
    check,
    retry,
    sendRemaining,
    cancel,
    repeatUncertain,
    resolveGroup,
  };
}
