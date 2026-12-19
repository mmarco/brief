import type { MeetingSelection } from '../../shared/web/meetingSelection';
/**
 * Every IPC handler, composed from the src/main/ipc/<domain>.ts modules into
 * the full `Handlers` type (moved out of index.ts, task 15.1). The result must
 * be the whole declaration (src/shared/web/ipc/contract.ts), so a missing
 * handler fails the typecheck; index.ts hands it to registerAll, which refuses
 * a missing or undeclared one at boot. Nothing here registers with ipcMain.
 */
import { app, BrowserWindow, shell, dialog } from 'electron';
import { fileIndexRuntime } from '../fileIndex/runtime';
import { join } from 'node:path';
import { createAskBackend } from '../../ask/backends/registry.js';
import type { Db } from '../../db/index.js';
import type { InspectionDetail } from '../../shared/web/sourceInspection.js';
import type { RouterEnv } from '../../llm/askRoute.js';
import type { AskKeyStore } from '../askKeys.js';
import type { PriorityRuntime } from '../priorities/priorityRuntime.js';
import { askProviders } from '../askProviders.js';
import { readLlmapiModels } from '../../llm/llmapiModels.js';
import { cachedOllamaCatalog, newestOllamaModel, readOllamaCatalog } from '../../llm/ollamaModels.js';
import type { OpenAiModels } from '../../llm/openAiModels.js';
import type { AskModelList } from '../../shared/web/askBackends.js';
import type { DecisionProviderId } from '../../shared/web/decisionProviders.js';
import type { LlmapiLimiter } from '../../llm/llmapiLimiter.js';
import type { AskHeldGate } from '../../llm/matchingGate.js';
import { readOpenRouterModels, readOpenRouterStructuredModels } from '../../llm/openRouterModels.js';
import { connectInProcess, type BriefToolClient } from '../../mcp/inProcess.js';
import type { SourceKind } from '../../source/contract.js';
import { DEFAULT_LLM_SETTINGS } from '../../shared/web/types.js';
import { phoneRegion, prefsPath, sourceFilesRoot } from '../env.js';
import type { BootBanner } from '../fda.js';
import { readPrefs } from '../prefs-store.js';
import type { RetrievalClient } from '../workers/retrieval-client.js';
import type { ReaderPort } from '../workers/reader-protocol.js';
import type { SourceEmbeddingController } from '../sourceEmbeddingController.js';
import { imessageChatDbPath } from '../sources/imessage/module.js';
import type { SourceModule } from '../sources/module.js';
import { createAskIpc } from './ask.js';
import { createChatsIpc } from './chats.js';
import { runWithReadLane } from './readContext';
import { createChatIpc } from './chat.js';
import { createInboxIpc } from './inbox.js';
import { createPrioritiesIpc } from './priorities.js';
import { createMessageStarsIpc, type MessageStarsIpcDeps } from './messageStars.js';
import { createMessageReactionsIpc } from './messageReactions.js';
import {
  withReactionAvailability,
  type LiveMessageDetail,
  type ReactionWriterRegistry,
} from '../reactions/reactionWriters.js';
import type { InboxLocalAnnouncer } from './inboxLocalAnnouncer.js';
import type { MessageStarSync } from '../stars/messageStarSync.js';
import { createContactsIpc } from './contacts.js';
import { createContactGroupsIpc, type ContactGroupsIpcDeps } from './contactGroups.js';
import { createContactNameReviewsIpc } from './contactNameReviews.js';
import { createContentIpc, type ContentIpcDeps } from './content.js';
import { createAskThreadsIpc } from './askThreads';
import { createKnowledgeIpc } from './knowledge';
import type { PdfViewer } from '../media/pdf-viewer';
import { verifyLiveDetailFiles } from './liveDetailFiles';
import { createDebugIpc } from './debug.js';
import { createEmbeddingsIpc } from './embeddings.js';
import { createEventSender, sendToWindows } from './events.js';
import { createFdaIpc } from './fda.js';
import { isTrustedSender, mergeHandlers, type Handlers, type SenderCheck } from './registry.js';
import { forwardHandlers } from './forward.js';
import { createSearchIpc } from './search.js';
import { driveClientForAccount } from '../google/googleDriveAccess.js';
import { readDriveFile } from '../google/googleDriveReadFile.js';
import { createSettingsIpc } from './settings.js';
import { suppressDisallowedPriorityHistory } from '../../db/inbox/priorityAnswers.js';
import { createSourcesIpc, type SourceOperations } from './sources.js';
import { createBrowserSessionIpc, type BrowserSessionIpcDeps } from './browserSession.js';
import { createObsidianIpc, type ObsidianOperations } from './obsidian.js';
import { createSlackIpc, type SlackOperations } from './slack.js';
import { createSlackSendIpc } from './slackSend.js';
import { createWhatsappSendIpc } from './whatsappSend.js';
import { createTeamsIpc } from './teams.js';
import type { TeamsActionCapability } from '../sources/microsoft/teamsCapability.js';
import { createTeamsSourceIpc } from './teamsSource.js';
import type { TeamsSourceRuntime } from '../sources/microsoft/teamsSource.js';
import { whatsappSendContext } from './whatsappSendContext.js';
import { createEmailComposeIpc, type EmailComposeIpcDeps } from './emailCompose.js';
import { readSlackPicker } from './slackDisplay';
import { createMediaIpc, createMediaAuthority } from './media.js';
import type { ContentMedia } from '../media/contentMedia.js';
import { mediaFrameTreeIsTrusted, mediaOwner } from '../media/sourceMediaProtocol';
import { resolveSourceFile, type FileSource } from '../storage/sourceFileResolution';
import type { DrivePreviewStore } from '../google/googleDrivePreview.js';
import { createDriveIpc } from './drive.js';

export interface IpcDeps {
  onAutomaticDownloadsChanged?: (
    overrides: import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides,
  ) => void;
  /** The open database, or undefined before boot and after quit. */
  db(): Db | undefined;
  chatBackfill(): import('../workers/backfill-client.js').BackfillClient;
  /**
   * The browser part of a WhatsApp send context (add-browser-session-sources task 9.5): `{ browser: null }` while the
   * account's session is not connected, which sends nothing.
   */
  whatsappSendBrowser?(accountId: string): {
    browser: NonNullable<import('../workers/whatsappSendWorker.js').WhatsappExecutionContext['browser']> | null;
  };
  /** Absent until controlled Teams native actions have provider evidence. */
  teamsActions?: TeamsActionCapability;
  teamsSource: TeamsSourceRuntime;
  retrieval(): RetrievalClient | undefined;
  /** The Content and Contacts reader; undefined before boot and after quit. */
  reader(): ReaderPort | undefined;
  isDev: boolean;
  media: ContentMedia;
  knowledgePdf?: Pick<PdfViewer, 'open' | 'closeRecord' | 'openEmbedded' | 'updateEmbedded' | 'closeEmbedded'>;
  drivePreview: DrivePreviewStore;
  /** The original view's image grants (native-email-rendering D3). */
  emailImages?: import('../emailOriginal/emailImages.js').EmailImages;
  senderCheck: SenderCheck;
  modules: Record<SourceKind, SourceModule>;
  sources: SourceOperations;
  /** The browser session's upgrade notice (add-browser-session-sources D9). */
  browserSession: BrowserSessionIpcDeps;
  obsidian: ObsidianOperations;
  slack: SlackOperations;
  /** Gmail compose: main's compose service and the account facts its requests fence on. */
  emailCompose: EmailComposeIpcDeps;
  /** Start a source's file work again after a Retry. */
  retryFiles: ContentIpcDeps['retry'];
  /** Delete from Brief's acceptance owner and Retry (SourceControl). */
  recordPurge: NonNullable<ContentIpcDeps['recordPurge']>;
  /** The iMessage send owner's confirmation schedule (confirm-sends-soon-after-send); absent: no scheduled checks. */
  imessageConfirmAccepted?: ImessageSendIpcDeps['confirmAccepted'];
  announceSourceChange(accountId: string): void;
  /** Drain the one-shot boot FDA banner. */
  takeBootBanner(): BootBanner;
  /** The Inbox-local change event, one sequence for the Inbox domain and exact-message stars. */
  announceInbox: InboxLocalAnnouncer;
  /** Exact-message star dispatch (src/main/stars/messageStarSync.ts). */
  messageStars: Pick<MessageStarSync, 'enqueue' | 'granted'>;
  /** Allow star sync: the account's provider consent for star writes (runtime.ts, Google's `gmail.modify`). */
  allowStarSync: MessageStarsIpcDeps['allowStarSync'];
  /** The Slack and WhatsApp reaction writers (runtime.ts holds the one registry; add-emoji-reactions-and-picker D1). */
  reactionWriters: ReactionWriterRegistry;
  sourceEmbeddings(): SourceEmbeddingController;
  /** The cloud Ask keys saved in Settings (self-contained-mac-install D3); read per request, never sent to a window. */
  askKeys: AskKeyStore;
  /** Main's one llmapi.ai request limiter (add-inbox-priorities D3): Ask on LLM API records its requests and answers. */
  llmapiLimiter: LlmapiLimiter;
  /** The OpenRouter and OpenAI matching gates: an Ask answer on one of them holds matching there (unify-ai-provider D6). */
  matchingGates: Partial<Record<'openrouter' | 'openai' | 'anthropic' | 'ollama', AskHeldGate>>;
  /** The OpenAI account's model lists (unify-ai-provider D7): runtime.ts holds the one cache that matching also reads. */
  openAiModels: OpenAiModels;
  /** The decision model list of one provider: the same cached readers that matching checks its model against. */
  decisionModels(provider: DecisionProviderId): Promise<AskModelList>;
  /** Automatic Group suggestions (refresh-people-and-suggest-groups D5): the runtime's scheduler, or null before it starts. */
  groupSuggestions: ContactGroupsIpcDeps['groupSuggestions'];
  /** Priority matching (add-inbox-priorities D2, D3): main's one matcher with its status and change signals. */
  priorities: PriorityRuntime;
}

export function composeHandlers(deps: IpcDeps): Handlers {
  const mediaAuthority = createMediaAuthority(deps.media, deps.senderCheck);
  const { db } = deps;
  const announceChat = createChatLocalAnnouncer(sendToWindows);
  // ─── Ask and Chats (Stage 2) ─────────────────────────────────────────────
  // Chats owns the sidebar broadcast; Ask owns the streams. Deleting a chat
  // must abort that chat's running answer first, so the two are wired to each
  // other here instead of reaching across modules.
  const askRef: { abortChat: (chatId: string) => void } = { abortChat: () => undefined };
  const chats = createChatsIpc({
    db,
    reader: () => reader(),
    windows: () => BrowserWindow.getAllWindows(),
    abortChat: (chatId) => askRef.abortChat(chatId),
  });
  const { announceChatsChanged } = chats;
  // Brief's MCP tools (mcp-tool-ask), reached in-process by the loop backends.
  // Built on first use: the database is open by then, and a getter keeps the
  // tools on the current connection.
  let toolClient: Promise<BriefToolClient> | null = null;
  const createTools = (meetings?: MeetingSelection): Promise<BriefToolClient> =>
    connectInProcess({
      ...(meetings ? { meetings } : {}),
      get db() {
        const open = db();
        if (!open) throw new Error('DB not open');
        return open;
      },
      retrieval: deps.retrieval,
      now: Date.now,
      zone: meetings?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      region: phoneRegion(),
      // get_record read_files (complete-uat-ws05-search-drive D6): an explicit read of a Drive file's text, fetched and
      // committed in main like an online hit.
      readDriveFile: (recordId, signal) => {
        const open = db();
        if (!open) return Promise.resolve({ outcome: 'failed' as const });
        return readDriveFile(
          open,
          recordId,
          (key, s) => driveClientForAccount(db, key, s),
          signal ?? new AbortController().signal,
        );
      },
      // count_records and list_threads walk a whole scope: the reader worker answers them off main's thread.
      scopeReader: () => {
        const port = runWithReadLane('background', () => deps.reader());
        return port
          ? {
              countRecords: (scope, groupBy, limit, zone) => port.read('countRecords', scope, groupBy, limit, zone),
              listThreads: (query) => port.read('listThreads', query),
            }
          : undefined;
      },
    });
  const askTools = async (
    meetings?: MeetingSelection,
  ): Promise<BriefToolClient & { releaseAfterRun?: () => Promise<void> }> => {
    if (meetings) {
      const client = await createTools(meetings);
      return { ...client, releaseAfterRun: client.close };
    }
    toolClient ??= createTools().catch((err: unknown) => {
      toolClient = null;
      throw err;
    });
    return toolClient;
  };
  // Read on every request, so a key saved or removed in Settings takes effect without a restart (D3).
  const routerEnv = (): RouterEnv => deps.askKeys.resolveRouterEnv();
  const providers = askProviders(routerEnv, deps.llmapiLimiter, deps.matchingGates);
  const ask = createAskIpc({
    db,
    windows: () => BrowserWindow.getAllWindows(),
    llmSettings: () => readPrefs(prefsPath()).llm ?? DEFAULT_LLM_SETTINGS,
    tools: askTools,
    backend: (id) => createAskBackend(id, providers),
    env: routerEnv,
    ollamaAskDefault: () => newestOllamaModel(cachedOllamaCatalog()?.ask ?? []),
    refreshOllama: async () => {
      await readOllamaCatalog({ refresh: true });
    },
    announceChatsChanged,
  });
  askRef.abortChat = ask.abortChat;

  const reader = (): ReaderPort => {
    const port = deps.reader();
    if (!port) throw new Error('DB not open');
    return port;
  };
  const contactsIpc = createContactsIpc({
    db,
    reader,
    region: phoneRegion,
    announceContactsChanged: () => deps.announceSourceChange('contacts'),
    // A decision's clustering pass runs in the backfill worker, ahead of queued pages (refactoring-roadmap-2026-10 D8).
    cluster: (work) => deps.chatBackfill().clusterContacts(work),
  });
  const contactGroupsIpc = createContactGroupsIpc({
    db,
    reader,
    announceContactsChanged: () => deps.announceSourceChange('contacts'),
    prefsPath,
    groupSuggestions: deps.groupSuggestions,
  });
  // A live detail as Content, Inbox and the Ask thread pane show it: the source module's overlay (Outlook's retained
  // note), then D103: "Open in Obsidian" says so when no app on this Mac handles obsidian:// links, then whether the
  // user can react to a Slack or WhatsApp message now (add-emoji-reactions-and-picker D2).
  const liveDetail = (raw: InspectionDetail): InspectionDetail => {
    const d = deps.modules[raw.source].contentDetail?.(raw) ?? raw;
    return d.source === 'obsidian' && d.openInObsidian.available && !app.getApplicationNameForProtocol('obsidian://')
      ? { ...d, openInObsidian: { available: false, reason: 'not-installed' } }
      : withReactionAvailability(deps.reactionWriters, db(), d);
  };
  // Each message of a live chat history, wherever a reader shows it: whether the user can react now (D2).
  const messageDetail: LiveMessageDetail = (d) => withReactionAvailability(deps.reactionWriters, db(), d);
  const contactNameReviewsIpc = createContactNameReviewsIpc({
    db,
    reader,
    announceContactsChanged: () => deps.announceSourceChange('contacts'),
    cluster: (work) => deps.chatBackfill().clusterContacts(work),
  });
  const filesRoot = (source: FileSource): string =>
    source === 'apple-mail' ? join(app.getPath('userData'), 'source-files', 'apple-mail') : sourceFilesRoot(source);
  const contentIpc = createContentIpc({
    summaryModelKey: () => deps.priorities.summaries.modelKey(),
    announceSourceChange: deps.announceSourceChange,
    db,
    reader,
    filesRoot,
    reveal: (path) => shell.showItemInFolder(path),
    chooseExport: async (e, filename) => {
      const window = BrowserWindow.fromWebContents(e.sender);
      if (!window) throw new Error('file-export-unavailable');
      const choice = await dialog.showSaveDialog(window, {
        title: 'Save a copy',
        defaultPath: filename,
        showsTagField: false,
      });
      return choice.canceled || !choice.filePath ? null : { path: choice.filePath, overwriteConfirmed: true };
    },
    summary: (s) => deps.modules[s.source].contentSummary?.(s) ?? s,
    detail: liveDetail,
    messageDetail,
    retry: deps.retryFiles,
    recordPurge: deps.recordPurge,
    emailImages: deps.emailImages,
  });

  const knowledgePdf = deps.knowledgePdf;
  const fileIndex = fileIndexRuntime({
    db,
    backfill: deps.chatBackfill,
    resolve: (db, id) => resolveSourceFile(db, filesRoot, id),
    keys: routerEnv,
    vendor: () => {
      const { ask } = readPrefs(prefsPath()).llm ?? DEFAULT_LLM_SETTINGS;
      return {
        backend: ask.backend,
        model:
          ask.models[ask.backend] ??
          (ask.backend === 'ollama' ? newestOllamaModel(cachedOllamaCatalog()?.ask ?? []) : null) ??
          '',
      };
    },
    directory: () => join(app.getPath('userData'), 'models', 'vision'),
    isolated:
      deps.isDev &&
      Object.keys(process.env).some(
        (key) => /^BRIEF_.*(?:FIXTURE|STUB|_QA)/.test(key) && !!process.env[key] && process.env[key] !== '0',
      ),
    acquireText: async () => {
      const controller = deps.sourceEmbeddings();
      const state = controller.snapshot();
      if (!state.enabled && !state.pending && !state.error && state.phase === 'off') await controller.downloadAndUse();
    },
  });
  app.once('before-quit', fileIndex.stop);
  const knowledgeIpc = createKnowledgeIpc({
    db,
    media: deps.media,
    senderCheck: deps.senderCheck,
    reader,
    retrieval: deps.retrieval,
    backfill: deps.chatBackfill,
    detail: liveDetail,
    messageDetail,
    verifyFiles: (db, detail, attachmentId) => verifyLiveDetailFiles(db, detail, filesRoot, attachmentId),
    requestAttachment: contentIpc.attachmentAction,
    resolveFile: (db, id) => resolveSourceFile(db, filesRoot, id),
    sourcePdf: async (event, key, current) => {
      if (!event.senderFrame) return null;
      const owner = mediaOwner(event.sender, event.senderFrame);
      const alive = () =>
        current() && isTrustedSender(event, deps.senderCheck) && mediaFrameTreeIsTrusted(event.sender);
      const manifest = await deps.media.prepare(
        owner,
        key.recordId,
        alive,
        undefined,
        undefined,
        'retained-reader',
        key.attachmentId,
      );
      if (!manifest) return null;
      const release = () => deps.media.release(owner, manifest.grantId);
      const document = deps.media.pdfDocument(owner, manifest.grantId, key.attachmentId);
      if (!document || !alive()) {
        release();
        return null;
      }
      return { document, release };
    },
    ...(knowledgePdf
      ? {
          preview: {
            open: (event, pdf, bounds, position, onChange) => {
              const owner = BrowserWindow.fromWebContents(event.sender);
              if (!owner) throw new Error('knowledge-preview-unavailable');
              return knowledgePdf.openEmbedded(pdf, owner, bounds, position, onChange);
            },
            update: (event, id, bounds) => {
              const owner = BrowserWindow.fromWebContents(event.sender);
              if (owner) knowledgePdf.updateEmbedded(owner, id, bounds);
            },
            close: (event, id) => {
              const owner = BrowserWindow.fromWebContents(event.sender);
              return owner ? knowledgePdf.closeEmbedded(owner, id) : null;
            },
            send: (event, state) => {
              const owner = BrowserWindow.fromWebContents(event.sender);
              if (owner) {
                const send = createEventSender(() => [owner]);
                send('onKnowledgeFilePreviewChanged', state);
              }
            },
          },
        }
      : {}),
    chooseFiles: async (e) => {
      const window = BrowserWindow.fromWebContents(e.sender);
      if (!window) throw new Error('knowledge-unavailable');
      const result = await dialog.showOpenDialog(window, {
        title: 'Add files',
        properties: ['openFile', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    },
    chooseExport: async (e, filename) => {
      const window = BrowserWindow.fromWebContents(e.sender);
      if (!window) throw new Error('file-export-unavailable');
      const choice = await dialog.showSaveDialog(window, { title: 'Save a copy', defaultPath: filename });
      return choice.canceled || !choice.filePath ? null : { path: choice.filePath, overwriteConfirmed: true };
    },
    reveal: (path) => shell.showItemInFolder(path),
    openPdf: async (pdf) => {
      if (!deps.knowledgePdf) throw new Error('knowledge-preview-unavailable');
      await deps.knowledgePdf.open(pdf);
    },
    closePdf: (id) => deps.knowledgePdf?.closeRecord(id),
    announce: () => deps.announceSourceChange('knowledge'),
  });

  const settingsIpc = createSettingsIpc({
    fileIndex,
    ...(deps.onAutomaticDownloadsChanged ? { onAutomaticDownloadsChanged: deps.onAutomaticDownloadsChanged } : {}),
    prefsPath,
    db,
    onPriorityContextNarrowed: (current) => suppressDisallowedPriorityHistory(current, Date.now()),
    onPriorityContextChanged: () => deps.announceInbox('priorities'),
    // A changed Ask backend, model or key changes Group suggestions' readiness and consent (D3).
    onAskSettingsChanged: () => deps.groupSuggestions()?.settingsChanged(),
    onSummaryRouteChanged: () => {
      deps.priorities.summaries.clear();
      deps.announceInbox('priority-summary-route');
    },
    // A provider key, the provider, a decision model or the switch changed: mirror the on state and re-check
    // (unify-ai-provider D5).
    onPrioritySettingsChanged: () => {
      void deps.priorities.settingsChanged();
      deps.announceInbox('priority-summary-route');
    },
    llmapiModels: () => readLlmapiModels(),
    openRouterModels: () => readOpenRouterModels(),
    openRouterStructuredModels: () => readOpenRouterStructuredModels(),
    decisionModels: deps.decisionModels,
    openAiModels: deps.openAiModels,
    askKeys: deps.askKeys,
    openExternal: (url) => shell.openExternal(url),
    ollama: { openPath: (path) => shell.openPath(path) },
  });
  const fdaIpc = createFdaIpc({
    chatDbPath: imessageChatDbPath,
    prefsPath,
    takeBootBanner: deps.takeBootBanner,
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
    execPath: process.execPath,
    send: sendToWindows,
  });
  const sourcesIpc = createSourcesIpc(deps.sources);

  // One handler per declared request (src/shared/web/ipc/contract.ts): the
  // merged object must be the full Handlers type, and registerAll refuses a
  // missing or undeclared one at boot.
  return mergeHandlers(
    // Pure reader forwards, declared in the contract (`read: '<read name>'`), not written in a domain.
    forwardHandlers({
      need: () => {
        if (!db()) throw new Error('DB not open');
      },
      reader,
    }),
    createMediaIpc(deps.media, deps.senderCheck, mediaAuthority),
    createDriveIpc({
      db,
      preview: deps.drivePreview,
      openExternal: (url) => shell.openExternal(url),
      client: (key, signal) => driveClientForAccount(db, key, signal),
      announce: deps.announceSourceChange,
    }),
    createChatIpc({
      ...(deps.teamsActions?.permissions ? { teamsPermissions: deps.teamsActions.permissions } : {}),
      announce: announceChat,
      db,
      reader,
      send: sendToWindows,
      announceSourceChange: deps.announceSourceChange,
      backfill: deps.chatBackfill,
      files: {
        root: () => join(app.getPath('userData'), 'chat-draft-files'),
        reveal: (path) => shell.showItemInFolder(path),
        choose: async (e) => {
          const window = BrowserWindow.fromWebContents(e.sender);
          if (!window) throw new Error('chat-unavailable');
          const result = await dialog.showOpenDialog(window, {
            title: 'Attach files to local draft',
            properties: ['openFile', 'multiSelections'],
          });
          return result.canceled ? [] : result.filePaths;
        },
      },
      summary: (s) => deps.modules[s.source].contentSummary?.(s) ?? s,
      detail: messageDetail,
    }),
    createTeamsIpc({
      db,
      mediaAuthority,
      contentMedia: deps.media,
      ...(deps.teamsActions ? { capability: deps.teamsActions } : {}),
    }),
    createTeamsSourceIpc(deps.teamsSource),
    createInboxIpc({
      db,
      reader,
      send: sendToWindows,
      announceSourceChange: deps.announceSourceChange,
      backfill: deps.chatBackfill,
      messageStars: deps.messageStars,
      announce: deps.announceInbox,
    }),
    // The Priorities page and the matcher's status (add-inbox-priorities D3, D10); its writes and the matcher's announce
    // share the Inbox-local change sequence.
    createPrioritiesIpc({
      db,
      reader,
      send: sendToWindows,
      announce: deps.announceInbox,
      runtime: deps.priorities,
    }),
    createMessageStarsIpc({
      db,
      sync: deps.messageStars,
      announce: (accountIds) => deps.announceInbox('stars', accountIds),
      allowStarSync: deps.allowStarSync,
    }),
    createMessageReactionsIpc({ db, writers: deps.reactionWriters }),
    contactsIpc,
    contactGroupsIpc,
    contactNameReviewsIpc,
    contentIpc,
    knowledgeIpc,
    fileIndex.handlers,
    createAskThreadsIpc({
      db,
      reader,
      verifyFiles: (db, detail) =>
        verifyLiveDetailFiles(db, detail, (source) =>
          source === 'apple-mail'
            ? join(app.getPath('userData'), 'source-files', 'apple-mail')
            : sourceFilesRoot(source),
        ),
      detail: liveDetail,
      messageDetail,
    }),
    sourcesIpc,
    createBrowserSessionIpc(deps.browserSession),
    fdaIpc,
    settingsIpc,
    ask.handlers,
    chats.handlers,
    createObsidianIpc(deps.obsidian),
    createSlackIpc({
      ...deps.slack,
      picker: (accountId) => readSlackPicker({ db, reader, picker: deps.slack.picker, now: Date.now }, accountId),
    }),
    createSlackSendIpc({
      db,
      reader,
      action: (action) => {
        if (!deps.slack.sendAction) throw new Error('slack-send-unavailable');
        return deps.slack.sendAction(action);
      },
    }),
    createWhatsappSendIpc({
      db,
      reader,
      backfill: deps.chatBackfill,
      context: (db, accountId) => {
        const base = whatsappSendContext(db, accountId);
        const browser = deps.whatsappSendBrowser?.(accountId).browser;
        if (!browser) throw new Error('whatsapp-send-account-unavailable');
        return { ...base, browser };
      },
      region: phoneRegion,
      send: sendToWindows,
    }),
    createImessageSendIpc({
      localChanged: (accountId) => announceChat('drafts', [accountId]),
      db,
      reader,
      backfill: deps.chatBackfill,
      context: imessageSendContext,
      region: phoneRegion,
      send: sendToWindows,
      userData: () => app.getPath('userData'),
      ...(deps.imessageConfirmAccepted ? { confirmAccepted: deps.imessageConfirmAccepted } : {}),
    }),
    createEmailComposeIpc(deps.emailCompose),
    createSearchIpc({
      db,
      retrieval: deps.retrieval,
      region: phoneRegion,
      driveClient: (key, signal) => driveClientForAccount(db, key, signal),
    }),
    createEmbeddingsIpc(deps.sourceEmbeddings),
    createDebugIpc(db, deps.retrieval, deps.isDev),
  );
}
import { createImessageSendIpc, type ImessageSendIpcDeps } from './imessageSend';
import { imessageSendContext } from './imessageSendContext';
import { createChatLocalAnnouncer } from './chatLocalAnnouncer.js';
