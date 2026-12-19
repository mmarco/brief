import type { BrandSource } from './sourceBrands';
import type { ImportProgressView } from './importProgress';

/** Every source kind can have a sync snapshot (one-owner-for-sync-lanes). */
export type SyncSource = BrandSource;
export type SyncDisplayStatus =
  | 'idle'
  | 'queued'
  | 'checking'
  | 'waiting-to-retry'
  | 'permission-required'
  | 'reconnect-required'
  | 'unavailable'
  | 'disconnected';

/** Metadata only: no record titles, bodies, addresses or credentials cross IPC. */
export interface SourceSyncSnapshot {
  connection?: ConnectionEvidence;
  accountId: string;
  source: SyncSource;
  label: string | null;
  enabled: boolean;
  status: SyncDisplayStatus;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  nextEligibleAt: number | null;
  errorCode: string | null;
  filePending: number;
  fileFailed: number;
  projectionPending: number;
  projectionFailed: number;
  /** What the account's import has done so far, while one lives (show-import-progress D3). In memory only. */
  progress?: ImportProgressView;
  /** Epoch ms of the oldest record held inside the account's import window; absent without a window or a record in it. */
  oldestInWindow?: number;
  /** A queued operation waits behind another source's on the same queue (Apple's shared local queue). */
  waitingBehind?: SyncSource;
}

/** Opaque per-session identity. A login alone says nothing about a sibling service. */
export interface ConnectionEvidence {
  groupId: string;
  generation: string;
  phase:
    | 'checking'
    | 'verified'
    | 'waiting'
    | 'offline'
    | 'sign-in-needed'
    | 'permission-denied'
    | 'needs-update'
    | 'unavailable';
  verifiedAt: number | null;
  retryAt: number | null;
  waitReason?: 'busy';
  access: 'pending' | 'available' | 'denied' | 'unavailable';
}
