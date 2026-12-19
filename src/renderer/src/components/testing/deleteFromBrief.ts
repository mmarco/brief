/**
 * Test-only: drive the real Delete from Brief dialog the way main answers it, with the every-window broadcast
 * (`onSourceEvidencePurged`) arriving BEFORE the confirmation's reply, as `acceptRecordPurge` sends it.
 */
import { act } from 'react';
import type { RecordDeletePreview } from '../../../../shared/web/sourceLifecycle.js';

export type PurgeListener = (change: { recordIds: string[]; accountIds: string[] }) => void;

/** Bridge fakes for the delete flow; `listen` must be installed as `onSourceEvidencePurged`. */
export function deleteBridge(recordId: string, source = 'gmail') {
  let purge: PurgeListener | undefined;
  const preview: RecordDeletePreview = {
    recordId,
    token: 'token-1',
    versionCount: 1,
    evidenceCount: 0,
    ownedFileCount: 0,
    source,
    accountLabel: 'Account',
  };
  return {
    onSourceEvidencePurged: (cb: PurgeListener) => {
      purge = cb;
      return () => {
        purge = undefined;
      };
    },
    sourceRecordDeletePreview: async () => preview,
    sourceRecordDelete: async (request: { recordId: string; token: string }) => {
      // Main broadcasts at acceptance, before its reply reaches the window.
      purge?.({ recordIds: [request.recordId], accountIds: [] });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { id: '7b0f7c64-1d38-4c64-8c1d-5d8c3f0f2b10', recordId: request.recordId, epoch: 1 };
    },
    sourceRecordPurgeProgress: async () => ({
      jobId: '7b0f7c64-1d38-4c64-8c1d-5d8c3f0f2b10',
      source,
      status: 'pending' as const,
      errorCode: null,
    }),
  };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

/** Open the dialog from `scope`, confirm it through the keyboard-reachable button, and let everything settle. */
export async function confirmDeleteFromBrief(scope: ParentNode): Promise<void> {
  const trigger = scope.querySelector<HTMLButtonElement>('[data-testid="record-more"]');
  if (!trigger) throw new Error('No record menu');
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  const deletion = document.querySelector<HTMLElement>('[data-testid="source-record-delete"]');
  if (!deletion) throw new Error('No Delete from Brief control');
  await act(async () => deletion.click());
  await settle();
  const confirm = document.querySelector<HTMLButtonElement>('[data-testid="source-record-delete-confirm"]');
  if (!confirm) throw new Error('No confirmation');
  confirm.focus();
  await act(async () => confirm.click());
  await settle();
  await settle();
}
