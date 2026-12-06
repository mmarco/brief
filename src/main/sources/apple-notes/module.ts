/**
 * Apple Notes on source storage (master increment 5): Connect, Cancel, boot
 * resume, the scheduled check and the journaled keep/delete Disconnect, moved
 * out of src/main/index.ts (task 11.4). The worker opens NoteStore read-only;
 * an old FDA grant or a legacy row never activates this path.
 */
import { app, shell } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defaultNoteStorePath } from '../../../connectors/apple-notes/permission.js';
import {
  advanceAppleNotesControl,
  appleNotesAccounts,
  appleNotesControlGeneration,
} from '../../../db/apple/appleNotes.js';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts.js';
import { resumeEnabledAppleAccounts } from '../../appleRetentionResume.js';
import { devFixtures } from '../../devFixturePort.js';
import { prefsPath } from '../../env.js';
import { updatePrefs } from '../../prefs-store.js';
import { storeExecutionKey } from '../../sourceSyncCoordinator.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { runScheduledCheck, type SourceContext } from '../context.js';
import { retainedAccountRows } from '../retainedAccounts.js';
import type { SourceModule } from '../module.js';
import { STORE_IMPORT_CANCELLED, failureRow } from './status.js';

/** The NoteStore the worker opens: the dev-only fixture file, an override, or the user's own. */
export function prepareAppleNotesPath(): string {
  const fixtures = devFixtures();
  if (!fixtures?.appleNotesOn()) return process.env.BRIEF_NOTESTORE_PATH ?? defaultNoteStorePath(homedir());
  return fixtures.appleNotesStore(join(app.getPath('userData'), 'fixtures', 'apple-notes'));
}

/** The NoteStore the Full Disk Access probe reads. */
export function fdaProbePath(): string {
  return devFixtures()?.appleNotesOn() ? prepareAppleNotesPath() : defaultNoteStorePath(homedir());
}

/** One scheduled check covers every account of the store, under the store's one execution key (shared with the coordinator). */
const STORE_CHECKS = storeExecutionKey('apple-notes');

export function createAppleNotesSource(ctx: SourceContext) {
  const { runs, setStatus } = ctx;
  const accounts = () => (ctx.db ? appleNotesAccounts(ctx.db) : []);
  const anyEnabled = (): boolean => accounts().some((a) => getSourceConnection(ctx.db!, a.id).enabled);

  async function runBackfill(activate: boolean, isCurrent?: () => boolean): Promise<void> {
    {
      const joined = runs.running('apple-notes');
      if (joined) await joined;
    }
    if (isCurrent && !isCurrent()) throw new Error('source-disconnected');
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const abort = new AbortController();
    runs.hold('apple-notes', abort);
    const run = runs.track(
      'apple-notes',
      (async () => {
        const controlGeneration = activate ? advanceAppleNotesControl(db) : appleNotesControlGeneration(db);
        const noteStorePath = prepareAppleNotesPath();
        abort.signal.throwIfAborted();
        await ctx.backfill(
          { kind: 'apple-notes', noteStorePath, sourceModel: { activate, controlGeneration } },
          abort.signal,
        );
        abort.signal.throwIfAborted();
        setStatus('apple-notes', 'connected');
      })(),
    );
    try {
      await run;
    } finally {
      runs.drop('apple-notes', abort);
    }
  }

  const module: SourceModule = {
    kind: 'apple-notes',
    boot: 'planned',
    scheduledKey: () => STORE_CHECKS,

    async connect(options) {
      const id = 'apple-notes';
      try {
        await runBackfill(true, options?.isCurrent);
        updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
        return setStatus(id, 'connected');
      } catch (err) {
        const row = failureRow(err, (err as Error).message);
        if (row.status === 'permission-denied') {
          updatePrefs(prefsPath(), { permissions: { full_disk_access: 'denied' } });
          // Open System Settings → Privacy & Security → Full Disk Access
          // so the user has one click to fix it.
          void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
        }
        return setStatus(id, row.status, row.message);
      }
    },

    /** A cancelled import leaves no enabled account for the scheduler to resume. */
    cancel() {
      const db = ctx.db;
      if (db) {
        advanceAppleNotesControl(db);
        for (const a of appleNotesAccounts(db))
          if (getSourceConnection(db, a.id).enabled) setSourceEnabled(db, a.id, false);
      }
      void ctx.stopScheduled(STORE_CHECKS);
      runs.abort('apple-notes');
      return setStatus('apple-notes', 'not-connected', STORE_IMPORT_CANCELLED);
    },

    /** Boot: only explicitly enabled accounts resume; a grant alone never activates the importer. */
    async resume() {
      if (!ctx.db) return;
      if (!anyEnabled()) {
        setStatus('apple-notes', 'not-connected');
        return;
      }
      try {
        await runBackfill(false);
      } catch (e) {
        const row = failureRow(e, String(e));
        setStatus('apple-notes', row.status, row.message);
      }
    },

    runScheduled(_accountId, _generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        const result = await ctx.backfill(
          {
            kind: 'apple-notes',
            noteStorePath: prepareAppleNotesPath(),
            // Only a scheduled check may skip a store unchanged since the last complete walk began (D3).
            sourceModel: {
              activate: false,
              controlGeneration: appleNotesControlGeneration(db),
              skipWhenUnchanged: true,
            },
          },
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      });
    },

    retention: {
      async quiesce() {
        await ctx.stopScheduled(STORE_CHECKS);
        runs.abort('apple-notes');
        await runs.settle('apple-notes');
      },
      // Full Disk Access is shared with Mail and iMessage: forget Notes' claim on it only when no Notes account imports.
      release(_mode, replay) {
        if (!replay && !anyEnabled()) updatePrefs(prefsPath(), { permissions: { full_disk_access: 'unprompted' } });
      },
      async cleanupFiles() {
        /* Notes keeps no private copies. */
      },
      // The accounts not named keep importing.
      afterDisconnect() {
        if (ctx.db)
          resumeEnabledAppleAccounts(
            ctx.db,
            'apple-notes',
            () => runBackfill(false),
            (error) => {
              const row = failureRow(error, String(error));
              setStatus('apple-notes', row.status, row.message);
            },
          );
      },
    },
    statusExtras: (facts) =>
      ctx.db
        ? {
            retainedAccounts: retainedAccountRows(
              ctx.db,
              appleNotesAccounts(ctx.db).map((a) => ({ id: a.id, label: a.native_key })),
              facts,
            ),
          }
        : {},
  };

  return { module };
}
