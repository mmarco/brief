import type { WhatsappHistory } from '../../shared/web/sourceStatusMetadata';
/**
 * Source requests: status, sync status, Connect/Reimport, Cancel, Disconnect
 * and deleting retained data. The operations themselves live in
 * src/main/sourceControl.ts over the SourceModule registry; this file is their
 * one IPC surface.
 */
import type { ConnectorState } from '../../shared/web/types.js';
import type { SourceSyncSnapshot } from '../../shared/web/sourceSyncStatus.js';
import type { SetAsideEntry } from '../../shared/web/setAsideKinds.js';
import { signInRequestContext } from '../browser-session/signInProgress.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SourcesRequest = keyof ReturnType<typeof createSourcesIpc>;

export interface SourceOperations {
  retryRetention(operationId: string): Promise<'complete' | 'pending' | 'unavailable'>;
  statuses(): Promise<ConnectorState[]>;
  whatsappHistory(): Promise<WhatsappHistory>;
  checkConnections(accountId?: string): void;
  retryRead(accountId: string): boolean;
  syncStatus(): Promise<SourceSyncSnapshot[]>;
  /** The set-aside list of 1 account, with no key (make-source-imports-resilient task 2.5). */
  setAside(accountId: string): SetAsideEntry[] | Promise<SetAsideEntry[]>;
  connect(
    id: string,
    options?: {
      backfillDays?: number;
      accountKey?: string;
      context?: 'personal' | 'work' | 'ambiguous';
    },
  ): Promise<ConnectorState>;
  cancel(id: string, options?: { accountId?: string }): ConnectorState;
  /** A missing retention choice never deletes; the retention rules refuse it. */
  disconnect(id: string, options?: { retention?: 'keep' | 'delete'; accountId?: string }): Promise<ConnectorState>;
  deleteRetained(id: string, options?: { accountId?: string }): Promise<ConnectorState>;
}

export function createSourcesIpc(ops: SourceOperations) {
  return {
    retrySourceRetention: (_e, operationId) => ops.retryRetention(operationId),
    getWhatsappHistory: () => ops.whatsappHistory(),
    listConnectorStatus: () => ops.statuses(),
    checkConnections: (_event, { accountId }) => ops.checkConnections(accountId),
    retrySourceRead: (_event, accountId) => ops.retryRead(accountId),
    listSourceSyncStatus: () => ops.syncStatus(),
    sourceSetAside: async (_e, accountId) => ops.setAside(accountId),
    connectConnector: (_e, id, options) => {
      if (!options?.browserSignInRequestId) return ops.connect(id, options);
      const { browserSignInRequestId, ...connectOptions } = options;
      return signInRequestContext.run(browserSignInRequestId, () => ops.connect(id, connectOptions));
    },
    cancelConnect: (_e, id, options) => ops.cancel(id, options),
    disconnectConnector: (_e, id, options) => ops.disconnect(id, options),
    deleteSourceData: (_e, id, options) => ops.deleteRetained(id, options),
  } satisfies DomainHandlers;
}
