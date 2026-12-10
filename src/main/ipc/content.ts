import { requireSourceOperation } from '../platform/capabilities';
import { inboxConversationGeneration } from '../../db/inbox/inboxConversations.js';
import { isPriorityRowSummaryPage } from '../../shared/web/priorityRowSummary';
import type { InboxConversationScope } from '../../shared/web/inboxConversations.js';
import { resolveSourceFile } from '../storage/sourceFileResolution.js';
import { exportSourceFile, type ExportDestination } from '../storage/sourceFileExport.js';
import { verifyLiveDetailFiles, type FileSource } from './liveDetailFiles';
import {
  changeSlackFile,
  markSlackFileViewed,
  requestSlackFile,
  slackLocalFile,
  slackRetryRefused,
} from '../../db/slack/slackFiles.js';
/**
 * Content requests (ipc-boundary spec): per-source summaries, lists, one
 * item's detail, and the one action for every stored file. A file is named
 * only by the id Brief stored; main resolves which source owns it and where
 * its copy lives, and bytes never cross to the window.
 */
import type { Db } from '../../db/index.js';
import { getSourceRecord } from '../../db/source/sourceRecords.js';
import { describeSyncError } from '../sourceSyncErrors.js';
import type { ReadName, ReadArgs, ReadResult } from '../workers/reader-protocol.js';
import { setRecordRead } from '../../db/inbox/recordReadState.js';
import { writeWithoutHolding } from '../../db/writeRetry.js';
import { recordEmailOpen, recordImageUses } from '../../db/email-original/emailOriginal.js';
import type { EmailImages } from '../emailOriginal/emailImages.js';
import { prepareEmailHtml } from '../emailOriginal/prepare.js';
import type { EmailOriginal } from '../../shared/web/types/content.js';
import type { ReaderPort } from '../workers/reader-protocol.js';
import type { InspectionDetail, InspectionSummary } from '../../shared/web/sourceInspection.js';
import type { RecordDeletePreview, RecordPurgeJob } from '../../shared/web/sourceLifecycle.js';
import { appleMailLocalFile, changeAppleMailFile } from '../../db/apple/appleMailFiles.js';
import { changeGmailFile, gmailLocalFile } from '../../db/gmail/gmailFiles.js';
import {
  changeOutlookMailFile,
  outlookMailCloudLink,
  outlookMailLocalFile,
} from '../../db/outlook-mail/outlookMailFiles.js';
import { changeImessageFile, imessageLocalFile } from '../../db/imessage/imessageFiles.js';
import {
  changeWhatsappFile,
  requestWhatsappFile,
  whatsappLocalFile,
  whatsappRetryRefused,
} from '../../db/whatsapp/whatsappFiles.js';
import type { DomainHandlers } from './registry.js';
import { join } from 'node:path';
import { currentMediaFile, currentMediaRecord, obsidianEmbedFile, readContentMedia } from '../../db/contentMedia.js';
import { obsidianVault } from '../../db/obsidian/obsidian.js';
import { openVaultFile } from '../storage/sourceFileSafety.js';
import { overlayMessageDetails, type LiveMessageDetail } from '../reactions/reactionWriters.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ContentRequest = keyof ReturnType<typeof createContentIpc>;

export interface ContentIpcDeps {
  summaryModelKey?: () => string | null;
  platform?: string;
  db: () => Db | null | undefined;
  announceSourceChange?: (accountId: string) => void;
  /**
   * Answers coverage and list reads off the main process (move-list-reads-off-main);
   * asked only once the database is open.
   */
  reader: () => ReaderPort;
  /** Where a source's private copies live (`<userData>/source-files/<source>`). */
  filesRoot: (source: FileSource) => string;
  /** Show a verified copy in Finder. */
  reveal: (path: string) => void;
  chooseExport?: (event: import('electron').IpcMainInvokeEvent, filename: string) => Promise<ExportDestination | null>;
  /** Adjust one summary with live connector state main owns (scope missing, legacy-path status). */
  summary: (summary: InspectionSummary) => InspectionSummary;
  /** Adjust one detail with what only main knows (whether an app opens Obsidian links). */
  detail?: ((detail: InspectionDetail) => InspectionDetail) | undefined;
  /** Adjust each message detail of a live chat history: whether the user can react (add-emoji-reactions-and-picker D2). */
  messageDetail?: LiveMessageDetail | undefined;
  /**
   * Delete from Brief's one acceptance owner on main (SourceControl): the acceptance transaction, the every-window
   * evidence broadcast and the background job. A handler never deletes through the database directly.
   */
  recordPurge?: {
    accept(preview: Pick<RecordDeletePreview, 'recordId' | 'token'>): Promise<RecordPurgeJob>;
    retry(jobId: string): Promise<unknown>;
  };
  /** The original view's image grants (native-email-rendering D3); absent where no full reader runs. */
  emailImages?: EmailImages | undefined;
  /** Start the source's file work again after a Retry. */
  retry: {
    appleMail: () => void;
    gmail: (accountId: string) => void;
    imessage: () => void;
    whatsapp: (accountId: string) => void;
    slack: (accountId: string) => void;
    outlookMail: (accountId: string) => void;
  };
}

/**
 * A window's email image grants go when its page does (code review, native-email-rendering): a main-frame navigation
 * (reload), a crash and closing release them all, with their downloads and frame names.
 */
const emailWindows = new WeakSet<object>();
function watchEmailWindow(sender: import('electron').WebContents, images: EmailImages): void {
  if (emailWindows.has(sender)) return;
  emailWindows.add(sender);
  const id = sender.id;
  sender.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) images.releaseWindow(id);
  });
  sender.on('render-process-gone', () => images.releaseWindow(id));
  sender.once('destroyed', () => images.releaseWindow(id));
}

export function createContentIpc(deps: ContentIpcDeps) {
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  const verifiedDetail = async (
    db: Db,
    id: string,
    read = () => deps.reader().read('inspectContent', id),
  ): Promise<InspectionDetail | null> => {
    // Verify local files first, so a copy that vanished is shown as missing.
    const detail = await read();
    if (!detail) return null;
    await verifyLiveDetailFiles(db, detail, deps.filesRoot);
    const fresh = await read();
    if (need() !== db) return null;
    return fresh && deps.detail ? deps.detail(fresh) : fresh;
  };
  /** A conversation's target and history carry no generation, so these stay fenced on it. */
  const groupRead = async <K extends ReadName>(
    scope: InboxConversationScope,
    name: K,
    ...args: ReadArgs<K>
  ): Promise<ReadResult<K>> => {
    const db = need(),
      before = inboxConversationGeneration(db, scope);
    const result = await deps.reader().read(name, ...args);
    if (need() !== db || before !== inboxConversationGeneration(db, scope))
      throw new Error('inbox-conversations-changed');
    return result;
  };
  return {
    listInboxConversations: async (_e, request) => {
      need();
      const key = isPriorityRowSummaryPage(request) ? deps.summaryModelKey?.() : null;
      if (!key) return deps.reader().read('listInboxConversations', request);
      const page = await deps.reader().read('listInboxConversations', request, key);
      if (page.cachedSummaries && deps.summaryModelKey?.() !== key) {
        const { cachedSummaries: _stale, ...fresh } = page;
        return fresh;
      }
      return page;
    },
    resolveInboxConversationTarget: (_e, request) =>
      groupRead(request.scope, 'resolveInboxConversationTarget', request),
    inboxEmailHistory: (_e, request) => groupRead(request.scope, 'readInboxEmailHistory', request),
    // The Inbox reader's chat history, Sent's included: each message detail gets main's live overlay.
    inboxChatHistory: async (_e, request) => {
      const result = await groupRead(request.scope, 'readInboxChatHistory', request);
      return {
        ...result,
        history: { ...result.history, messages: overlayMessageDetails(result.history.messages, deps.messageDetail) },
      };
    },
    inspectInboxContext: async (_e, request) => {
      const db = need();
      for (let attempt = 0; ; attempt++) {
        const before = inboxConversationGeneration(db, request.scope);
        const detail = await verifiedDetail(db, request.recordId, () =>
          deps.reader().read('inboxContextDetail', request),
        );
        if (need() !== db) return null;
        if (before === inboxConversationGeneration(db, request.scope)) return detail;
        // Read-on-selection and source commits can overtake verification. Requalify
        // rather than presenting an otherwise readable message as unavailable.
        if (attempt === 2) throw new Error('inbox-conversations-changed');
      }
    },
    // Delete from Brief: only the stored record ID and the preview's token reach the owner (strict IPC shapes).
    sourceRecordDelete: async (_e, request) => {
      if (!deps.recordPurge) throw new Error('Delete from Brief is not available');
      const db = need();
      const job = await deps.recordPurge.accept({ recordId: request.recordId, token: request.token });
      // Open lists re-read now (the evidence broadcast already told every window to drop the record). Best effort:
      // the record is already Deleted from Brief, so a failure here must never reject the confirmation.
      try {
        const record = getSourceRecord(db, job.recordId);
        if (record) deps.announceSourceChange?.(record.account_id);
      } catch (error) {
        console.warn(`[purge] list re-read failed after acceptance: ${describeSyncError(error)}`);
      }
      return job;
    },
    retrySourceRecordPurge: async (_e, request) => {
      need();
      if (!deps.recordPurge) throw new Error('Delete from Brief is not available');
      await deps.recordPurge.retry(request.jobId);
    },
    saveSourceFileCopy: async (e, id) => {
      try {
        const file = await resolveSourceFile(need(), deps.filesRoot, id);
        if (!file || !deps.chooseExport) throw new Error('local-file-missing');
        await exportSourceFile(file, (filename) => deps.chooseExport!(e, filename));
      } catch {
        throw new Error('file-export-failed');
      }
    },
    inspectionSummaries: async () => {
      need();
      return (await deps.reader().read('inspectionSummaries')).map(deps.summary);
    },
    inspectContent: (_e, id, scope = undefined) =>
      scope
        ? verifiedDetail(need(), id, () => deps.reader().read('inspectContent', id, { scope }))
        : verifiedDetail(need(), id),
    inspectInboxContent: async (_e, id, mode) => {
      const db = need();
      const before = await deps.reader().read('inspectInboxContent', id, mode);
      if (before.state !== 'available') return before;
      await verifyLiveDetailFiles(db, before.detail, deps.filesRoot);
      const fresh = await deps.reader().read('inspectInboxContent', id, mode);
      if (need() !== db) return { state: 'missing' };
      if (fresh.state !== 'available') return fresh;
      const detail = deps.detail ? deps.detail(fresh.detail) : fresh.detail;
      // The main-owned overlay may observe a lifecycle change; qualify again before delivery.
      const qualified = await deps.reader().read('inspectInboxContent', id, mode);
      if (need() !== db) return { state: 'missing' };
      return qualified.state === 'available' ? { ...qualified, detail } : qualified;
    },
    // A full reader's original view of a mail body (native-email-rendering D2, D8): main prepares the stored HTML,
    // begins the window's image grant, and records the open and the email's image uses. Null for any body the
    // original view does not show (text, not downloaded, unavailable), which keeps its Markdown presentation.
    emailOriginal: async (e, id): Promise<EmailOriginal | null> => {
      const db = need();
      const images = deps.emailImages;
      if (!images) return null;
      const source = await deps.reader().read('emailOriginalSource', id);
      if (!source || source.bodyFormat !== 'html' || (source.bodyStatus !== 'ok' && source.bodyStatus !== 'partial'))
        return null;
      watchEmailWindow(e.sender, images);
      const grant = images.begin(e.sender.id, id, source.source, source.inline);
      let prepared: ReturnType<typeof prepareEmailHtml>;
      try {
        prepared = prepareEmailHtml({
          html: source.body,
          remoteSlot: (url) => grant.remoteSlot(url),
          inlineSlot: (contentId) => grant.inlineSlot(contentId),
        });
      } catch (error) {
        // The renderer never receives this grant: release it, and the reader keeps the Markdown body.
        images.release(e.sender.id, grant.grant);
        console.warn('[email-original] prepare failed:', error instanceof Error ? error.name : 'unknown');
        return null;
      }
      // Recording the open is best effort: a profile busy past the write budget still shows the email.
      const now = Date.now();
      try {
        await writeWithoutHolding(db, () =>
          db.transaction(() => {
            recordEmailOpen(db, id, now);
            recordImageUses(db, id, grant.urlHashes());
          })(),
        );
      } catch {
        console.warn('[email-original] open not recorded');
      }
      const inlineAttachmentIds = source.inline
        .filter((part) => prepared.usedContentIds.includes(part.contentId))
        .map((part) => part.attachmentId);
      return { html: prepared.html, grant: grant.grant, frameName: grant.frameName, inlineAttachmentIds };
    },
    releaseEmailOriginal: async (e, grant) => {
      deps.emailImages?.release(e.sender.id, grant);
    },
    // Brief's own read state: a local choice, never sent to a provider (recordReadState.ts).
    // A small write that waits for the backfill worker's lock without holding the window (writeRetry.ts).
    setRecordRead: async (_e, id, read) => {
      const db = need();
      const found = await writeWithoutHolding(db, () => setRecordRead(db, id, read, Date.now()));
      if (!found) throw new Error('Record not found');
      const record = getSourceRecord(db, id);
      if (record) deps.announceSourceChange?.(record.account_id);
    },
    attachmentAction: async (_e, id, action) => {
      const db = need();
      // An Outlook cloud link is never downloaded: it has no file to reveal, fetch, retry or cancel.
      if (outlookMailCloudLink(db, id)) throw new Error('A cloud link has no file in Brief');
      if (action === 'view') {
        const viewed = await writeWithoutHolding(db, () => markSlackFileViewed(db, id));
        if (!viewed) throw new Error('Slack file is not downloaded');
        return;
      }
      if (action === 'reveal') {
        const file = await resolveSourceFile(db, deps.filesRoot, id).catch((error) => {
          if (error instanceof Error && error.message === 'local-file-missing')
            throw new Error('Local file missing; retry acquisition');
          throw error;
        });
        if (file) {
          if (!file.current()) throw new Error('file-stale');
          deps.reveal(file.path);
          return;
        }
      }
      // An explicit Download records durable intent before starting that account's file lane.
      if (action === 'fetch') {
        const apple = appleMailLocalFile(db, id);
        if (apple) {
          requireSourceOperation(deps.platform ?? process.platform, 'apple-mail', 'reimport');
          changeAppleMailFile(db, id, 'fetch');
          deps.retry.appleMail();
          return;
        }
        const gmail = gmailLocalFile(db, id);
        if (gmail) {
          changeGmailFile(db, id, 'fetch');
          deps.retry.gmail(gmail.account_id);
          return;
        }
        const outlook = outlookMailLocalFile(db, id);
        if (outlook) {
          changeOutlookMailFile(db, id, 'fetch');
          deps.retry.outlookMail(outlook.account_id);
          return;
        }
        const imessage = imessageLocalFile(db, id);
        if (imessage) {
          requireSourceOperation(deps.platform ?? process.platform, 'imessage', 'reimport');
          changeImessageFile(db, id, 'fetch');
          deps.retry.imessage();
          return;
        }
        const slack = slackLocalFile(db, id);
        if (slack) {
          if (requestSlackFile(db, id)) deps.retry.slack(slack.account_id);
          return;
        }
        const whatsapp = whatsappLocalFile(db, id);
        if (!whatsapp) throw new Error('Attachment was removed');
        if (requestWhatsappFile(db, id)) deps.retry.whatsapp(whatsapp.account_id);
        return;
      }
      if (appleMailLocalFile(db, id)) {
        if (action === 'retry') requireSourceOperation(deps.platform ?? process.platform, 'apple-mail', 'reimport');
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeAppleMailFile(db, id, action);
        if (action === 'retry') deps.retry.appleMail();
        return;
      }
      const gmail = gmailLocalFile(db, id);
      if (gmail) {
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeGmailFile(db, id, action);
        if (action === 'retry') deps.retry.gmail(gmail.account_id);
        return;
      }
      const outlook = outlookMailLocalFile(db, id);
      if (outlook) {
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeOutlookMailFile(db, id, action);
        if (action === 'retry') deps.retry.outlookMail(outlook.account_id);
        return;
      }
      if (imessageLocalFile(db, id)) {
        if (action === 'retry') requireSourceOperation(deps.platform ?? process.platform, 'imessage', 'reimport');
        // Reveal shows Brief's verified copy, never the Messages original.
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeImessageFile(db, id, action);
        if (action === 'retry') deps.retry.imessage();
        return;
      }
      const whatsapp = whatsappLocalFile(db, id);
      if (whatsapp) {
        // Media over the helper's limit can never be downloaded: no Retry for it.
        if (action === 'retry' && whatsappRetryRefused(db, id))
          throw new Error('This file is larger than WhatsApp allows Brief to download');
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeWhatsappFile(db, id, action);
        // A Retry is the user asking for this file now: it goes first, whatever its message's age.
        if (action === 'retry') {
          requestWhatsappFile(db, id);
          deps.retry.whatsapp(whatsapp.account_id);
        }
        return;
      }
      const slack = slackLocalFile(db, id);
      if (slack) {
        // A file Slack serves no bytes for (a link, a post) can never be downloaded.
        if (action === 'retry' && slackRetryRefused(db, id))
          throw new Error('Slack has no file to download for this attachment');
        if (action === 'reveal') throw new Error('Local file missing; retry acquisition');
        changeSlackFile(db, id, action);
        // A Retry is the user asking for this file now: it goes first, whatever its message's age (D120).
        if (action === 'retry') {
          requestSlackFile(db, id);
          deps.retry.slack(slack.account_id);
        }
        return;
      }
      // An Obsidian embed (D104): Reveal shows the original in the vault after the same checks as display.
      const embed = obsidianEmbedFile(db, id);
      if (embed) {
        if (action !== 'reveal') throw new Error('An embedded vault file can only be revealed');
        const record = currentMediaRecord(db, embed.recordId);
        const file = record
          ? (currentMediaFile(db, record, id) ??
            readContentMedia(db, embed.recordId)?.files.find((f) => f.relativePath === embed.path))
          : undefined;
        if (!file || file.state !== 'available') throw new Error('This file is not available in the vault right now');
        const vault = obsidianVault(db, embed.accountId);
        if (!vault) throw new Error('This file is not available in the vault right now');
        const checked = await openVaultFile(vault.path, embed.path, {
          device: vault.device,
          inode: embed.inode,
          size: embed.size,
          mtimeNs: embed.mtimeNs,
        });
        await checked.file.close();
        deps.reveal(join(vault.path, embed.path));
        return;
      }
      throw new Error('Attachment was removed');
    },
  } satisfies DomainHandlers;
}
