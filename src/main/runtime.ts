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

import { BrowserWindow, dialog, protocol, safeStorage, session, shell, type App } from 'electron';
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
import { SourceSyncScheduler } from './sourceSyncScheduler';
import { sourceSyncPort, syncRunFailure } from './sourceSyncRuntime';
import {
  createConnectorStatusNotifier,
  createConnectorStatusSetter,
  type ConnectorStatusFlags,
} from './connectorStatusNotifier';
import { describeSyncError } from './sourceSyncErrors';
import { enabledAppleCalendarAccounts } from '../db/apple/appleCalendarAccounts.js';
import { enabledImessageAccounts } from '../db/imessage/imessageAccounts.js';
import { readPrefs, updatePrefs } from './prefs-store.js';
import { GroupSuggestionScheduler } from './contacts/groupSuggestionScheduler.js';
import { createPriorityRuntime, type PriorityRuntime } from './priorities/priorityRuntime.js';
import { backgroundAskStep } from './askProviders.js';
import { DEFAULT_GROUP_SUGGESTION_SETTINGS } from '../shared/web/contactGroupSuggestions.js';
import { DEFAULT_LLM_SETTINGS } from '../shared/web/types.js';
import { bootConnectorPlan } from './bootConnectors.js';
import { getSourceAccount, hasEnabledOrRetainedSourceAccount } from '../db/source/sourceAccounts.js';
import { createGoogleSources } from './sources/google/sources.js';
import { createImessageSource } from './sources/imessage/module.js';
import { imessageSendContext } from './ipc/imessageSendContext.js';
import { createAppleContactsSource, safeLoadNative } from './sources/apple-contacts/module.js';
import { createAppleNotesSource } from './sources/apple-notes/module.js';
import { createAppleMailSource } from './sources/apple-mail/module.js';
import { createWhatsappSource } from './sources/whatsapp/module.js';
import { createSlackSource } from './sources/slack/module.js';
import { createOutlookMailSource, MICROSOFT_SIGN_IN_SLOT } from './sources/microsoft/outlookMail.js';
import { openSlackSignInWindow } from './sources/slack/signInWindow.js';
import { safeLoadWebAuth, type WebAuth } from './sources/slack/webAuth.js';
import { identitySlackCipher } from './sources/slack/credential.js';
import { resolveSlackProxy } from './sources/slack/proxy.js';
import { slackFixtureOn } from './sources/slack/binary.js';
import { slackEnvSession } from './sources/slack/devSession.js';
import { createObsidianSource, obsidianFixtureVault } from './sources/obsidian/module.js';
import { openInObsidian } from './sources/obsidian/openInObsidian.js';
import { createAppleCalendarSource } from './sources/apple-calendar/module.js';
import type { SourceContext } from './sources/context.js';
import type { SourceModule } from './sources/module.js';
import { PLANNED_BOOT_ORDER, buildSourceModules, isSourceKind } from './sources/registry.js';
import type { SourceKind } from '../source/contract.js';
import { createStorageRoutine, type StorageRoutine } from './storage/storageMaintenance.js';
import { createDevFixtures } from './devFixtures.js';
import { installDevFixtures } from './devFixturePort.js';
import { RunSlots } from './sources/runSlots.js';
import type { Handlers, SenderCheck } from './ipc/registry.js';
import { composeHandlers } from './ipc/compose.js';
import { createReactionWriterRegistry } from './reactions/reactionWriters.js';
import { sendToWindows } from './ipc/events.js';
import { createInboxLocalAnnouncer } from './ipc/inboxLocalAnnouncer.js';
import { MessageStarSync } from './stars/messageStarSync.js';
import { gmailStarSyncGranted, gmailStarWriter, type GmailStarDeps } from './stars/gmailStars.js';
import { outlookStarSyncGranted, outlookStarWriter, type OutlookStarDeps } from './stars/outlookStars.js';
import { buildOutlookStarWriter, microsoftConnection } from './sources/microsoft/connection.js';
import { microsoftKeyOfAccount } from '../db/microsoft/microsoftAccounts.js';
import type { StarSyncConsentResult } from '../shared/web/messageStars.js';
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
import { buildGmailStarWriter, googleConnection } from './sources/google/group.js';
import { SIGN_IN } from './sources/google/model.js';
import { retentionConflict } from '../db/source/sourceRetentionOperations.js';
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
import { identityCipher } from '../connectors/gmail/auth.js';
import { createAskKeyStore, type AskKeyStore } from './askKeys.js';
import { createLlmapiLimiter } from '../llm/llmapiLimiter.js';
import { createProviderGate } from '../llm/matchingGate.js';
import { ASK_KEY_ENV_NAMES } from '../llm/askRoute.js';
import { readLlmapiDecisionModels } from '../llm/llmapiModels.js';
import { createOpenAiModels } from '../llm/openAiModels.js';
import { readOpenRouterDecisionModels } from '../llm/openRouterDecisionModels.js';
import type { AskModelList } from '../shared/web/askBackends.js';
import { decisionModelOf, type DecisionProviderId } from '../shared/web/decisionProviders.js';
import { createMainLocalAskModel } from './localAskModelHost.js';
import type { LocalAskModel } from './localAskModel.js';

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
   * The Brief-managed local Ask model (self-contained-mac-install D5): boot() starts Brief's own llama-server when
   * Bonsai is selected and a verified model is there; stop() ends only a server Brief started, on quit.
   */
  localAsk: { boot(): void; stop(): Promise<void> };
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
   * the quit may go on (R76, src/main/composeQuit.ts). stop() first drains a pending Send (REV-32, D4): its Undo
   * countdown finishes, it dispatches once and its result is awaited up to QUIT_SEND_SETTLE_MS (then Outcome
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

/** macOS's sign-in sheet for the Slack browser sign-in, loaded on first use (slack-sign-in-macos-sheet, D5). */
let slackWebAuthBinding: WebAuth | null | undefined;
function slackWebAuth(): WebAuth | null {
  if (slackWebAuthBinding === undefined) slackWebAuthBinding = safeLoadWebAuth();
  return slackWebAuthBinding;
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
    openrouter: createProviderGate({ now: () => Date.now() }),
    openai: createProviderGate({ now: () => Date.now() }),
  };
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
  // Built on first use, after the dev fixtures are installed and the profile's paths are settled.
  let localAskModelInstance: LocalAskModel | null = null;
  const localAskModel = (): LocalAskModel =>
    (localAskModelInstance ??= createMainLocalAskModel({
      userData: deps.paths.userData,
      selected: () => readPrefs(deps.paths.prefs()).llm?.ask.backend === 'llamacpp',
    }));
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
    granted: (key) => googleConnection().granted(key),
    writer: buildGmailStarWriter,
  };
  const outlookStars: OutlookStarDeps = {
    db: dbAccess,
    // Read when a star is set or sent, after composeMain has built the Outlook source below.
    granted: (key) => outlookMail.starWrite.starSyncGranted(key),
    writer: buildOutlookStarWriter,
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
  function setStatus(
    id: string,
    status: ConnectorStatus,
    error?: string,
    flags?: ConnectorStatusFlags,
  ): ConnectorState {
    return setConnectorStatus(id, status, error, flags);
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
      },
    };
  }
  function createGroupSuggestionsState(): MainRuntime['groupSuggestions'] {
    return {
      start() {
        if (groupSuggestionScheduler) return;
        const routerEnv = () => askKeys().resolveRouterEnv();
        // Counted in the shared llmapi.ai limiter, never holding matching (add-inbox-priorities D3).
        const step = backgroundAskStep(routerEnv, () => localAskModel().baseUrl(), llmapiLimiter);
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
  // Priority matching (add-inbox-priorities D2, D3; unify-ai-provider D4-D6): the one matcher. It reads on the
  // background reader lane, writes through main's write path and asks the AI provider only when it has decision models,
  // its key is saved in Settings and the switch is on. The provider, its key and its decision model are read when a
  // request starts. It calls nothing before start().
  const llmSettings = () => readPrefs(deps.paths.prefs()).llm ?? DEFAULT_LLM_SETTINGS;
  const priorityMatching = createPriorityRuntime({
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
  const sourceBackfill = createSourceBackfill({
    db: dbAccess,
    coordinator: sourceSyncCoordinator,
    importProgress,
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
  const google = createGoogleSources(sourceContext);
  const imessage = createImessageSource(sourceContext, {
    context: async (accountId) => {
      if (!db) throw new Error('imessage-send-unavailable');
      return imessageSendContext(db, accountId);
    },
    recover: (context, input) => sourceBackfill.client().imessageRecover(context, input),
    quiesce: (accountId) => sourceBackfill.client().imessageQuiesce(accountId),
  });
  const appleContacts = createAppleContactsSource(sourceContext, {
    projectContacts: (region) => sourceBackfill.client().projectContacts(region),
  });
  const appleNotes = createAppleNotesSource(sourceContext);
  const appleMail = createAppleMailSource(sourceContext);
  const appleCalendar = createAppleCalendarSource(sourceContext, {
    listAccounts: () => sourceBackfill.listCalendarAccounts(),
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
  const whatsapp = createWhatsappSource(sourceContext, {
    sendPairing: (event) => sendToWindows('onWhatsappPairing', event),
    mirrorReceipts: (context) => sourceBackfill.client().whatsappMirror(context),
    recoverAccount: (context, input) => sourceBackfill.client().whatsappRecover(context, input),
    releaseStore: (input) => sourceBackfill.client().whatsappReleaseStore(input),
    eraseMessage: (work) => sourceBackfill.client().whatsappEraseMessage(work),
    reactionWriters,
    reactWork: (work, context, signal) => sourceBackfill.client().whatsappReact(work, context, signal),
    announceSourceChange: sourceBackfill.announceSourceChange,
  });
  const slack = createSlackSource(sourceContext, {
    mirrorSendReceipts: (context) => sourceBackfill.client().mirrorSlackSendReceipts(context),
    eraseMessage: (work, signal) => sourceBackfill.client().slackEraseMessage(work, signal),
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
    // Brief's own sign-in window (D116): an in-memory session, sandboxed, no Brief API.
    openWindow: (o) => openSlackSignInWindow(BrowserWindow.getFocusedWindow(), o),
    webAuth: slackWebAuth,
    webAuthAnchor: () => BrowserWindow.getFocusedWindow()?.getNativeWindowHandle(),
    // safeStorage only, through the async API; the identity cipher only in a dev fixture (no Keychain). Secure storage
    // being unavailable shows where it is used: a sign-in whose encryption fails says so ('encryption-unavailable'), and
    // a check whose credential cannot be decrypted is blocked for Sign in again ('slack-session-unreadable') until the
    // session decrypts again (a later launch) or Sign in again writes a fresh one.
    cipher: () =>
      slackFixtureOn()
        ? identitySlackCipher
        : {
            encrypt: (text) => safeStorage.encryptStringAsync(text),
            decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
          },
    resolveProxy: () => resolveSlackProxy(session.defaultSession),
  });
  const outlookMail = createOutlookMailSource(sourceContext);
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
    'apple-calendar': appleCalendar.module,
    'apple-mail': appleMail.module,
    'apple-notes': appleNotes.module,
    'apple-contacts': appleContacts.module,
    whatsapp: whatsapp.module,
    obsidian: obsidian.module,
    slack: slack.module,
    'outlook-mail': outlookMail.module,
  });

  /** Settings' source operations, retention replay and scheduled keys (src/main/sourceControl.ts). */
  const sourceControl = createSourceControl({
    // A Disconnect (Delete or Keep) starting on an email account aborts its star writes in flight: the provider request
    // is cancelled and the star ends Not synced, with no success claimed (message-stars "Account removal").
    quiesceEmailAccount: (accountId) => {
      messageStarSync.abortAccount(accountId);
      return emailCompose.quiesceAccount(accountId);
    },
    deleteEmailAccount: (accountId) => emailCleanup.deleteAccount(accountId),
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
      sendToWindows('onSourceEvidencePurged', change);
      groupSuggestionScheduler?.notifyChange();
    },
    // Delete from Brief: the record's grants, streams, conversions and PDF windows end at acceptance; its derived
    // outputs are the purge's durable media receipt.
    // A purged WhatsApp or Slack message is erased from the account's own helper store (erase-helper-cached-records).
    helperErase: (target) => (target.source === 'whatsapp' ? whatsapp.helperErase(target) : slack.helperErase(target)),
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
  /**
   * One Gmail account's incremental Google consent for a write grant (Enable sending's `gmailCompose`, Allow star
   * sync's `gmailModify`): Google's sign-in slot is held meanwhile (Cancel ends it), and the grant lands only on the
   * same account at the same generation with no retention operation pending. Read and the other write grant are
   * kept (googleConnection's scope-loss guard).
   */
  const gmailWriteConsent = async (
    accountId: string,
    key: string,
    scope: 'gmailCompose' | 'gmailModify',
  ): Promise<{ allowed: boolean; busy?: true }> => {
    if (sourceRuns.controller(SIGN_IN) || googleConnection().signInPending()) return { allowed: false, busy: true };
    const before = emailAccountFacts(composeDb(), accountId),
      controller = new AbortController();
    sourceRuns.hold(SIGN_IN, controller);
    try {
      const result = await googleConnection().ensureScope(key, scope, controller.signal, (candidate) => {
        if (!db || controller.signal.aborted || candidate !== key || retentionConflict(db, 'gmail', accountId, key))
          return false;
        try {
          return emailAccountFacts(db, accountId).generation === before.generation;
        } catch {
          return false;
        }
      });
      connectorStatusNotifier.changed();
      return { allowed: !controller.signal.aborted && result.granted.has('gmail') && result.granted.has(scope) };
    } catch {
      return { allowed: false };
    } finally {
      sourceRuns.drop(SIGN_IN, controller);
    }
  };
  /**
   * One Outlook account's Allow star sync (D7): Microsoft's incremental Mail.ReadWrite consent on the account's own
   * sign-in, holding Microsoft's sign-in slot meanwhile (Cancel ends it); read and compose consents are kept.
   */
  const outlookStarConsent = async (accountId: string): Promise<StarSyncConsentResult> => {
    const key = db ? microsoftKeyOfAccount(db, accountId) : null;
    if (key === null) return { allowed: false };
    if (sourceRuns.controller(MICROSOFT_SIGN_IN_SLOT) || microsoftConnection().signInPending())
      return { allowed: false, busy: true };
    const controller = new AbortController();
    sourceRuns.hold(MICROSOFT_SIGN_IN_SLOT, controller);
    try {
      return await outlookMail.starWrite.ensureStarWrite(key, controller.signal);
    } catch {
      return { allowed: false };
    } finally {
      sourceRuns.drop(MICROSOFT_SIGN_IN_SLOT, controller);
      connectorStatusNotifier.changed();
    }
  };
  const emailBindings = createEmailComposeBindings({
    db: composeDb,
    profileRoot: deps.paths.userData,
    markup: emailMarkup,
    outlookWrite: outlookMail.mailWrite,
    changed: () => connectorStatusNotifier.changed(),
    googleConsent: (accountId, key) => gmailWriteConsent(accountId, key, 'gmailCompose'),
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
    ready: emailBindings.ready,
    capabilities: emailBindings.capabilities,
    mailWriteGranted: emailBindings.mailWriteGranted,
    initialBinding: emailBindings.initialBinding,
    enableMailSending: emailBindings.enableMailSending,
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
        run: async (key) => {
          try {
            const source = getSourceAccount(db!, key.accountId).source;
            const scheduled = isSourceKind(source) ? SOURCE_MODULES[source].runScheduled : undefined;
            if (!scheduled) throw new Error('not-scheduled-source');
            return await scheduled(key.accountId, key.generation, key.executionKey);
          } catch (error) {
            return syncRunFailure(error);
          }
        },
        // D10: no Gmail run starts while compose holds the account (main's own read registry).
        held: (key) => gmailReadsHeld(key.accountId),
      }),
    );
    // D10: a hold that ends (lifted, or its lease lapsed) lets the held account's run start at once.
    onGmailReadsLifted(() => sourceSyncScheduler?.wake());
  }

  /** Which sources boot resumes (src/main/bootConnectors.ts), from what this launch knows. */
  function bootPlan(): string[] {
    return bootConnectorPlan(
      () => ({
        contactsBinding: safeLoadNative() !== null,
        contactsEnabled: appleContacts.anyEnabled(),
        permissions: readPrefs(deps.paths.prefs()).permissions,
        calendarEnabled: !!db && enabledAppleCalendarAccounts(db).length > 0,
        mailConnected: connectorStatus.get('apple-mail')?.status === 'connected',
        mailConfigExists: existsSync(join(deps.paths.connectorState(), 'apple-mail-config.json')),
        imessageEnabled: !!db && enabledImessageAccounts(db).length > 0,
      }),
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
    register(
      composeHandlers({
        groupSuggestions: () => groupSuggestionScheduler,
        priorities: priorityMatching,
        announceInbox,
        messageStars: messageStarSync,
        reactionWriters,
        // Allow star sync (D7): Gmail asks Google for gmail.modify and Outlook asks Microsoft for Mail.ReadWrite, each on
        // the account's own credential.
        allowStarSync: async (accountId, source) => {
          if (source === 'outlook-mail') return outlookStarConsent(accountId);
          if (source !== 'gmail') return { allowed: false };
          return gmailWriteConsent(accountId, emailAccountFacts(composeDb(), accountId).key, 'gmailModify');
        },
        chatBackfill: sourceBackfill.client,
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
          appleMail: () => appleMail.retryFiles(),
          gmail: (accountId) => google.retryGmailFiles(accountId),
          imessage: () => imessage.retryCopies(),
          whatsapp: (accountId) => whatsapp.retryDownloads(accountId),
          slack: (accountId) => slack.retryDownloads(accountId),
          outlookMail: (accountId) => outlookMail.retryFiles(accountId),
        },
        imessageConfirmAccepted: imessage.confirmAccepted,
        slack: {
          sendAction: slack.sendAction,
          signInLink: slack.signInLink,
          devSession: () => slackEnvSession(),
          connect: (options) => sourceControl.operations.connect('slack', options),
          picker: slack.picker,
          refreshPicker: slack.refreshPicker,
          setSelection: slack.setSelection,
          setWindow: slack.setWindow,
          freeFiles: slack.freeFiles,
        },
        microsoft: { approvalLink: (accountKey) => outlookMail.approvalLink(accountKey) },
        emailCompose: emailCompose.operations,
        announceSourceChange: sourceBackfill.announceSourceChange,
        takeBootBanner: () => {
          const value = bootBanner;
          bootBanner = null;
          return value;
        },
        sourceEmbeddings,
        askKeys: askKeys(),
        localAskModel: localAskModel(),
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
          (lane) => new ReaderClient(deps.forks.readerWorker, deps.paths.db(), undefined, undefined, `reader-${lane}`),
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
    localAsk: {
      boot: () => {
        if (readPrefs(deps.paths.prefs()).llm?.ask.backend !== 'llamacpp') return;
        void localAskModel()
          .start()
          .catch((err: unknown) =>
            console.warn('[local-ask] boot start failed', err instanceof Error ? err.message : err),
          );
      },
      // Never built means never started: nothing to stop.
      stop: () => localAskModelInstance?.stop() ?? Promise.resolve(),
    },
    projection: createProjectionState(),
    groupSuggestions: createGroupSuggestionsState(),
    priorities: priorityMatching,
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
