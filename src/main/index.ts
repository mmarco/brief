/** Brief's process lifecycle: single-instance lock, ordered boot, window and quit. */
// MUST stay the first import: devBoot applies forwarded env before other modules evaluate.
import './devBoot.js';
// --brief-smoke loads the native bindings and exits before the lock, a window or the profile.
import './smokeBoot.js';
import { app, dialog, ipcMain, powerMonitor, session } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { open as openDb } from '../db/index.js';
import { SOURCE_KINDS } from '../source/contract.js';
import { composeMain } from './runtime.js';
import { registerAll } from './ipc/registry.js';
import {
  isDevBuild,
  isDevBundle,
  prefsPath,
  phoneRegion,
  dbPath,
  connectorStateDir,
  storageCompactMinBytes,
} from './env.js';
import { BootInterrupted, compactAtBoot, readCompactionMemory } from './storage/storageMaintenance.js';
import { reportBootFailure } from './bootFailure.js';
import { assertDevProfileName } from './devProfileName.js';
import { removeLegacyDerivedFiles } from './legacyFiles.js';
import { openProfileDb } from './freshProfile.js';
import { nativeAppleBoot } from './platform/capabilities';
import { evaluateBootFda } from './fda.js';
import { imessageChatDbPath } from './sources/imessage/module.js';
import { createMainWindowLifecycle, createUpdatingWindow, ipcSenderCheck } from './window.js';
import { installMediaProtocol } from './media/sourceMediaProtocol.js';
import { describeSyncError } from './sourceSyncErrors.js';
import { quitSteps, runQuitSequence } from './quitSequence.js';
import { installLiveTestGuard } from './liveTestGuard.js';

// The live test send guard reads its allowlist once, before any send owner exists (add-personal-test-profiles D12).
// A build without development switches gets a guard that reads nothing and allows every send.
installLiveTestGuard({ userData: app.getPath('userData'), env: process.env });

const isDev = isDevBuild();
const senderCheck = ipcSenderCheck(isDev);
const runtime = composeMain({
  app,
  senderCheck,
  paths: {
    userData: app.getPath('userData'),
    db: dbPath,
    prefs: prefsPath,
    connectorState: connectorStateDir,
  },
  env: { isDev, phoneRegion },
  forks: {
    readerWorker: join(__dirname, 'reader-worker.js'),
    retrievalWorker: join(__dirname, 'retrieval-worker.js'),
    mediaWorker: join(__dirname, 'media-worker.js'),
  },
});

const mainWindow = createMainWindowLifecycle(isDev, runtime.lifecycle.quitSettled, process.platform, runtime.launch);

async function bootstrap(): Promise<void> {
  // The dev bundle's app.isPackaged is TRUE (renamed executable); a dev build that is packaged is Brief-Dev.app.
  assertDevProfileName({
    devBundle: isDevBundle(isDev),
    appName: app.getName(),
    explicitUserData: app.commandLine.hasSwitch('user-data-dir'),
  });
  // userData defaults to ~/Library/Application Support/Brief on macOS.
  const userDataDir = app.getPath('userData');
  if (!existsSync(userDataDir)) mkdirSync(userDataDir, { recursive: true });

  // Fresh-profile defaults (simplify-ai-provider-settings D7): freshness is read before the open creates brief.db, and
  // the defaults are written after the migrations, before priority matching starts below.
  runtime.setDb(openProfileDb({ prefsFile: prefsPath(), dbFile: dbPath() }, (path) => openDb(path)));
  runtime.profile.pauseInterruptedChatReadJobs();
  // Storage maintenance (src/main/storage/storageMaintenance.ts): a profile an older
  // build created is compacted once, in the backfill worker, behind the
  // updating window. It runs HERE, before the reader, the embedding boot, the
  // retrieval worker and the Contact projection: the rewrite needs every
  // other connection idle. Any failure is a log line and boot continues.
  const open = runtime.db();
  if (!open) throw new Error('DB not open');
  const storageMemoryPath = join(userDataDir, 'storage-maintenance.json');
  const compaction = await compactAtBoot({
    facts: () => runtime.profile.storageFacts(open),
    estimate: () => runtime.profile.estimatedReclaimableBytes(open),
    freeDiskBytes: async () => {
      const disk = await statfs(userDataDir);
      return disk.bavail * disk.bsize;
    },
    minBytes: storageCompactMinBytes,
    memory: () => {
      try {
        return readCompactionMemory(readFileSync(storageMemoryPath, 'utf8'));
      } catch {
        return null;
      }
    },
    remember: (memory) => {
      try {
        if (memory === null) rmSync(storageMemoryPath, { force: true });
        else writeFileSync(storageMemoryPath, JSON.stringify(memory));
      } catch {
        /* a lost memory means one more attempt next launch */
      }
    },
    inProcess: () => process.env.BRIEF_BACKFILL_IN_PROCESS === '1',
    now: Date.now,
    abandon: () => runtime.backfill.forked()?.dispose() ?? Promise.resolve(),
    maintain: (options) => runtime.backfill.client().maintainStorage(options),
    showWindow: () => createUpdatingWindow(isDev),
    quitting: runtime.lifecycle.quitStarted,
    log: (line) => console.log(line),
  });
  // Quit arrived during the rewrite: the worker is gone and the database is
  // closing. Nothing below may start, and no main window may open.
  if (compaction === 'interrupted' || runtime.lifecycle.quitStarted()) throw new BootInterrupted();
  // Complete durable local file publication/cleanup before any chooser or source run can race it.
  if (runtime.profile.hasDraftFileWork())
    await runtime.backfill
      .client()
      .chatDraftFiles({ action: 'recover' }, join(userDataDir, 'chat-draft-files'))
      .catch(() => {
        console.error('[chat-files] recovery unavailable; local file actions can report failure');
      });
  // Forks on the window's first Content or Contacts read, once migrations have run.
  runtime.reader.create();
  // Files only retired code wrote (content-md, legacy cursors): gone once the
  // profile is at 035, retried at every launch until the deletion succeeds.
  removeLegacyDerivedFiles(userDataDir);
  // Boot-time FDA evaluation. Always probes (cheap) so the
  // permissions.full_disk_access flag stays honest even when the user
  // revoked OS access between Brief launches. Returns a non-null
  // banner only when the user explicitly clicked "Restart Brief" in
  // the FDA explainer (fda_check_pending was set).
  // A failed local-model check must not discard stored vectors; only an
  // explicitly disabled preference deactivates semantic search at boot.
  await runtime.embeddings.boot();
  runtime.retrieval.create();
  runtime.projection.start();
  // Automatic Group suggestions (refresh-people-and-suggest-groups D5): off unless the user enabled them; a run left
  // without a completion by the last session becomes Interrupted here.
  runtime.groupSuggestions.start();
  // Priority matching (add-inbox-priorities D2, D3): mirrors whether it is on into the profile, then starts. It sends
  // nothing unless an LLM API key is saved in Settings and its switch is on. The start never rejects.
  void runtime.priorities.start();

  nativeAppleBoot(process.platform, () => runtime.setBootBanner(evaluateBootFda(prefsPath(), imessageChatDbPath())));

  // The embedding model is restored above. Lexical search remains available
  // when local model verification fails.

  // Stage 2 (§4.4): an answer still marked `streaming` belongs to a run that
  // ended with the app. Swept before the first window opens, so no chat shows
  // a stream that nothing is writing; the message keeps its partial text and
  // offers Regenerate.
  runtime.profile.sweepChatsAtBoot();
  runtime.browserVerification.start();

  // Backfill does NOT run here. See startBackfillAfterWindow() — bootstrap
  // must only do work the first paint depends on.
}

/**
 * Drive every connector, off the pre-window path.
 *
 * WHY NOT IN bootstrap(): `bootstrap()` is awaited before `createWindow()`,
 * so anything inside it delays the first paint. That was survivable while
 * connectors wrote a 255-char snippet per row. It stopped being survivable
 * in Inc 13: a cold index now means gunzip+protobuf for every note, MIME
 * parsing for every mail, turndown over every body, one file write per row
 * and one FTS insert per row. On a fresh profile that exceeded 30 s — long
 * enough that Playwright's `firstWindow` timed out, which is how it was
 * found, and long enough that a real first launch showed no window at all.
 *
 * Moving the work into a utilityProcess (Inc 13) took it off the main
 * THREAD but not off the boot path, because bootstrap still awaited the
 * worker. This is the other half of that fix.
 *
 * SEQUENTIAL, not concurrent. The two halves must not overlap: the worker
 * serves both from ONE better-sqlite3 connection, and `upsertBatch` opens
 * `BEGIN IMMEDIATE` — two interleaved batches on one connection would throw
 * "cannot start a transaction within a transaction". Awaiting the local
 * connectors before Gmail preserves the ordering bootstrap used to give.
 */
async function startBackfillAfterWindow(): Promise<void> {
  // A Chrome that a Brief which did not quit cleanly left on the Brief-owned profile ends before any use (D4).
  await runtime.browserSession
    .stopOrphan()
    .catch((error: unknown) => console.warn('[boot] earlier Chrome check failed:', describeSyncError(error)));
  // Deletions a previous launch accepted finish before anything acquires.
  await runtime.sources.control.replayRetention();
  // Accounts connected before the browser session sign in again, before anything acquires (D9 step 2).
  await runtime
    .browserUpgrade()
    .catch((error: unknown) => console.warn('[boot] browser session upgrade failed:', describeSyncError(error)));
  const firstPassStart = performance.now();
  const firstPass = runtime.browserVerification.browserReady().then(() => {
    if (isDev) console.log('[connections] startup hold ms', Math.round(performance.now() - firstPassStart));
  });
  // The earlier local Apple data goes after Settings showed the upgrade notice (D9 step 5); boot never waits for it.
  void runtime
    .appleLocalRemoval()
    .catch((error: unknown) => console.warn('[boot] Apple upgrade removal paused:', describeSyncError(error)));
  // Delete from Brief jobs a previous launch accepted resume before anything acquires; a pending one never blocks boot.
  await runtime.sources.control
    .replayRecordPurges()
    .catch((error: unknown) => console.warn('[boot] Delete from Brief replay failed:', describeSyncError(error)));
  // The bounded upgrade of existing data (retain-deleted-source-records) runs beside acquisition, one worker page at
  // a time, and resumes at the next launch if this one stops; boot never waits for it.
  void runtime.sources.control
    .upgradeSourceVersions()
    .then(
      (status) =>
        status &&
        console.log(
          `[upgrade] retained versions complete: ${status.examined} items examined, ${status.skipped} skipped`,
        ),
    )
    .catch((error: unknown) => console.warn('[upgrade] retained versions paused:', describeSyncError(error)));
  await firstPass;
  if (runtime.lifecycle.quitStarted()) return;
  void runtime.media.pipeline.init().catch(() => console.warn('[media] preview cache unavailable'));
  await runtime.profile.recoverFileRelocations();
  for (const kind of SOURCE_KINDS)
    await runtime.sources.modules[kind]
      .afterReplay?.()
      .catch((error: unknown) => console.warn(`[boot] ${kind} housekeeping failed:`, describeSyncError(error)));
  runtime.sources.prepareScheduler();
  try {
    await runtime.sources.runRealBackfill(runtime.lifecycle.bootSources());
  } catch (err) {
    console.error('[boot] connector backfill failed:', err);
  }
  // Modules that resume on their own (the Google sources). None awaits another:
  // Gmail's first import can run for hours.
  const resumed = SOURCE_KINDS.filter((kind) => runtime.sources.modules[kind].boot === 'detached').map((kind) =>
    runtime.sources.modules[kind]
      .resume?.(runtime.lifecycle.bootSources())
      .catch((error: unknown) => console.error(`[boot] ${kind} resume failed:`, describeSyncError(error))),
  );
  void runtime.sources.teamsSource
    .resume()
    .catch((error: unknown) => console.error('[boot] Teams resume failed:', describeSyncError(error)));
  runtime.scheduler.start();
  // An account that shows "Brief needs an update" is checked again after the start and on a slow timer (D7).
  runtime.browserUpdateCheck.start();
  await Promise.all(resumed);
}

/**
 * One Brief process per profile folder. Boot deletes and rewrites files that
 * another process on the same userData may still be writing:
 * settleSemanticSearchAtBoot removes model files that look half-downloaded,
 * pruneOrphans removes Markdown files no row references yet, and the corpus
 * converter rewrites the corpus. The dev launcher's `open -n` starts a new
 * process on every run, so without the lock a second launch during a model
 * download or an import deletes the first process's files.
 *
 * Probed on Electron 44.3.0 (2026-09-13): the lock is per --user-data-dir, so
 * e2e specs, each with its own profile, are unaffected; a launch that loses it
 * exits 0; and app.relaunch() gets the lock, because the relaunched process
 * starts only after this one has exited.
 *
 * The cost, accepted 2026-09-13: Chromium's process singleton gives this
 * process about 20 s to answer a second launch. If this main thread is busy
 * that long (an upgrade migration, a Clear index of a large corpus,
 * BRIEF_BACKFILL_IN_PROCESS=1), the second launch SIGKILLs this process and
 * takes the profile, the same outcome as a crash. Only a command-line launch
 * (`npm run dev`, `open -n`) gets there; the Dock and Finder activate the
 * running app instead. Probed the same day: a 35 s busy loop died at 20 s.
 */
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) {
  console.log('[boot] another Brief process has this profile open; quitting so it keeps it');
  app.quit();
} else {
  // Registered before boot, so a second launch during bootstrap is heard (and
  // answered with nothing: the first window is on its way).
  app.on('second-instance', () => {
    if (!runtime.lifecycle.firstWindowCreated()) return;
    if (!runtime.lifecycle.quitStarted()) mainWindow.show();
  });
}

void app.whenReady().then(async () => {
  // the body catches its own failures
  if (!primaryInstance) return;
  try {
    await bootstrap();
    // Do not initialize a decoder session before the profile compatibility gate.
    installMediaProtocol(
      session.defaultSession,
      runtime.media.content,
      senderCheck,
      runtime.media.drivePreview,
      runtime.media.emailImages,
      runtime.media.emojiImages,
    );
    // Emoji files that no row names: a staging leftover, or a file of a deleted account (D7).
    void runtime.media.sweepEmoji().catch(() => console.warn('[slack-emoji] sweep-failed'));
    // An interrupted email image download leaves only a staging file (native-email-rendering D8).
    runtime.media.emailImages.cleanupStaging();
    // Capture eligibility before the window can Connect a source. Slow cleanup
    // or conversion must not schedule a second import of a newly connected source.
    runtime.lifecycle.captureBootSources();
    // A request that arrives after the quit started is not run: the database closes (registerAll).
    runtime.registerIpc((handlers) =>
      registerAll(ipcMain, handlers, senderCheck, undefined, undefined, runtime.lifecycle.quitStarted),
    );
    mainWindow.open();
    runtime.lifecycle.windowCreated();
    runtime.storage.start();
  } catch (err) {
    // Quit during the launch compaction: Brief is already on its way out.
    if (err instanceof BootInterrupted) return;
    // A process that failed to boot still holds the single-instance lock and
    // has no window, so every later launch would hand over to it and exit.
    // Say why and quit, so the next launch starts clean.
    reportBootFailure(err, {
      showErrorBox: (title, content) => dialog.showErrorBox(title, content),
      exit: (code) => app.exit(code),
      log: console.error,
    });
    return;
  }
  // Ingest starts AFTER the window exists. Inc 12 established this for Gmail
  // ("it hits the network, so it must never sit inside bootstrap() where it
  // would freeze launch"); Inc 13 extends it to the local connectors, which
  // became far more expensive when they started decoding real bodies.
  void startBackfillAfterWindow().catch((err: unknown) => {
    reportBootFailure(err, {
      showErrorBox: (title, content) => dialog.showErrorBox(title, content),
      exit: (code) => app.exit(code),
      log: console.error,
    });
  });
  powerMonitor.on('suspend', () => {
    runtime.storage.stop();
    runtime.scheduler.stop();
    runtime.scheduler.abortScheduled();
  });
  powerMonitor.on('resume', () => {
    runtime.browserVerification.wake();
    runtime.scheduler.start();
    runtime.storage.start();
  });

  app.on('activate', () => {
    if (!runtime.lifecycle.quitStarted()) mainWindow.show();
  });
});

// Subscribe throughout boot to suppress Electron's default last-window quit.
// The updating window is disposable; only closing the main UI should quit.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && runtime.lifecycle.firstWindowCreated()) app.quit();
});

/**
 * A signal quits as the menu's Quit does, so the quit sequence stops the Brief-owned Chrome. A second signal, or a quit
 * that is not done in 30 s, ends Chrome at once and exits. The exit of main always ends Chrome at once.
 */
const QUIT_SIGNAL_BOUND_MS = 30_000;
let quitSignalled = false;
for (const name of ['SIGTERM', 'SIGINT'] as const)
  process.on(name, () => {
    if (quitSignalled) {
      runtime.browserSession.killNow();
      app.exit(0);
      return;
    }
    quitSignalled = true;
    console.log(`[quit] ${name}`);
    setTimeout(() => {
      runtime.browserSession.killNow();
      app.exit(0);
    }, QUIT_SIGNAL_BOUND_MS).unref();
    app.quit();
  });
process.on('exit', () => runtime.browserSession.killNow());

app.on('before-quit', (event) => {
  if (runtime.lifecycle.quitSettled()) return;
  event.preventDefault();
  if (runtime.lifecycle.quitStarted()) return;
  // R76: open composers save first. The window closes them and answers; a failed save cancels this quit for the leave
  // prompt (Leave anyway quits again). No window, or no answer within 5 s, and the quit goes on.
  runtime.compose.beforeQuit(beginQuit);
});

/** The quit itself, once open composers had their save (runtime.compose.beforeQuit). */
function beginQuit(): void {
  if (runtime.lifecycle.quitStarted()) return;
  runtime.lifecycle.startQuit();
  runtime.browserVerification.stop();
  const mediaStopped = runtime.media.content.stop();
  runtime.media.drivePreview.stop();
  // Cancellation is best effort; nothing it throws may keep Brief from quitting.
  let settle: Promise<void> = Promise.resolve();
  let composeStopped: Promise<void> = Promise.resolve();
  // Killed now (a query or embedding batch has nothing to commit), but the
  // database closes only once the child has exited (quitSteps).
  let retrievalStopped: Promise<void> = Promise.resolve();
  // The search model's runtime, only when Brief spawned it; the user's own Ollama is never signalled (D4).
  let embeddingRuntimeStopped: Promise<void> = Promise.resolve();
  let readerStopped: Promise<void> = Promise.resolve();
  let groupSuggestionsStopped: Promise<void> = Promise.resolve();
  let prioritiesStopped: Promise<void> = Promise.resolve();
  try {
    // A pending mail Send drains first (REV-32): it dispatches once and its result is
    // awaited up to QUIT_SEND_SETTLE_MS; then saves in flight finish. The quit's compose step waits for it, under its
    // own bound (runtime.compose.quitBoundMs), before settle and before the database closes.
    composeStopped = runtime.compose.stop().catch(() => undefined);
    runtime.storage.stop();
    runtime.scheduler.stop();
    runtime.scheduler.abortScheduled();
    runtime.browserUpdateCheck.stop();
    runtime.projection.stop();
    // The active Group suggestion request is aborted and recorded Interrupted, before the reader stops.
    groupSuggestionsStopped = runtime.groupSuggestions.stop().catch(() => undefined);
    // The priority matcher's request is aborted; stored answers stay and the rest is asked after the next start.
    prioritiesStopped = runtime.priorities.stop().catch(() => undefined);
    retrievalStopped = runtime.retrieval.stop();
    embeddingRuntimeStopped = runtime.embeddings.stop().catch(() => undefined);
    readerStopped = runtime.reader.stop();
    // Every source run, whatever its source: aborting cancels its worker
    // requests (which kills and reaps imsg); committed pages stay.
    runtime.sources.runs.abortAll();
    runtime.sources.teamsSource.stop();
    settle = Promise.all([
      ...runtime.sources.scheduledSettlements.values(),
      runtime.sources.runs.settleAll(),
      ...SOURCE_KINDS.map((kind) => runtime.sources.modules[kind].stop?.().catch(() => undefined)),
    ]).then(() => undefined);
  } catch (error) {
    console.warn('[quit] cancel failed', describeSyncError(error));
  }
  void runQuitSequence(
    quitSteps({
      // Its own bound: a pending Send's countdown and dispatch outlast the step bound (REV-32).
      compose: () => composeStopped,
      composeBoundMs: runtime.compose.quitBoundMs,
      settle: () => settle,
      dispose: [
        () => mediaStopped,
        () => runtime.backfill.forked()?.dispose(),
        () => retrievalStopped,
        () => embeddingRuntimeStopped,
        () => groupSuggestionsStopped,
        () => prioritiesStopped,
        () => readerStopped,
        // After the source runs settled: the one Chrome stops only when a use started it.
        () => runtime.browserSession.shutdown(),
      ],
      launchLocation: () => runtime.launch.recorder.drain(),
      close: () => {
        try {
          runtime.db()?.close();
        } finally {
          runtime.setDb(undefined);
        }
      },
    }),
    () => {
      runtime.lifecycle.settleQuit();
      app.quit();
    },
    (stage, error) => console.warn(`[quit] ${stage} failed`, describeSyncError(error)),
  );
}
