/**
 * Gmail compose's real dependencies (add-gmail-compose task 5.4): the one
 * GmailComposeService main runs, built on the Google credential, gog's writer,
 * the sync scheduler and Brief's verified Gmail attachment copies, and the
 * account facts its IPC requests fence on (src/main/ipc/gmailCompose.ts).
 * composeMain builds it once; before-quit first asks the window to close its
 * composers (`quitGate`, R76), then awaits `service.stop()` before the
 * database closes.
 */
import { accessSync, closeSync, constants, fstatSync, openSync, statSync } from 'node:fs';
import { BrowserWindow } from 'electron';
import type { Db } from '../db/index.js';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../db/source/sourceAccounts.js';
import { retentionConflict } from '../db/source/sourceRetentionOperations.js';
import { ComposeError, GmailComposeService } from './gmailCompose.js';
import { createComposeQuitGate, type ComposeQuitGate } from './composeQuit.js';
import { composeEndWatcher, type GmailComposeOperations } from './ipc/gmailCompose.js';
import { sendToWindows } from './ipc/events.js';
import { buildGmailWriter, googleConnection } from './sources/google/group.js';
import type { RunSlots } from './sources/runSlots.js';
import { resolveSourceFile, type FileSource } from './storage/sourceFileResolution.js';
import { SOURCE_SYNC_LANE, type SourceSyncScheduler } from './sourceSyncScheduler.js';
import { describeSyncError } from './sourceSyncErrors.js';
import { holdGmailReads } from '../shared/node/gmailReadHold.js';

export interface GmailComposeRuntimeDeps {
  db: () => Db | undefined;
  /** Main's run slots: Enable sending holds Google's sign-in slot, so Settings' Cancel and quit abort its consent. */
  runs: RunSlots;
  scheduler: () => SourceSyncScheduler | null;
  /** The execution key a source's scheduled checks run under (sourceControl.scheduledKey). */
  scheduledKey: (source: 'gmail', accountId: string) => string;
  statusChanged: () => void;
  /** Main's file chooser: files only, several at once; [] when cancelled. */
  pickFiles: () => Promise<string[]>;
  /** Where a source's verified copies live (`<userData>/source-files/<source>`), as the file actions use it. */
  filesRoot: (source: FileSource) => string;
  /** Whether the main window has opened: before it, nothing could hold a composer, so a quit asks no window. */
  windowOpened: () => boolean;
  /** Starts the quit again (`app.quit()`), after Leave anyway. */
  quit: () => void;
  /** D10: sends a Gmail read hold to the backfill worker (`BackfillClient.holdGmailReads`); forks nothing. */
  holdWorkerReads: (accountId: string, untilMs: number) => void;
}

/**
 * The size of a file the user picked, read now. Throws for a file that is
 * missing, unreadable, a directory or anything but a regular file.
 */
export function readableFileSize(path: string): number {
  if (process.platform === 'win32') {
    const fd = openSync(path, 'r');
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error('not-a-file');
      return info.size;
    } finally {
      closeSync(fd);
    }
  }
  accessSync(path, constants.R_OK);
  const info = statSync(path);
  if (!info.isFile()) throw new Error('not-a-file');
  return info.size;
}

export function createGmailCompose(deps: GmailComposeRuntimeDeps): {
  service: GmailComposeService;
  operations: GmailComposeOperations;
  quitGate: ComposeQuitGate;
} {
  const need = (): Db => deps.db() ?? fail();
  const fail = (): never => {
    throw new ComposeError('helper-unavailable');
  };
  /** The Google account (its address) behind a Gmail source account, or undefined for any other account. */
  const gmailKey = (accountId: string): string | undefined => {
    try {
      const account = getSourceAccount(need(), accountId);
      return account.source === 'gmail' ? account.account_key : undefined;
    } catch {
      return undefined;
    }
  };
  const generation = (accountId: string): number | undefined => {
    const db = deps.db();
    if (!db) return undefined;
    try {
      const connection = getSourceConnection(db, accountId);
      return phaseHidden(connection.phase) ? undefined : connection.generation;
    } catch {
      return undefined;
    }
  };
  /** R20/R24: allowed to send exactly when the credential holds Gmail read and Gmail sending. */
  const canSend = (accountId: string): boolean => {
    const key = gmailKey(accountId);
    if (key === undefined) return false;
    const granted = googleConnection().granted(key);
    return granted.has('gmail') && granted.has('gmailCompose');
  };
  const endings = composeEndWatcher(sendToWindows);
  const service = new GmailComposeService({
    db: need,
    canSend,
    writerFor: (accountId, signal) => {
      const key = gmailKey(accountId);
      return key !== undefined && canSend(accountId) ? buildGmailWriter(key, signal) : null;
    },
    accountAddress: gmailKey,
    generation,
    // A sent message reaches Brief's Sent view at the account's next check: ask for it now.
    requestCheck: (accountId) => {
      try {
        const at = generation(accountId);
        if (at === undefined) return;
        deps.scheduler()?.request({
          accountId,
          executionKey: deps.scheduledKey('gmail', accountId),
          lane: SOURCE_SYNC_LANE.gmail,
          generation: at,
          priority: 'manual',
        });
      } catch (error) {
        console.warn(`[compose] check after send not requested: ${describeSyncError(error)}`);
      }
    },
    send: endings.send,
    pickFiles: deps.pickFiles,
    fileSize: readableFileSize,
    // Brief's verified, named copy, through the owner Reveal and Save a copy use (R34).
    attachmentCopyPath: async (attachmentId) => {
      try {
        const file = await resolveSourceFile(need(), deps.filesRoot, attachmentId);
        return file?.source === 'gmail' && file.current() ? file.path : undefined;
      } catch (error) {
        console.warn(`[compose] attachment copy unavailable: ${describeSyncError(error)}`);
        return undefined;
      }
    },
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    // D10: the worker's registry first, then main's own (in-process backfill, main-side reads): a lift in main wakes
    // the scheduler at once, and the worker must already have the lift when the run it starts arrives.
    holdReads: (accountId, untilMs) => {
      try {
        deps.holdWorkerReads(accountId, untilMs);
      } catch (error) {
        console.warn(`[compose] read hold not sent to the worker: ${describeSyncError(error)}`);
      }
      holdGmailReads(accountId, untilMs);
    },
  });
  // R76: before-quit asks the window's compose guard to close every composer first (src/main/composeQuit.ts).
  const quitGate = createComposeQuitGate({
    ask: () => {
      if (!deps.windowOpened() || BrowserWindow.getAllWindows().every((window) => window.isDestroyed())) return false;
      sendToWindows('onComposeQuit');
      return true;
    },
    quit: deps.quit,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  });
  const operations: GmailComposeOperations = {
    service,
    generation,
    gmailKey,
    runs: deps.runs,
    signInPending: () => googleConnection().signInPending(),
    // Enable sending: one consent for the account's every service (Grant access to all), refused for an account
    // whose data is being kept or deleted, as sign-in refuses it.
    ensureScope: (key, scope, signal) =>
      googleConnection().ensureScope(key, scope, signal, (candidate) => {
        const db = deps.db();
        return !!db && (candidate === null || !retentionConflict(db, 'gmail', undefined, candidate));
      }),
    statusChanged: deps.statusChanged,
    ended: endings.ended,
    quitAnswer: (answer) => quitGate.answer(answer),
  };
  return { service, operations, quitGate };
}
