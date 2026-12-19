import { connectedTabs } from './browser-session/featureTabs';
/**
 * MainRuntime owns the mutable services shared by main's IPC, source, media and
 * worker modules. index.ts owns process lifecycle and the order of boot and
 * quit; it gives this runtime the profile paths and launch environment once.
 */
import { gmailReadsHeld, holdGmailReads, onGmailReadsLifted } from '../shared/node/gmailReadHold.js';
import { pauseInterruptedChatReadJobs } from '../db/chat/chatReadJobs';
import { hasDraftFileWork } from '../db/chat/chatDraftFiles';
import type { SourceFileJob } from './storage/sourceFileStore.js';
import { recoverFileRelocations } from './storage/sourceFileNaming.js';
import { gmailFileJobs } from './storage/gmailFileStore.js';
import { outlookMailFileJobs } from './storage/outlookMailFileStore.js';
import { appleMailFileJobs } from './storage/appleMailFileStore.js';
import { imessageFileJobs } from './storage/imessageFileStore.js';
import { whatsappFileJobs } from './storage/whatsappFileStore.js';

import { BrowserWindow, dialog, net, protocol, safeStorage, session, shell, type App } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RetrievalClient } from './workers/retrieval-client.js';
import { ReaderClient } from './workers/reader-client.js';
import { ReaderLanes } from './workers/readerLanes.js';
import type { ReaderPort } from './workers/reader-protocol.js';
import type { ReadLane } from '../shared/web/ipc/readIntent.js';
import { currentReadLane } from './ipc/readContext.js';
import { activateRagModel } from '../db/rag/model.js';
import { SourceEmbeddingController } from './sourceEmbeddingController.js';
import { LocalEmbedding } from './localEmbedding.js';
import { ModelAcquisition } from './modelAcquisition.js';
import { createMainEmbeddingRuntime, resolveOllamaRuntimePlan } from './embeddingRuntimeHost.js';
import { DEFAULT_EMBEDDING_MODEL } from '../shared/web/embeddingModels.js';
import { SourceSyncCoordinator } from './sourceSyncCoordinator';
import { SourceSyncScheduler, type SyncKey, type SyncRunResult, type SyncTrigger } from './sourceSyncScheduler';
import { installConversationImport } from './conversationImport';
import { sourceSyncPort, syncRunFailure } from './sourceSyncRuntime';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from './connectorStatusNotifier';
import { describeSyncError, safeSyncError } from './sourceSyncErrors';
import { enabledImessageAccounts } from '../db/imessage/imessageAccounts.js';
import { readPrefs, updatePrefs } from './prefs-store.js';
import { GroupSuggestionScheduler } from './contacts/groupSuggestionScheduler.js';
import { createPriorityRuntime, rankedRoutesOf, type PriorityRuntime } from './priorities/priorityRuntime.js';
import { priorityRowSummaryRoute } from './priorities/priorityRowSummaryRoute.js';
import { backgroundAskStep } from './askProviders.js';
import { createOllamaCatalogRetry, ollamaRetryActive } from './ollamaCatalogRetry.js';
import {
  cachedOllamaCatalog,
  newestOllamaModel,
  onOllamaDefaultsChange,
  readOllamaCatalog,
} from '../llm/ollamaModels.js';
import { generateRowSummaries } from '../ask/priorityRowSummaries.js';
import { resolveGroupSuggestionRoute } from '../ask/groupSuggestions.js';
import { DEFAULT_GROUP_SUGGESTION_SETTINGS } from '../shared/web/contactGroupSuggestions.js';
import { DEFAULT_LLM_SETTINGS } from '../shared/web/types.js';
import { bootConnectorPlan } from './bootConnectors.js';
import {
  getSourceAccount,
  getSourceConnection,
  hasEnabledOrRetainedSourceAccount,
  sourceAccountIds,
} from '../db/source/sourceAccounts.js';
import { createGoogleSources } from './sources/google/sources.js';
import { createImessageSource, imessageChatDbPath, imessageFixtureOn } from './sources/imessage/module.js';
import { setWhatsappWriteWaiting } from './workers/whatsappWork.js';
import { imessageSendContext } from './ipc/imessageSendContext.js';
import { createWhatsappSource } from './sources/whatsapp/module.js';
import type { WhatsappBrowserPort } from './sources/whatsapp/runtime.js';
import { browserFixtureModeOn } from './browser-session/fixtureMode.js';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins.js';
import { createSlackSource } from './sources/slack/module.js';
import type { SlackBrowserPort } from './sources/slack/runtime.js';
import { createOutlookMailSource } from './sources/microsoft/outlookMail.js';
import { teamsBrowserCapability } from './sources/microsoft/teamsAccess.js';
import { createTeamsSourceRuntime, type TeamsSourceRuntime } from './sources/microsoft/teamsSource.js';
import {
  outlookBrowserStarWriter,
  setMicrosoftBrowserPort,
  type MicrosoftBrowserPort,
} from './sources/microsoft/browserOutlook.js';
import { createObsidianSource, obsidianFixtureVault } from './sources/obsidian/module.js';
import { openInObsidian } from './sources/obsidian/openInObsidian.js';
import type { SourceContext } from './sources/context.js';
import type { SourceModule } from './sources/module.js';
import { PLANNED_BOOT_ORDER, buildSourceModules, isSourceKind } from './sources/registry.js';
import type { SourceKind } from '../source/contract.js';
import { createStorageRoutine, type StorageRoutine } from './storage/storageMaintenance.js';
import { createDevFixtures } from './devFixtures.js';
import { devFixtures, installDevFixtures } from './devFixturePort.js';
import { RunSlots } from './sources/runSlots.js';
import type { Handlers, SenderCheck } from './ipc/registry.js';
import { composeHandlers } from './ipc/compose.js';
import { createReactionWriterRegistry } from './reactions/reactionWriters.js';
import { sendToWindows } from './ipc/events.js';
import { createInboxLocalAnnouncer } from './ipc/inboxLocalAnnouncer.js';
import { MessageStarSync } from './stars/messageStarSync.js';
import { gmailStarSyncGranted, gmailStarWriter, type GmailStarDeps } from './stars/gmailStars.js';
import { outlookStarSyncGranted, outlookStarWriter, type OutlookStarDeps } from './stars/outlookStars.js';
import { repairInterruptedStars } from '../db/stars/messageStars.js';
import type { BootBanner } from './fda.js';
import { MediaPipeline } from './media/media-pipeline.js';
import { PdfViewer, registerPdfScheme } from './media/pdf-viewer.js';
import { readerMediaResourceRoot, pdfHostRoot, verifiedMediaHelpers } from './media/media-resources.js';
import { currentMediaRecord, currentMediaFile } from '../db/contentMedia.js';
import { CONTENT_MEDIA_SOURCES, type ContentMediaSource } from '../shared/web/contentMedia.js';
import { createContentMedia } from './media/contentMedia.js';
import { registerMediaScheme } from './media/sourceMediaProtocol.js';
import { registerDrivePreviewScheme } from './google/drivePreviewProtocol.js';
import { createEmailImages, type EmailImages } from './emailOriginal/emailImages.js';
import { registerEmailImageScheme } from './emailOriginal/emailImageProtocol.js';
import { createEmojiImages, registerEmojiScheme, type EmojiImages } from './media/emojiProtocol.js';
import { slackEmojiRoot, sweepSlackEmoji } from './storage/slackEmojiStore.js';
import { slackEmojiFiles } from '../db/slack/slackEmoji.js';
import { MediaClient } from './workers/media-client.js';
import { EMAIL_IMAGE_USER_AGENT } from './emailOriginal/imageFetch.js';
import { createDrivePreview } from './google/googleDrivePreview.js';
import { driveClientForAccount } from './google/googleDriveAccess.js';
import { ImportProgressStore } from './importProgressStore.js';
import { createSourceBackfill } from './sourceBackfill.js';
import { createSourceControl } from './sourceControl.js';
import { createEmailComposeApp } from './emailComposeApp.js';
import { createEmailComposeBindings } from './emailComposeBindings.js';
import { EmailMarkupService } from './emailCompose/markup.js';
import { QUIT_COMPOSE_BOUND_MS } from './emailCompose/send.js';
import { composeStatusEmitter } from './emailCompose/sendCheck.js';
import { createComposeQuitGate } from './composeQuit.js';
import { emailAccountFacts, emailAccountIds } from '../db/email-compose/accounts.js';
import { readEmailDraft } from '../db/email-compose/drafts.js';
import { SOURCE_SYNC_LANE } from './sourceSyncScheduler.js';
import { createEmailComposeCleanup } from './emailCompose/retention.js';
import type { Db } from '../db/index.js';
import { storageFacts, estimatedReclaimableBytes } from '../db/profileStorage.js';
import { sweepChatsAtBoot } from './ipc/chats.js';
import { setLaunchLocation } from '../db/launchLocation.js';
import { writeWithoutHolding } from '../db/writeRetry.js';
import { createReplyConfirmedMarker } from './ipc/inbox.js';
import { createLaunchLocationRecorder, resolveLaunchHref, type LaunchLocationRecorder } from './launchLocation.js';
import { initialRoute } from './setup.js';
import type { ConnectorState, ConnectorStatus } from '../shared/web/types.js';
import { identityCipher } from './tokenCipher.js';
import { createAskKeyStore, type AskKeyStore } from './askKeys.js';
import { createLlmapiLimiter } from '../llm/llmapiLimiter.js';
import { createProviderGate } from '../llm/matchingGate.js';
import { ASK_KEY_ENV_NAMES } from '../llm/askRoute.js';
import { readLlmapiDecisionModels } from '../llm/llmapiModels.js';
import { createOpenAiModels } from '../llm/openAiModels.js';
import { readOpenRouterStructuredModels } from '../llm/openRouterModels.js';
import { readOpenRouterDecisionModels } from '../llm/openRouterDecisionModels.js';
import type { AskModelList } from '../shared/web/askBackends.js';
import { decisionModelOf, type DecisionProviderId } from '../shared/web/decisionProviders.js';
import { createMainBrowserSession, type LazyBrowserSession } from './browser-session/index.js';
import { browserProfileDir } from './browser-session/profile.js';
import { dbSiteDataJournal } from './browser-session/siteData.js';
import { browserAccountUsable } from './browser-session/leases.js';
import { setAppleComposePort } from './sources/apple/icloudCompose.js';
import { releaseBrowserSession } from './browser-session/disconnect.js';
import { runBrowserSessionUpgrade, type UpgradeReport } from './browser-session/upgrade.js';
import { createUpgradeNotice, runAppleLocalRemoval } from './browser-session/appleUpgrade.js';
import { browserAccountOfRun, createBrowserRepair } from './browser-session/repairIpc.js';

import { createVerificationRuntime, type VerificationRuntime } from './browser-session/verificationRuntime.js';
import { verifyBrowserIdentity } from './browser-session/verificationRead.js';
import { systemClock } from './browser-session/clock.js';
import { createBrowserUpdateCheck, identityCheckRead, type BrowserUpdateCheck } from './browser-session/updateCheck.js';
import { recordBrowserRunStop } from './browser-session/runFailure.js';
import { runBrowserSignIn, type BrowserSignInRequest, type BrowserSignInResult } from './browser-session/signIn.js';
import { createSignedInChoices } from './browser-session/signedInChoices.js';
import { SIGN_IN_SOURCE, createSignInProgress, signInRequestContext } from './browser-session/signInProgress.js';
import type { BrowserSignInResultEntry } from '../shared/web/browserSession.js';
import { buildGmailStarWriter, setGoogleBrowserPort, type GoogleBrowserPort } from './sources/google/browserGmail.js';
import { createIcloudSources, type AppleBrowserPort } from './sources/apple/icloud.js';
import { browserAccountState } from '../db/browser/browserAccounts.js';

export interface MainDeps {
  app: App;
  senderCheck: SenderCheck;
  paths: { userData: string; db(): string; prefs(): string; connectorState(): string };
  env: { isDev: boolean; phoneRegion(): string };
  forks: { readerWorker: string; retrievalWorker: string; mediaWorker: string };
}

export interface MainRuntime {
  db(): Db | undefined;
  setDb(db: Db | undefined): void;
  profile: {
    pauseInterruptedChatReadJobs(): void;
    storageFacts(open: Db): ReturnType<typeof storageFacts>;
    estimatedReclaimableBytes(open: Db): number;
    hasDraftFileWork(): boolean;
    sweepChatsAtBoot(): void;
    recoverFileRelocations(): Promise<void>;
  };
  reader: { get(lane?: ReadLane): ReaderPort | undefined; create(): void; stop(): Promise<void> };
  retrieval: { get(): RetrievalClient | undefined; create(): void; stop(): Promise<void> };
  sources: {
    modules: Record<SourceKind, SourceModule>;
    teamsSource: TeamsSourceRuntime;
    control: ReturnType<typeof createSourceControl>;
    runs: RunSlots;
    bootPlan(): string[];
    runRealBackfill(allowed?: readonly string[]): Promise<void>;
    prepareScheduler(): void;
    scheduledSettlements: Map<string, Promise<void>>;
  };
  scheduler: {
    get(): SourceSyncScheduler | null;
    start(): void;
    stop(): void;
    abortScheduled(): void;
  };
  backfill: ReturnType<typeof createSourceBackfill>;
  storage: StorageRoutine;
  media: {
    pipeline: MediaPipeline;
    content: ReturnType<typeof createContentMedia>;
    drivePreview: ReturnType<typeof createDrivePreview>;
    emailImages: EmailImages;
    /** Saved Slack custom emoji, served through `brief-emoji:` (add-slack-custom-emoji-images). */
    emojiImages: EmojiImages;
    /** Boot: remove emoji files that no row names. */
    sweepEmoji(): Promise<void>;
  };
  /** stop() ends the search model's runtime on quit when Brief spawned it (self-contained-mac-install D4). */
  embeddings: { boot(): Promise<void>; stop(): Promise<void> };
  /**
   * The one Brief-owned Chrome, its page leases and its sign-in window (add-browser-session-sources D1). Created on
   * first use. A launch check can start it after the window opens. Shutdown ends it on quit.
   */
  browserSession: LazyBrowserSession;
  browserVerification: VerificationRuntime;
  /**
   * Boot: the upgrade pass of accounts connected before the browser session (add-browser-session-sources D9 step 2).
   * It runs for a provider only while all its sources use the browser path, and once. Null when no profile is open.
   */
  browserUpgrade(): Promise<UpgradeReport | null>;
  /**
   * Boot, not awaited: the removal of earlier local Apple data (add-browser-session-sources D9 step 5). It waits until
   * Settings showed the upgrade notice, then deletes through the existing source-scoped deletion, and resumes after a
   * stop. It runs only while all 4 Apple sources use the browser path.
   */
  appleLocalRemoval(): Promise<void>;
  /** The check of accounts that show "Brief needs an update" (D7): start() after boot, stop() on quit. */
  browserUpdateCheck: BrowserUpdateCheck;
  projection: { start(): void; stop(): void };
  /**
   * Automatic Group suggestions (refresh-people-and-suggest-groups D5): started once the database and reader are up,
   * told about source, Contact, purge and settings changes, and stopped (its request recorded Interrupted) on quit.
   */
  groupSuggestions: {
    start(): void;
    stop(): Promise<void>;
    get(): GroupSuggestionScheduler | null;
    notifyChange(): void;
    settingsChanged(): void;
  };
  /**
   * Priority matching (add-inbox-priorities D2, D3): start() mirrors whether matching is on into the profile, then
   * starts the matcher; a committed source change notifies it; stop() on quit aborts its request before the database
   * closes.
   */
  priorities: PriorityRuntime;
  /**
   * Mail compose: beforeQuit() asks the window to close every composer without a pending Send and runs `proceed` once
   * the quit may go on (R76, src/main/composeQuit.ts). stop() first drains a pending Send (REV-32, D4): it dispatches once and its result is awaited up to QUIT_SEND_SETTLE_MS (then Outcome
   * unknown); only then does it stop the sender and the sessions, and wait for saves in flight. The quit waits for it
   * up to quitBoundMs (QUIT_COMPOSE_BOUND_MS) before closing the database.
   */
  compose: { beforeQuit(proceed: () => void): void; stop(): Promise<void>; quitBoundMs: number };
  /**
   * The launch location (complete-uat-ws10-navigation-recovery D1–D2): href() is what a main window opening loads
   * (the saved location the foreground reader confirms, or Priorities), and the recorder saves the window's navigations.
   */
  launch: { href(): Promise<string>; recorder: LaunchLocationRecorder };
  lifecycle: {
    firstWindowCreated(): boolean;
    windowCreated(): void;
    bootSources(): readonly string[];
    captureBootSources(): void;
    quitStarted(): boolean;
    quitSettled(): boolean;
    startQuit(): void;
    settleQuit(): void;
  };
  setBootBanner(value: BootBanner): void;
  registerIpc(register: (handlers: Handlers) => void): void;
}

export function composeMain(deps: MainDeps): MainRuntime {
  const { app } = deps;
  const isDev = deps.env.isDev;
  installDevFixtures(isDev ? createDevFixtures() : null);
  // The cloud Ask keys saved in Settings (self-contained-mac-install D3): safeStorage, with no plaintext fallback. A dev
  // build under BRIEF_ASK_KEYS_FIXTURE=1 uses the identity cipher, so Playwright's stock Electron never touches the
  // Keychain. Built on first use, after the profile's paths are settled.
  let askKeyStore: AskKeyStore | null = null;
  const askKeys = (): AskKeyStore => {
    const fixture = isDev && process.env.BRIEF_ASK_KEYS_FIXTURE === '1';
    askKeyStore ??= createAskKeyStore({
      stateDir: deps.paths.connectorState(),
      cipher: fixture
        ? identityCipher
        : { encrypt: (plain) => safeStorage.encryptString(plain), decrypt: (buf) => safeStorage.decryptString(buf) },
      encryptionAvailable: () => fixture || safeStorage.isEncryptionAvailable(),
      env: () => process.env,
    });
    return askKeyStore;
  };
  // The one llmapi.ai request limiter of this process (add-inbox-priorities D3): Ask on LLM API and priority matching
  // share the account's 30 requests a minute through it.
  const llmapiLimiter = createLlmapiLimiter({ now: () => Date.now() });
  // The matching gates of the other decision providers (unify-ai-provider D6): no request window, the Ask-in-progress
  // hold and the provider's wait only.
  const matchingGates = {
    anthropic: createProviderGate({ now: () => Date.now() }),
    openrouter: createProviderGate({ now: () => Date.now() }),
    openai: createProviderGate({ now: () => Date.now() }),
    // Matching on Ollama (simplify-ai-provider-settings D3): an Ask answer on Ollama holds it.
    ollama: createProviderGate({ now: () => Date.now() }),
  };
  // The Ollama model when none is saved (D4): the newest installed one in the last catalog read. Read on every route and
  // matching check, so it makes no request; Settings, Ask and matching refresh the catalog (src/llm/ollamaModels.ts).
  const ollamaAskDefault = (): string | null => newestOllamaModel(cachedOllamaCatalog()?.ask ?? []);
  const ollamaMatchingDefault = (): string | null => newestOllamaModel(cachedOllamaCatalog()?.matching ?? []);
  // The OpenAI account's models, read with the usable key (a saved key wins over OPENAI_API_KEY; unify-ai-provider D7).
  // Settings and matching share this one cached read; Settings' key save and removal reset it.
  const openAiModels = createOpenAiModels({ apiKey: () => askKeys().resolveRouterEnv().OPENAI_API_KEY });
  // The decision model list of each provider (unify-ai-provider D7), for Settings' list and for matching's check that
  // the provider still offers the decision model. Each reader caches a good list for an hour.
  const decisionModelList = (provider: DecisionProviderId): Promise<AskModelList> =>
    provider === 'llmapi'
      ? readLlmapiDecisionModels()
      : provider === 'openrouter'
        ? readOpenRouterDecisionModels()
        : openAiModels.decisionModels();
  let db: Db | undefined;
  const dbAccess = (): Db | undefined => db;
  let firstWindowCreated = false;
  let initialBootSources: readonly string[] = [];
  let quitStarted = false;
  let quitSettled = false;

  /**
   * Every source run in flight, by key (src/main/sources/runSlots.ts): `gmail`
   * (a sign-in or backfill; Cancel aborts it), `gmail:files`, `imessage` (the
   * worker owns the imsg child; aborting kills and reaps it),
   * `imessage:files` (attachment copies after the walk), `apple-mail:files`,
   * `google-calendar`, `google-contacts`, `apple-notes`, `apple-contacts` and
   * `apple-calendar:<account id>`. Cancel, Disconnect and quit abort and settle
   * through it.
   */
  const sourceRuns = new RunSlots();
  const connectorStatus = new Map<string, ConnectorState>();

  // Boot-time FDA evaluation result. One-shot: drained by the renderer
  // on first /settings mount via brief:getBootBanner. Set by bootstrap.
  let bootBanner: BootBanner = null;

  /** Settings re-reads the statuses on this hint (src/main/connectorStatusNotifier.ts). */
  const connectorStatusNotifier = createConnectorStatusNotifier(() => {
    browserVerification.reconcile();
    sendToWindows('onConnectorStatusChanged');
  });

  const setConnectorStatus = createConnectorStatusSetter(connectorStatus, connectorStatusNotifier);

  /** The Inbox-local change event, one sequence for the Inbox domain and exact-message stars. */
  const announceInbox = createInboxLocalAnnouncer(sendToWindows);
  /**
   * Exact-message star dispatch (complete-uat-ws03-chat-threads-stars D5). Gmail's stars sync to the STARRED label and
   * Outlook's to the flag once the account allows star sync (D7); every other source is Only in Brief
   * (STAR_CAPABILITY) and has no writer.
   */
  const gmailStars: GmailStarDeps = {
    db: dbAccess,
    writer: buildGmailStarWriter,
  };
  const outlookStars: OutlookStarDeps = {
    db: dbAccess,
    // The flag in the account's Outlook page (add-browser-session-sources task 7.6).
    writer: (account, signal) => outlookBrowserStarWriter(microsoftBrowser, account.key, account.address, signal),
  };
  const messageStarSync = new MessageStarSync({
    db: dbAccess,
    writers: { gmail: gmailStarWriter(gmailStars), 'outlook-mail': outlookStarWriter(outlookStars) },
    granted: (accountId, source) =>
      (source === 'gmail' && gmailStarSyncGranted(gmailStars, accountId)) ||
      (source === 'outlook-mail' && outlookStarSyncGranted(outlookStars, accountId)),
    announce: (accountIds) => announceInbox('stars', accountIds),
  });
  // The Slack and WhatsApp reaction writers register here when they start (add-emoji-reactions-and-picker D1). The
  // handler and the writers announce a record's changed reactions through the same event.
  const reactionWriters = createReactionWriterRegistry({
    announce: (recordId) => sendToWindows('onMessageReactionsChanged', { recordId }),
  });
  /** Set a row's state and tell the window when it changed (createConnectorStatusSetter). */
  function setStatus(id: string, status: ConnectorStatus, error?: string): ConnectorState {
    return setConnectorStatus(id, status, error);
  }

  let retrievalClient: RetrievalClient | undefined;
  // The search model's runtime (self-contained-mac-install D4): the user's own Ollama, or Brief's bundled one started on
  // first need. The retrieval worker follows its origin.
  const embeddingRuntime = createMainEmbeddingRuntime(
    resolveOllamaRuntimePlan(deps.paths.userData),
    (line) => console.log(line),
    deps.paths.userData,
  );
  embeddingRuntime.onChange((origin) => {
    retrievalClient?.setEmbeddingOrigin(origin);
    // A crash after start: Settings says unavailable with Retry instead of ready.
    if (origin === null) sourceEmbeddingController?.runtimeLost();
  });
  const embeddingOrigin = async (): Promise<string> => (await embeddingRuntime.ensure()).origin;
  /** Answers the window's Content and Contacts reads off this thread (move-list-reads-off-main). */
  let readerClient: ReaderLanes | undefined;
  /** Automatic Group suggestions (refresh-people-and-suggest-groups D5), built when started. */
  let groupSuggestionScheduler: GroupSuggestionScheduler | null = null;
  function groupSuggestionSettings() {
    const prefs = readPrefs(deps.paths.prefs());
    const ask = prefs.llm?.ask ?? DEFAULT_LLM_SETTINGS.ask;
    return {
      groupSuggestions: prefs.people?.groupSuggestions ?? DEFAULT_GROUP_SUGGESTION_SETTINGS,
      ask: {
        backend: ask.backend,
        modelId: ask.models[ask.backend],
        llmapiEffort: ask.backend === 'llmapi' ? ask.efforts.llmapi : null,
        ollamaDefault: ask.backend === 'ollama' ? ollamaAskDefault() : null,
      },
    };
  }
  function createGroupSuggestionsState(): MainRuntime['groupSuggestions'] {
    return {
      start() {
        if (groupSuggestionScheduler) return;
        const routerEnv = () => askKeys().resolveRouterEnv();
        // Counted in the shared llmapi.ai limiter, never holding matching (add-inbox-priorities D3).
        const step = backgroundAskStep(routerEnv, llmapiLimiter);
        groupSuggestionScheduler = new GroupSuggestionScheduler({
          db: dbAccess,
          settings: groupSuggestionSettings,
          env: routerEnv,
          readInput: (now) => {
            const port = readerClient?.get('background');
            if (!port) return Promise.reject(new Error('reader-unavailable'));
            return port.read('contactGroupSuggestionInput', { now });
          },
          step,
          onStatus: (status) => sendToWindows('onContactGroupSuggestionStatus', status),
          log: (line) => console.log(line),
        });
        groupSuggestionScheduler.start();
      },
      async stop() {
        const scheduler = groupSuggestionScheduler;
        groupSuggestionScheduler = null;
        await scheduler?.stop();
      },
      get: () => groupSuggestionScheduler,
      notifyChange: () => groupSuggestionScheduler?.notifyChange(),
      settingsChanged: () => groupSuggestionScheduler?.settingsChanged(),
    };
  }
  // Matching follows the saved vendor (simplify-ai-provider-settings D1, D3): a cloud vendor needs its own Settings-saved
  // key, Ollama none. Main shares each vendor's gate with Ask.
  const llmSettings = () => readPrefs(deps.paths.prefs()).llm ?? DEFAULT_LLM_SETTINGS;
  // The coordinator reserves a provider-gate slot before dispatch, including the LLM API request count.
  const rowSummaryStep = backgroundAskStep(() => askKeys().resolveRouterEnv());
  // While Ollama is the vendor, matching is on and the last read cannot serve matching, read it again on the matcher's
  // backoff, so matching resumes by itself once Ollama runs (D4). The timer never holds the process open; quit stops it.
  const ollamaCatalogRetry = createOllamaCatalogRetry({
    active: () => ollamaRetryActive(llmSettings()),
    read: () => readOllamaCatalog({ refresh: true }),
    clock: {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
  const priorityMatching = createPriorityRuntime({
    structuredModels: readOpenRouterStructuredModels,
    ollamaCatalog: () => readOllamaCatalog({ refresh: true }),
    // Each readiness check also arms the Ollama re-read when needed: a switch to Ollama while it is stopped included.
    rankedRoutes: () => {
      ollamaCatalogRetry.check();
      return rankedRoutesOf(llmSettings(), ollamaMatchingDefault);
    },
    rankedKey: (provider) =>
      askKeys().keyStatus()[provider] === 'saved'
        ? askKeys().resolveRouterEnv()[ASK_KEY_ENV_NAMES[provider]]?.trim()
        : undefined,
    rankedGate: (provider) => (provider === 'llmapi' ? llmapiLimiter : matchingGates[provider]),
    // A cloud vendor's capacity; on Ollama the runtime keeps one request open, so Ask comes first (matchingCapacity).
    capacity: () =>
      BrowserWindow.getAllWindows().some((w) => {
        if (w.isDestroyed() || !w.isVisible() || w.isMinimized() || w.webContents.isDestroyed()) return false;
        const route = w.webContents.getURL().split('#')[1]?.split('?')[0];
        return route === '/' || route === '/priorities' || route === '/inbox' || route?.startsWith('/inbox/');
      })
        ? 16
        : 4,
    summaryRoute: () => {
      const ask = groupSuggestionSettings().ask;
      return priorityRowSummaryRoute({
        backend: ask.backend,
        keyStatus: (backend) => askKeys().keyStatus()[backend],
        resolve: () => resolveGroupSuggestionRoute(ask, askKeys().resolveRouterEnv()),
        gate: (backend) => (backend === 'llmapi' ? llmapiLimiter : matchingGates[backend]),
        generate: (route, bodies, signal) => generateRowSummaries(bodies, route.modelId, rowSummaryStep(route), signal),
      });
    },
    db: dbAccess,
    reader: () => readerClient?.get('background'),
    provider: () => llmSettings().ask.backend,
    keyStatus: (provider) => askKeys().keyStatus()[provider],
    preference: () => llmSettings().priorityMatching,
    apiKey: (provider) => askKeys().resolveRouterEnv()[ASK_KEY_ENV_NAMES[provider]]?.trim(),
    decisionModel: (provider) => decisionModelOf(provider, llmSettings().decisionModels),
    decisionModelList,
    gateFor: (provider) => (provider === 'llmapi' ? llmapiLimiter : matchingGates[provider]),
    profileRoot: deps.paths.userData,
  });
  // A read that changes Ollama's state or its newest model reaches matching at once while Ollama is the vendor (D4).
  onOllamaDefaultsChange(() => {
    if (llmSettings().ask.backend === 'ollama') void priorityMatching.settingsChanged();
    ollamaCatalogRetry.check();
  });
  // The first read, at start, gives Ask, matching and row summaries their default Ollama model.
  if (llmSettings().ask.backend === 'ollama') void readOllamaCatalog({ refresh: true });
  let contactProjectionTimer: ReturnType<typeof setTimeout> | undefined;
  let contactProjectionStopped = false;
  function scheduleContactProjection(delayMs: number): void {
    if (contactProjectionStopped) return;
    contactProjectionTimer = setTimeout(() => {
      if (contactProjectionStopped) return;
      void sourceBackfill
        .client()
        .projectContacts(deps.env.phoneRegion())
        .then((result) => {
          if (result.namingChanged) sourceBackfill.announceSourceChange('contacts');
          scheduleContactProjection(result.status === 'current' ? 5000 : 1000);
        })
        .catch(() => scheduleContactProjection(5000));
    }, delayMs);
  }
  let sourceEmbeddingController: SourceEmbeddingController | undefined;
  function sourceEmbeddings(): SourceEmbeddingController {
    if (sourceEmbeddingController) return sourceEmbeddingController;
    const adapter = new LocalEmbedding({ origin: embeddingOrigin });
    sourceEmbeddingController = new SourceEmbeddingController(
      new ModelAcquisition({ origin: embeddingOrigin, verify: (id, signal) => adapter.verify(id, signal) }),
      {
        read: () => {
          const saved = readPrefs(deps.paths.prefs()).sourceEmbeddings;
          return {
            selected: saved?.selectedModel ?? DEFAULT_EMBEDDING_MODEL,
            active: saved?.activeModel ?? null,
            pending: saved?.pendingModel ?? null,
            enabled: saved?.enabled ?? false,
            ...(saved?.qwenRetired ? { qwenRetired: true } : {}),
          };
        },
        write: (value) => {
          updatePrefs(deps.paths.prefs(), {
            sourceEmbeddings: {
              enabled: value.enabled,
              selectedModel: value.selected,
              activeModel: value.active,
              pendingModel: value.pending,
            },
          });
        },
      },
      (id) => activateRagModel(db!, id),
      (snapshot) => {
        sendToWindows('onSourceEmbeddingsChanged', snapshot);
      },
    );
    return sourceEmbeddingController;
  }

  const sourceSyncCoordinator = new SourceSyncCoordinator();
  let sourceSyncScheduler: SourceSyncScheduler | null = null;
  const scheduledSourceAborts = new Map<string, AbortController>();
  const scheduledSourceSettlements = new Map<string, Promise<void>>();
  /** The backfill worker, the one backfill entry point and source-change announcements (src/main/sourceBackfill.ts). */
  /** Each import's progress, in memory only, for Settings (src/main/importProgressStore.ts). */
  const importProgress = new ImportProgressStore();
  const browserProfileExists = () => existsSync(browserProfileDir(deps.paths.userData));
  /** The one Brief-owned Chrome, created when the first browser operation needs it. */
  const browserSession = createMainBrowserSession({
    userData: deps.paths.userData,
    siteDataJournal: dbSiteDataJournal(() => {
      if (!db) throw new Error('the database is not open');
      return db;
    }),
    isUsable: browserAccountUsable(dbAccess),
  });
  /** The upgrade notice that Settings shows before the earlier local Apple data is removed (D9 step 5). */
  const appleUpgradeNotice = createUpgradeNotice({ db: dbAccess, now: () => Date.now() });
  /** The phase and result of each provider's sign-in, which every window follows (connect block, D1). */
  const signInProgress = createSignInProgress({
    send: (progress) => sendToWindows('onBrowserSignInProgress', progress),
  });
  /** Repair sign-ins (D17): only the user's request opens the browser; a lost session only changes the candidates. */
  const browserRepair = createBrowserRepair({
    db: dbAccess,
    now: () => Date.now(),
    session: () => browserSession.get(),
    profileExists: browserProfileExists,
    send: (event, progress) => {
      if (event === 'onBrowserRepairProgress') sendToWindows('onBrowserRepairProgress', progress ?? []);
      else {
        sendToWindows('onBrowserRepairCandidatesChanged');
        sendToWindows('onConnectorStatusChanged');
      }
    },
    // A repaired Google account's enabled apps resume (task 6.6); `google` exists before any repair can start.
    repaired: (account) => {
      browserVerification.reconcile();
      if (account.provider === 'google') google.resumeBrowserAccount(account.accountKey);
    },
    signInProgress,
  });
  let activeChecks = 0;
  let lastTabCount = '';
  const browserVerification = createVerificationRuntime({
    reconcileTabs: () => {
      const active = browserSession.current();
      if (!db || (!active && !connectedTabs(db).length)) return;
      void browserSession
        .get()
        .then(async (session) => {
          await session.leases.reconcile(db ? connectedTabs(db) : []);
          if (isDev) {
            const counts = session.leases.tabCounts();
            const value = counts.open + '/' + counts.enabled;
            if (value !== lastTabCount) {
              console.log('[connections] feature tabs', value);
              lastTabCount = value;
            }
          }
        })
        .catch(() => undefined);
    },
    messagesPath: () => (imessageFixtureOn() ? null : imessageChatDbPath()),
    db: dbAccess,
    online: () => net.isOnline(),
    read: async (identity, signal) => {
      if (isDev) console.log('[connections] checking', ++activeChecks);
      try {
        const result = await verifyBrowserIdentity(() => browserSession.get(), identity, signal);
        if (isDev) console.log('[connections] outcome', result);
        return result;
      } finally {
        if (isDev) activeChecks--;
      }
    },
    changed: () => connectorStatusNotifier.changed(),
    // The durable browser stop denies further acquisition for every service sharing this identity.
    stopped: (identity, outcome) => browserRepair.runFailed(identity, outcome),
    resumed: () => sourceSyncScheduler?.wake(),
  });
  /** The signed-in sessions that a Connect found and did not bind, which Settings lists for the user to choose (D3). */
  const signedInChoices = createSignedInChoices();
  /** Every browser sign-in of a source: the visible window, or the binding of a chosen session. */
  const signInAndRecord = async (request: BrowserSignInRequest, open: Db): Promise<BrowserSignInResult> => {
    const attempt = request.mode === 'choose' ? undefined : signInProgress.begin();
    const requestId = attempt && signInRequestContext.getStore();
    const signal =
      attempt && request.signal
        ? AbortSignal.any([attempt.signal, request.signal])
        : (attempt?.signal ?? request.signal);
    const report = signInProgress.reporter({
      provider: request.provider,
      ...(attempt ? { attemptId: attempt.id } : {}),
      ...(requestId ? { requestId } : {}),
      source: SIGN_IN_SOURCE[request.provider],
      mode: request.mode,
      accountKey: request.expected?.accountKey ?? null,
    });
    // `done` goes out after the signed-in choices are recorded, so a window that reads them on `done` sees them.
    let done: BrowserSignInResultEntry | undefined;
    try {
      const result = await runBrowserSignIn(
        { ...request, ...(signal ? { signal } : {}) },
        {
          db: open,
          now: () => Date.now(),
          session: () => browserSession.get(),
          profileExists: browserProfileExists,
          onPhase: (phase, entry) => {
            if (phase === 'checking' || phase === 'done') attempt?.finish();
            if (phase === 'done') done = entry;
            else report(phase);
          },
        },
      );
      signedInChoices.record(request.provider, result);
      return result;
    } finally {
      attempt?.finish();
      report('done', done);
    }
  };
  /** The check of an account that shows "Brief needs an update" (D7): at start, on a slow timer and on Check again. */
  const browserUpdateCheck = createBrowserUpdateCheck({
    db: dbAccess,
    clock: systemClock,
    read: identityCheckRead(() => browserSession.get()),
    // The stopping source's ordinary scheduled run, outside the scheduler: its row is blocked, so the scheduler does
    // not run it meanwhile (D7).
    runSource: async (accountId) => {
      if (!db) return { state: 'failed', errorCode: 'database-closed' };
      const source = getSourceAccount(db, accountId).source;
      return runScheduledSource({
        accountId,
        generation: getSourceConnection(db, accountId).generation,
        executionKey: sourceControl.scheduledKey(source, accountId),
        lane: SOURCE_SYNC_LANE[source],
      });
    },
    changed: () => {
      browserVerification.reconcile();
      sendToWindows('onBrowserRepairCandidatesChanged');
      sendToWindows('onConnectorStatusChanged');
    },
    // The account's sources run again from their committed checkpoints.
    resumed: (account) => {
      sourceSyncScheduler?.wake();
      if (account.provider === 'google') google.resumeBrowserAccount(account.accountKey);
    },
  });
  // Reader requests run on the foreground path. Use the last committed snapshot without disk I/O per read.
  let downloadLimits = readPrefs(deps.paths.prefs()).automaticDownloads ?? {};
  const sourceBackfill = createSourceBackfill({
    automaticDownloads: () => downloadLimits,
    onAuthenticatedRead: browserVerification.activity,
    db: dbAccess,
    coordinator: sourceSyncCoordinator,
    importProgress,
    browserLeases: () => browserSession.get(),
    onRunFailure: (source, accountId, generation, error) => {
      // The acceptance suite runs the same 2 steps (src/index/testing/browserResilienceHarness.ts).
      const stop = db ? recordBrowserRunStop(db, source, accountId, generation, error) : null;
      if (stop) browserRepair.runFailed(stop.account, stop.category);
    },
    onSourceDataChanged: (accountId) => {
      if (db) void emailCompose.checkAcquiredSent(accountId).catch(() => undefined);
    },
    onAnyChange: () => {
      groupSuggestionScheduler?.notifyChange();
      // A committed source change can bring new candidate messages (add-inbox-priorities D4).
      priorityMatching.matcher.notifyChange();
    },
  });
  /** Routine storage reclaim in the backfill worker: after launch, after a data deletion, once a day (src/main/storage/storageMaintenance.ts). */
  const storageRoutine = createStorageRoutine({
    maintain: (options) => sourceBackfill.client().maintainStorage(options),
    log: (line) => console.log(line),
    // The email original view's expired images and any orphan file (native-email-rendering D9).
    afterPass: (result) => {
      emailImages.removeFiles(result.emailImagesExpired ?? []);
      emailImages.removeOrphans();
    },
  });
  /** What every source module reads main's shared state through (src/main/sources/context.ts). */
  const sourceContext: SourceContext = {
    get db() {
      return db;
    },
    importProgress,
    runs: sourceRuns,
    connectorStatus,
    setStatus,
    backfill: sourceBackfill.run,
    scheduledAborts: scheduledSourceAborts,
    scheduledSettlements: scheduledSourceSettlements,
    stopScheduled: async (prefix) => {
      sourceSyncCoordinator.removePrefix(prefix);
      sourceSyncScheduler?.removePrefix(prefix);
      await abortAndSettleScheduled(prefix);
    },
    statusChanged: () => connectorStatusNotifier.changed(),
  };
  /** Gmail on the browser path (add-browser-session-sources task 4.5): the sign-in and the run spec of an account. */
  const googleBrowser: GoogleBrowserPort = {
    signIn: async (request) => (db ? signInAndRecord(request, db) : { kind: 'unavailable', reason: 'database-closed' }),
    spec: async (accountKey) => {
      const session = await browserSession.get();
      return {
        endpoint: session.runtime.endpoint() ?? '',
        account: { provider: 'google', accountKey },
        origins: session.origins('google'),
      };
    },
    withAccountPage: async (accountKey, run, signal, feature) => {
      const session = await browserSession.get();
      return session.withAccountPage(
        { provider: 'google', accountKey },
        (page) => run(page, session.origins('google')),
        signal,
        { feature },
      );
    },
    state: (accountKey) => (db ? browserAccountState(db, { provider: 'google', accountKey }) : null),
    // A Drive call in main on the browser path (task 6.5) moves the account's state as a failed run does.
    runFailed: (accountKey, error) =>
      browserRepair.runFailed({ provider: 'google', accountKey }, safeSyncError(error).category),
  };
  setGoogleBrowserPort(googleBrowser);
  const google = createGoogleSources(sourceContext, googleBrowser);
  const imessage = createImessageSource(sourceContext, {
    context: async (accountId) => {
      if (!db) throw new Error('imessage-send-unavailable');
      return imessageSendContext(db, accountId);
    },
    recover: (context, input) => sourceBackfill.client().imessageRecover(context, input),
    quiesce: (accountId) => sourceBackfill.client().imessageQuiesce(accountId),
  });
  const obsidian = createObsidianSource(sourceContext, {
    // The one place a vault path enters Brief: main's own folder picker (D93).
    pickFolder: async () => {
      // A dev build's fixture vault stands in for the picker (BRIEF_OBSIDIAN_FIXTURE).
      const fixture = obsidianFixtureVault();
      if (fixture) return fixture;
      const window = BrowserWindow.getFocusedWindow();
      const options = {
        title: 'Choose an Obsidian vault',
        buttonLabel: 'Connect vault',
        properties: ['openDirectory' as const],
      };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  });
  /** WhatsApp on the browser path (add-browser-session-sources task 9.2): pairing, run spec and state of a number. */
  const whatsappBrowser: WhatsappBrowserPort = {
    signIn: async (request) => (db ? signInAndRecord(request, db) : { kind: 'unavailable', reason: 'database-closed' }),
    spec: async (accountKey) => {
      const session = await browserSession.get();
      return {
        endpoint: session.runtime.endpoint() ?? '',
        account: { provider: 'whatsapp', accountKey },
        origins: session.origins('whatsapp'),
      };
    },
    state: (accountKey) => (db ? browserAccountState(db, { provider: 'whatsapp', accountKey }) : null),
    contextSpec: (accountKey) => {
      // The worker's lease names the page; the origins are the session's, or the provider's outside fixture mode.
      const current = browserSession.current();
      const origins = current
        ? current.origins('whatsapp')
        : browserFixtureModeOn(process.env)
          ? null
          : PROVIDER_ORIGINS.whatsapp;
      return origins ? { endpoint: '', account: { provider: 'whatsapp', accountKey }, origins } : null;
    },
  };
  const whatsapp = createWhatsappSource(sourceContext, {
    browser: whatsappBrowser,
    recoverAccount: (context, input) => sourceBackfill.client().whatsappRecover(context, input),
    reactionWriters,
    reactWork: (work, context, signal) => sourceBackfill.client().whatsappReact(work, context, signal),
    announceSourceChange: sourceBackfill.announceSourceChange,
  });
  // A WhatsApp write that waits in its number's lane ends a history or media turn early (owner decision 2026-12-08):
  // the number's held page lease is asked to yield, as for a write that waits for the lease. With no running Chrome no
  // lease is held, so nothing is asked.
  setWhatsappWriteWaiting((accountId) => {
    const session = browserSession.current();
    if (!db || !session) return () => undefined;
    let accountKey: string;
    try {
      accountKey = getSourceAccount(db, accountId).account_key;
    } catch {
      return () => undefined;
    }
    return session.leases.urgeYield({ provider: 'whatsapp', accountKey });
  });
  /** Slack on the browser path (add-browser-session-sources task 8.7): sign-in, run spec and state of a workspace. */
  const slackBrowser: SlackBrowserPort = {
    signIn: async (request) => (db ? signInAndRecord(request, db) : { kind: 'unavailable', reason: 'database-closed' }),
    spec: async (accountKey) => {
      const session = await browserSession.get();
      return {
        endpoint: session.runtime.endpoint() ?? '',
        account: { provider: 'slack', accountKey },
        origins: session.origins('slack'),
      };
    },
    state: (accountKey) => (db ? browserAccountState(db, { provider: 'slack', accountKey }) : null),
  };
  const slack = createSlackSource(sourceContext, {
    browser: slackBrowser,
    sendWork: (request, context, signal, changed) =>
      sourceBackfill.client().slackSend(request, context, signal, changed),
    sendChanged: (event) => sendToWindows('onSlackSendChanged', event),
    reactionWriters,
    reactWork: (work, context, signal) => sourceBackfill.client().slackReact(work, context, signal),
    announceSent: sourceBackfill.announceSourceChange,
    sendAttempts: (accountId, cursor) => {
      const port = readerClient?.get('background');
      if (!port) throw new Error('slack-send-unavailable');
      return port.read('listSlackSendAttempts', { accountId, ...(cursor ? { cursor } : {}), limit: 50 });
    },
    sendSignIn: (event) => sendToWindows('onSlackSignIn', event),
  });
  /** Outlook Mail on the browser path (add-browser-session-sources task 7.4): sign-in, run spec and page of an account. */
  const microsoftBrowser: MicrosoftBrowserPort = {
    signIn: async (request) => (db ? signInAndRecord(request, db) : { kind: 'unavailable', reason: 'database-closed' }),
    spec: async (accountKey) => {
      const session = await browserSession.get();
      return {
        endpoint: session.runtime.endpoint() ?? '',
        account: { provider: 'microsoft', accountKey },
        origins: session.origins('microsoft'),
      };
    },
    withAccountPage: async (accountKey, run, signal, feature) => {
      const session = await browserSession.get();
      return session.withAccountPage(
        { provider: 'microsoft', accountKey },
        (page) => run(page, session.origins('microsoft')),
        signal,
        { feature },
      );
    },
    state: (accountKey) => (db ? browserAccountState(db, { provider: 'microsoft', accountKey }) : null),
    runFailed: (accountKey, error) =>
      browserRepair.runFailed({ provider: 'microsoft', accountKey }, safeSyncError(error).category),
  };
  setMicrosoftBrowserPort(microsoftBrowser);
  const outlookMail = createOutlookMailSource(sourceContext, microsoftBrowser);
  const teamsSource = createTeamsSourceRuntime({
    db: () => db,
    browser: microsoftBrowser,
    runHistory: async (work, signal) => {
      try {
        return await sourceBackfill.client().teamsHistory(work, signal);
      } finally {
        // A partial page can contain new evidence even if the next page failed.
        if (!signal.aborted) priorityMatching.matcher.notifyChange();
      }
    },
    browserCatalog: !devFixtures()?.teamsHistory?.(deps.paths.userData),
    statusChanged: () => connectorStatusNotifier.changed(),
    releaseBrowserSession: async (accountKey) => {
      if (!db) throw new Error('DB not open');
      await releaseBrowserSession(
        { provider: 'microsoft', accountKey },
        {
          db,
          userData: deps.paths.userData,
          session: browserSession,
          now: () => Date.now(),
          sessionsGone: (provider) => signedInChoices.dismiss(provider),
        },
      );
    },
  });
  /** The 4 Apple sources on the browser path (add-browser-session-sources tasks 10.3, 11.5): 1 Apple connection. */
  const appleBrowser: AppleBrowserPort = {
    signIn: async (request) => (db ? signInAndRecord(request, db) : { kind: 'unavailable', reason: 'database-closed' }),
    spec: async (accountKey) => {
      const session = await browserSession.get();
      return {
        endpoint: session.runtime.endpoint() ?? '',
        account: { provider: 'apple', accountKey },
        origins: session.origins('apple'),
      };
    },
    state: (accountKey) => (db ? browserAccountState(db, { provider: 'apple', accountKey }) : null),
  };
  // Apple Mail compose on the browser path (task 10.4): the Apple Account's page under its lease.
  setAppleComposePort({
    withAccountPage: async (accountKey, run, signal, feature) => {
      const session = await browserSession.get();
      return session.withAccountPage(
        { provider: 'apple', accountKey },
        (page) => run(page, session.origins('apple')),
        signal,
        { feature },
      );
    },
    state: appleBrowser.state,
  });
  const icloud = createIcloudSources(sourceContext, appleBrowser, {
    projectContacts: (region) => sourceBackfill.client().projectContacts(region),
  });
  async function abortAndSettleScheduled(prefix: string): Promise<void> {
    for (const [key, abort] of scheduledSourceAborts) if (key.startsWith(prefix)) abort.abort();
    const runs = [...scheduledSourceSettlements].filter(([key]) => key.startsWith(prefix)).map(([, run]) => run);
    await Promise.race([Promise.all(runs), new Promise<void>((resolve) => setTimeout(resolve, 10_000))]);
  }

  // ─── Sources: one module per kind, and the one keep/delete Disconnect ─────

  /** Every source's behavior, one module per kind (design.md Decision 6). */
  const SOURCE_MODULES: Record<SourceKind, SourceModule> = buildSourceModules({
    ...google.modules,
    imessage: imessage.module,
    'apple-calendar': icloud.module('apple-calendar'),
    'apple-mail': icloud.module('apple-mail'),
    'apple-notes': icloud.module('apple-notes'),
    'apple-contacts': icloud.module('apple-contacts'),
    whatsapp: whatsapp.module,
    obsidian: obsidian.module,
    slack: slack.module,
    'outlook-mail': outlookMail.module,
    teams: teamsSource.module,
  });

  /** Settings' source operations, retention replay and scheduled keys (src/main/sourceControl.ts). */
  const sourceControl = createSourceControl({
    verification: browserVerification,
    verificationFor: browserVerification.verificationFor,
    // A Disconnect (Delete or Keep) starting on an email account aborts its star writes in flight: the provider request
    // is cancelled and the star ends Not synced, with no success claimed (message-stars "Account removal").
    quiesceEmailAccount: (accountId) => {
      messageStarSync.abortAccount(accountId);
      return emailCompose.quiesceAccount(accountId);
    },
    deleteEmailAccount: (accountId) => emailCleanup.deleteAccount(accountId),
    releaseBrowserSession: async (account) => {
      if (!db) throw new Error('the database is not open');
      await releaseBrowserSession(account, {
        db,
        userData: deps.paths.userData,
        session: browserSession,
        now: () => Date.now(),
        // The chooser offers no session that the Disconnect removed (D3).
        sessionsGone: (provider) => signedInChoices.dismiss(provider),
      });
    },
    chatFilesRoot: () => join(deps.paths.userData, 'chat-draft-files'),
    deleteMedia: async (source, account) => {
      if (source === 'google-drive') drivePreview.deleteAccount(account);
      if ((CONTENT_MEDIA_SOURCES as readonly string[]).includes(source))
        await contentMedia.deleteAccount(source as ContentMediaSource, account);
    },
    metadata: () => {
      if (!retrievalClient) throw Error('retrieval-unavailable');
      return retrievalClient;
    },
    ctx: sourceContext,
    modules: SOURCE_MODULES,
    coordinator: sourceSyncCoordinator,
    scheduler: () => sourceSyncScheduler,
    backfillClient: () => sourceBackfill.client(),
    afterDataDeleted: () => storageRoutine.afterDeletion(),
    announceSourceChange: sourceBackfill.announceSourceChange,
    announceEvidencePurged: (change) => {
      priorityMatching.summaries.clear();
      sendToWindows('onSourceEvidencePurged', change);
      groupSuggestionScheduler?.notifyChange();
    },
    // Delete from Brief: the record's grants, streams, conversions and PDF windows end at acceptance; its derived
    // outputs are the purge's durable media receipt.
    recordMedia: {
      revoke: (recordId, epoch) => contentMedia.revokeRecordMedia(recordId, epoch),
      cleanup: async (source, account, recordId) => {
        if ((CONTENT_MEDIA_SOURCES as readonly string[]).includes(source))
          await contentMedia.cleanupRecordMedia(source as ContentMediaSource, account, recordId);
      },
    },
  });

  const composeDb = (): Db => {
    if (!db) throw new Error('DB not open');
    return db;
  };
  const emailMarkup = new EmailMarkupService(join(dirname(deps.forks.readerWorker), 'email-markup-worker.js'));
  const composeQuit = createComposeQuitGate({
    ask: () => {
      if (!firstWindowCreated || BrowserWindow.getAllWindows().every((window) => window.isDestroyed())) return false;
      sendToWindows('onComposeQuit');
      return true;
    },
    quit: () => app.quit(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  });
  const emailBindings = createEmailComposeBindings({
    db: composeDb,
    profileRoot: deps.paths.userData,
    markup: emailMarkup,
    changed: () => connectorStatusNotifier.changed(),
  });
  // One acquisition request for a compose draft's account (a read; D11): it brings in the Sent message an accepted
  // receipt, or a lost send's bound identity, is confirmed by (BUG-016). It never dispatches.
  const requestComposeAcquisition = (composeId: string): void => {
    if (!db) return;
    try {
      const held = readEmailDraft(db, composeId);
      if (!held) return;
      const account = emailAccountFacts(db, held.accountId);
      sourceSyncScheduler?.request({
        accountId: account.accountId,
        executionKey: sourceControl.scheduledKey(account.provider, account.accountId),
        lane: SOURCE_SYNC_LANE[account.provider],
        generation: account.generation,
        priority: 'manual',
      });
    } catch {
      /* A concurrent removal owns its final account state. */
    }
  };
  const emailCompose = createEmailComposeApp({
    db: composeDb,
    now: Date.now,
    filesRoot: join(deps.paths.userData, 'email-compose-files'),
    sourceFilesRoot: (source) => join(deps.paths.userData, 'source-files', source),
    markup: emailMarkup,
    providers: emailBindings.providers,
    capabilities: emailBindings.capabilities,
    initialBinding: emailBindings.initialBinding,
    quitAnswer: (answer) => composeQuit.answer(answer),
    readDetail: async (id) => {
      if (!readerClient) throw new Error('reader-unavailable');
      return readerClient.get('foreground').read('inspectContent', id);
    },
    // A send's outcome asks for one acquisition check, and each scheduled Gmail check asks again
    // (confirm-sends-soon-after-send D2).
    emit: composeStatusEmitter({
      send: (event) => sendToWindows('onComposeStatus', event),
      requestCheck: requestComposeAcquisition,
    }),
    requestAcquisition: requestComposeAcquisition,
    holdReads: (accountId, untilMs) => {
      try {
        sourceBackfill.client().holdGmailReads(accountId, untilMs);
      } catch {
        /* Main's hold remains authoritative. */
      }
      holdGmailReads(accountId, untilMs);
    },
    // A confirmed mail reply clears its conversation before the next source check (prioritized-attention-by-turn D7):
    // the same main-owned Done write as the Inbox row's Done for now, then the same announcement.
    onReplyConfirmed: createReplyConfirmedMarker({
      db: composeDb,
      announce: announceInbox,
      announceSourceChange: sourceBackfill.announceSourceChange,
    }),
    // Files only, several at once; nothing when cancelled (D7).
    pickFiles: async () => {
      const window = BrowserWindow.getFocusedWindow();
      const options = { title: 'Attach files', properties: ['openFile' as const, 'multiSelections' as const] };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    },
  });
  const emailCleanup = createEmailComposeCleanup({
    db: composeDb,
    filesRoot: join(deps.paths.userData, 'email-compose-files'),
    quiesceAccount: (accountId) => emailCompose.quiesceAccount(accountId),
  });

  /**
   * A source account's scheduled run: its source module's `runScheduled`, narrowed to the request's conversations when
   * it has a scope (messaging-polish D6). A throw becomes its result.
   */
  async function runScheduledSource(key: SyncKey & Pick<SyncTrigger, 'scope'>): Promise<SyncRunResult> {
    try {
      const source = getSourceAccount(db!, key.accountId).source;
      const scheduled = isSourceKind(source) ? SOURCE_MODULES[source].runScheduled : undefined;
      if (!scheduled) throw new Error('not-scheduled-source');
      return await scheduled(key.accountId, key.generation, key.executionKey, key.scope);
    } catch (error) {
      return syncRunFailure(error);
    }
  }

  function prepareSourceSyncScheduler(): void {
    if (!db || sourceSyncScheduler) return;
    sourceSyncScheduler = new SourceSyncScheduler(
      {
        now: Date.now,
        random: Math.random,
        setTimeout: (fn, delay) => setTimeout(fn, delay),
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      },
      sourceSyncPort(db, {
        executionKey: (source, accountId) => sourceControl.scheduledKey(source, accountId),
        run: (key) => runScheduledSource(key),
        // D10: no Gmail run starts while compose holds the account (main's own read registry).
        held: (key) => gmailReadsHeld(key.accountId),
      }),
    );
    // D10: a hold that ends (lifted, or its lease lapsed) lets the held account's run start at once.
    onGmailReadsLifted(() => sourceSyncScheduler?.wake());
    // messaging-polish D6: a dispatched send asks for an import of its conversation through this scheduler.
    installConversationImport({
      db: () => db,
      request: (trigger) => sourceSyncScheduler?.request(trigger),
      executionKey: (source, accountId) => sourceControl.scheduledKey(source, accountId),
    });
  }

  /** Which sources boot resumes (src/main/bootConnectors.ts), from what this launch knows. */
  function bootPlan(): string[] {
    return bootConnectorPlan(
      () => ({ imessageEnabled: !!db && enabledImessageAccounts(db).length > 0 }),
      process.platform,
    );
  }

  /**
   * Resume the local sources, one after another (PLANNED_BOOT_ORDER). `bootAllowed`
   * is the plan captured before the window could Connect anything, so a later
   * Connect cannot start a second import during this boot pass. Each module
   * reports its own failure; one never stops the others.
   */
  async function runRealBackfill(bootAllowed?: readonly string[]): Promise<void> {
    if (!db) throw new Error('DB not open');
    const plan = bootPlan().filter((id) => !bootAllowed || bootAllowed.includes(id));
    for (const kind of PLANNED_BOOT_ORDER) {
      try {
        await SOURCE_MODULES[kind].resume!(plan);
      } catch (error) {
        console.error(`[boot] ${kind} resume failed:`, describeSyncError(error));
      }
    }
  }

  /** Brief's window (src/main/window.ts). */
  const pdfViewer: PdfViewer = new PdfViewer(
    join(readerMediaResourceRoot(), 'pdfjs'),
    pdfHostRoot(),
    () => mediaPipeline.ownedPids,
  );
  const mediaPipeline: MediaPipeline = new MediaPipeline({
    otherPids: () => pdfViewer.ownedPids,
    root: join(deps.paths.userData, 'media-previews'),
    workerPath: deps.forks.mediaWorker,
    font: join(readerMediaResourceRoot(), 'pdfjs', 'web', 'standard_fonts', 'LiberationSans-Regular.ttf'),
    helpers: (signal, observe) => verifiedMediaHelpers(undefined, signal, observe),
    current: (original) => {
      if (!db) return false;
      // A record retained Deleted at source keeps its held copies' derivatives; a purged one never has any.
      const record = currentMediaRecord(db, original.recordId, { retained: true });
      if (!record || record.source !== original.source || record.accountId !== original.account) return false;
      const file = currentMediaFile(db, record, original.fileId);
      return (
        !!file &&
        file.fingerprint === original.fingerprint &&
        file.digest === original.digest &&
        ['copied', 'downloaded'].includes(file.state)
      );
    },
  });
  const contentMedia = createContentMedia({
    pipeline: mediaPipeline,
    pdf: pdfViewer,
    db: dbAccess,
    reader: () => {
      if (!readerClient) throw new Error('reader-unavailable');
      return readerClient.get(currentReadLane());
    },
    root: (source) => join(deps.paths.userData, 'source-files', source),
  });
  const drivePreview = createDrivePreview({
    db: dbAccess,
    client: (key, signal) => driveClientForAccount(dbAccess, key, signal),
  });
  let emailImagesSession: Electron.Session | undefined;
  /** The in-memory, cookie-less session email images download on, with a plain Chrome User-Agent (code review). */
  const emailImageSession = (): Electron.Session => {
    if (!emailImagesSession) {
      emailImagesSession = session.fromPartition('email-images', { cache: false });
      emailImagesSession.setUserAgent(EMAIL_IMAGE_USER_AGENT);
    }
    return emailImagesSession;
  };
  // The email original view's images (native-email-rendering D3): downloaded on the frame's own request, on an
  // in-memory session with no cookies, cached under email-images/ and expired by the storage routine.
  const emailImages = createEmailImages({
    root: join(deps.paths.userData, 'email-images'),
    filesRoot: join(deps.paths.userData, 'source-files'),
    db: () => db ?? null,
    fetch: (url, init) => emailImageSession().fetch(url, init),
    // Only a development build reaches the e2e fixture image server on this Mac.
    allowOrigin: isDev ? process.env.BRIEF_EMAIL_IMAGE_FIXTURE_ORIGIN : undefined,
  });
  registerMediaScheme(protocol);
  registerDrivePreviewScheme(protocol);
  registerEmailImageScheme(protocol);
  // Saved Slack custom emoji (add-slack-custom-emoji-images D4, D6). A still (the first frame of an animated image,
  // for Reduce motion) is made one time in a media worker of its own, which exits after the one image.
  const emojiRoot = slackEmojiRoot(deps.paths.userData);
  const emojiImages = createEmojiImages({
    root: emojiRoot,
    db: () => db ?? null,
    makeStill: async (input, output) => {
      const client = new MediaClient(deps.forks.mediaWorker);
      try {
        await client.run({ type: 'still', input, output }, new AbortController().signal, 15_000);
        return true;
      } catch {
        return false;
      } finally {
        await client.stop().catch(() => undefined);
      }
    },
  });
  const sweepEmoji = async (): Promise<void> => {
    if (db) await sweepSlackEmoji(emojiRoot, slackEmojiFiles(db));
  };
  registerEmojiScheme(protocol);
  registerPdfScheme(protocol);
  function registerIpc(register: (handlers: Handlers) => void): void {
    // A star write a quit or crash interrupted is Not synced, before any request can read or retry it; nothing is
    // sent by itself (message-stars "Quit mid-write").
    // A busy or failing write never keeps Brief from opening: the rows stay Saving… until the next launch repairs them.
    if (db) {
      try {
        const repaired = repairInterruptedStars(db, Date.now());
        if (repaired) console.log(`[stars] ${repaired} interrupted star writes are not synced`);
      } catch {
        console.warn('[stars] interrupted star repair failed');
      }
    }
    const teamsActions =
      devFixtures()?.teamsActions?.(deps.paths.userData) ??
      teamsBrowserCapability(() => db, microsoftBrowser, teamsSource.refresh);
    register(
      composeHandlers({
        onAutomaticDownloadsChanged: (overrides) => {
          downloadLimits = overrides;
          sourceBackfill.forked()?.updateAutomaticDownloads(overrides);
        },
        teamsActions,
        groupSuggestions: () => groupSuggestionScheduler,
        priorities: priorityMatching,
        announceInbox,
        messageStars: messageStarSync,
        reactionWriters,
        // Allow star sync (D7): Gmail needs no grant: its star writer works in the account's page. A held Outlook
        // account allows star sync with no consent (add-browser-session-sources task 7.6).
        allowStarSync: async (accountId, source) => {
          if (source === 'outlook-mail') return { allowed: outlookStarSyncGranted(outlookStars, accountId) };
          return { allowed: source === 'gmail' };
        },
        chatBackfill: sourceBackfill.client,
        teamsSource,
        whatsappSendBrowser: (accountId) => whatsapp.sendBrowser(accountId),
        db: dbAccess,
        retrieval: () => retrievalClient,
        reader: () => readerClient?.get(currentReadLane()),
        isDev,
        media: contentMedia,
        knowledgePdf: pdfViewer,
        drivePreview,
        emailImages,
        senderCheck: deps.senderCheck,
        modules: SOURCE_MODULES,
        sources: sourceControl.operations,
        browserSession: {
          upgradeNotice: () => appleUpgradeNotice.notice(),
          upgradeNoticeShown: () => appleUpgradeNotice.markShown(),
          repair: browserRepair,
          signedInChoices: () => signedInChoices.list(),
          signInProgress: () => signInProgress.current(),
          cancelSignIn: (attemptId) => signInProgress.cancel(attemptId),
          dismissSignedInChoice: (provider) => {
            signedInChoices.dismiss(provider);
            sendToWindows('onConnectorStatusChanged');
          },
          checkAccount: async (source, accountId) => {
            const account = db && isSourceKind(source) ? browserAccountOfRun(db, source, accountId) : null;
            return account ? browserUpdateCheck.checkAccount(account) : 'needs-update';
          },
        },
        recordPurge: {
          accept: (preview) => sourceControl.acceptRecordPurge(preview),
          retry: (jobId) => sourceControl.retryRecordPurge(jobId),
        },
        obsidian: {
          setContext: obsidian.setContext,
          openInObsidian: async (recordId) => {
            if (!db) throw new Error('DB not open');
            return openInObsidian(db, recordId, {
              openExternal: (uri) => shell.openExternal(uri),
              appAvailable: () => !!app.getApplicationNameForProtocol('obsidian://'),
            });
          },
        },
        retryFiles: {
          appleMail: () => {
            for (const id of db ? sourceAccountIds(db, 'apple-mail') : []) icloud.retryFiles(id);
          },
          gmail: (accountId) => google.retryGmailFiles(accountId),
          imessage: () => imessage.retryCopies(),
          whatsapp: (accountId) => whatsapp.retryDownloads(accountId),
          slack: (accountId) => slack.retryDownloads(accountId),
          outlookMail: (accountId) => outlookMail.retryFiles(accountId),
        },
        imessageConfirmAccepted: imessage.confirmAccepted,
        slack: {
          sendAction: slack.sendAction,
          picker: slack.picker,
          refreshPicker: slack.refreshPicker,
          setSelection: slack.setSelection,
          setWindow: slack.setWindow,
          freeFiles: slack.freeFiles,
        },
        emailCompose: emailCompose.operations,
        announceSourceChange: sourceBackfill.announceSourceChange,
        takeBootBanner: () => {
          const value = bootBanner;
          bootBanner = null;
          return value;
        },
        sourceEmbeddings,
        askKeys: askKeys(),
        llmapiLimiter,
        matchingGates,
        openAiModels,
        decisionModels: decisionModelList,
      }),
    );
  }

  function createProfileState() {
    return {
      pauseInterruptedChatReadJobs() {
        if (db) pauseInterruptedChatReadJobs(db);
      },
      storageFacts(open: Db) {
        return storageFacts(open);
      },
      estimatedReclaimableBytes(open: Db) {
        return estimatedReclaimableBytes(open);
      },
      hasDraftFileWork() {
        return !!db && hasDraftFileWork(db);
      },
      sweepChatsAtBoot() {
        if (!db) throw new Error('DB not open');
        sweepChatsAtBoot(db);
      },
      async recoverFileRelocations() {
        if (!db) return;
        for (const jobs of [
          gmailFileJobs(db),
          outlookMailFileJobs(db),
          appleMailFileJobs(db),
          imessageFileJobs(db),
          whatsappFileJobs(db),
        ]) {
          await recoverFileRelocations<SourceFileJob>(
            jobs,
            join(deps.paths.userData, 'source-files', jobs.source),
          ).catch(() => console.warn(`[boot] ${jobs.source} local file naming pending`));
        }
      },
    };
  }

  function createReaderState() {
    return {
      get: (lane: ReadLane = 'foreground') => readerClient?.get(lane),
      create() {
        readerClient = new ReaderLanes(
          (lane) =>
            new ReaderClient(
              deps.forks.readerWorker,
              deps.paths.db(),
              undefined,
              undefined,
              `reader-${lane}`,
              () => downloadLimits,
            ),
        );
      },
      stop() {
        const client = readerClient;
        readerClient = undefined;
        return client?.stop() ?? Promise.resolve();
      },
    };
  }

  function createRetrievalState() {
    return {
      get: () => retrievalClient,
      create() {
        retrievalClient = new RetrievalClient(deps.forks.retrievalWorker, deps.paths.db());
        retrievalClient.setEmbeddingOrigin(embeddingRuntime.current());
        void retrievalClient.status().catch(() => {
          /* UI reports worker unavailable on demand. */
        });
      },
      stop() {
        const client = retrievalClient;
        retrievalClient = undefined;
        return client?.stop() ?? Promise.resolve();
      },
    };
  }

  function createSchedulerState() {
    return {
      get: () => sourceSyncScheduler,
      start: () => sourceSyncScheduler?.start(),
      stop: () => sourceSyncScheduler?.stop(),
      abortScheduled: () => {
        for (const abort of scheduledSourceAborts.values()) abort.abort();
      },
    };
  }

  function createEmbeddingState() {
    return {
      async boot() {
        const open = db;
        if (!open) throw new Error('DB not open');
        if (readPrefs(deps.paths.prefs()).sourceEmbeddings?.enabled === true) await sourceEmbeddings().boot();
        else activateRagModel(open, null);
      },
      stop: () => embeddingRuntime.stop(),
    };
  }

  function createProjectionState() {
    return {
      start: () => scheduleContactProjection(0),
      stop() {
        contactProjectionStopped = true;
        if (contactProjectionTimer) clearTimeout(contactProjectionTimer);
      },
    };
  }

  function createSourcesState() {
    return {
      modules: SOURCE_MODULES,
      teamsSource,
      control: sourceControl,
      runs: sourceRuns,
      bootPlan,
      runRealBackfill,
      prepareScheduler: prepareSourceSyncScheduler,
      scheduledSettlements: scheduledSourceSettlements,
    };
  }

  function createMediaState() {
    return { pipeline: mediaPipeline, content: contentMedia, drivePreview, emailImages, emojiImages, sweepEmoji };
  }

  function createLaunchState() {
    const recorder = createLaunchLocationRecorder(async (href) => {
      const open = db;
      if (!open) return;
      await writeWithoutHolding(open, () => setLaunchLocation(open, href, Date.now()));
    });
    // First-run Setup (self-contained-mac-install D6) comes before the saved location; otherwise the window opens as it
    // always has. A dev build under BRIEF_SETUP_FIXTURE=skipped reads a profile with no Setup recorded as skipped, so
    // Playwright's empty fixture profiles open as before; e2e/setup.spec.ts launches without it.
    const setupRoute = (): '/setup' | '/inbox' => {
      try {
        const saved = readPrefs(deps.paths.prefs()).setup ?? null;
        const setup =
          saved ??
          (isDev && process.env.BRIEF_SETUP_FIXTURE === 'skipped'
            ? {
                status: 'skipped' as const,
                checked: [],
                importWindow: null,
                updatedAt: 0,
                startedFrom: 'first-run' as const,
              }
            : null);
        const open = db;
        return initialRoute({ setup }, { enabledOrRetained: !open || hasEnabledOrRetainedSourceAccount(open) });
      } catch (err) {
        console.warn('[setup] first route not decided; opening as usual', err instanceof Error ? err.message : err);
        return '/inbox';
      }
    };
    return {
      href: () =>
        setupRoute() === '/setup'
          ? Promise.resolve('/setup')
          : resolveLaunchHref(() => readerClient?.get('foreground').read('launchLocation')),
      recorder,
    };
  }

  function createLifecycleState() {
    return {
      firstWindowCreated: () => firstWindowCreated,
      windowCreated() {
        firstWindowCreated = true;
      },
      bootSources: () => initialBootSources,
      captureBootSources() {
        initialBootSources = bootPlan();
      },
      quitStarted: () => quitStarted,
      quitSettled: () => quitSettled,
      startQuit() {
        quitStarted = true;
      },
      settleQuit() {
        quitSettled = true;
      },
    };
  }

  return {
    db: dbAccess,
    setDb(open) {
      db = open;
      if (open)
        void sourceBackfill
          .client()
          .knowledgeFiles({ action: 'recover' })
          .catch(() => console.warn('[knowledge] file recovery pending'));
      if (open)
        void emailCompose
          .recover(emailAccountIds(open))
          .catch(() => console.warn('[compose] private recovery pending'));
    },
    profile: createProfileState(),
    reader: createReaderState(),
    retrieval: createRetrievalState(),
    sources: createSourcesState(),
    scheduler: createSchedulerState(),
    backfill: sourceBackfill,
    storage: storageRoutine,
    media: createMediaState(),
    embeddings: createEmbeddingState(),
    browserSession,
    browserUpdateCheck,
    browserVerification,
    browserUpgrade: async () =>
      db ? runBrowserSessionUpgrade({ db, userData: deps.paths.userData, now: () => Date.now() }) : null,
    appleLocalRemoval: async () => {
      if (!db) return;
      await runAppleLocalRemoval({
        db,
        now: () => Date.now(),
        noticeShown: () => appleUpgradeNotice.whenShown(),
        retry: (operationId) => sourceControl.operations.retryRetention(operationId),
      });
    },
    projection: createProjectionState(),
    groupSuggestions: createGroupSuggestionsState(),
    priorities: {
      ...priorityMatching,
      // Quit also cancels the Ollama re-read timer, so no catalog read starts after the database closes.
      stop: () => {
        ollamaCatalogRetry.stop();
        return priorityMatching.stop();
      },
    },
    compose: {
      beforeQuit: (proceed) => composeQuit.beforeQuit(proceed),
      stop: () => emailCompose.stop(),
      quitBoundMs: QUIT_COMPOSE_BOUND_MS,
    },
    launch: createLaunchState(),
    lifecycle: createLifecycleState(),
    setBootBanner(value) {
      bootBanner = value;
    },
    registerIpc,
  };
}
