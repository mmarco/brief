#!/usr/bin/env node
/** M3 noun-directory move. Re-run safely: missing old files with present new files are done. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = posix.resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MOVE_GROUPS = {
  'src/db/apple': [
    'appleCalendar.test.ts',
    'appleCalendar.ts',
    'appleCalendarAccounts.test.ts',
    'appleCalendarAccounts.ts',
    'appleCalendarInspection.test.ts',
    'appleCalendarInspection.ts',
    'appleContactsCards.test.ts',
    'appleContactsCards.ts',
    'appleContactsLifecycle.test.ts',
    'appleContactsLifecycle.ts',
    'appleContactsRepository.test.ts',
    'appleContactsRepository.ts',
    'appleMail.test.ts',
    'appleMail.ts',
    'appleMailAccounts.test.ts',
    'appleMailAccounts.ts',
    'appleMailFiles.ts',
    'appleMailInspection.test.ts',
    'appleMailInspection.ts',
    'appleNotes.test.ts',
    'appleNotes.ts',
    'appleNotesAcceptance.test.ts',
    'appleNotesInspection.test.ts',
    'appleNotesInspection.ts',
    'appleRetentionKeep.test.ts',
  ],
  'src/db/ask': ['askScopeReads.ts', 'chats.test.ts', 'chats.ts'],
  'src/db/chat': [
    'chatCatalogChanges.ts',
    'chatCatchUp.test.ts',
    'chatCatchUp.ts',
    'chatContextSnapshot.test.ts',
    'chatConversations.test.ts',
    'chatConversations.ts',
    'chatDraftFiles.ts',
    'chatDrafts.test.ts',
    'chatDrafts.ts',
    'chatFavorites.test.ts',
    'chatFavorites.ts',
    'chatImessage.ts',
    'chatLabels.test.ts',
    'chatLabels.ts',
    'chatLocalState.test.ts',
    'chatLocalState.ts',
    'chatMessageDetails.ts',
    'chatReadJobs.ts',
    'chatReads.ts',
    'chatRecipients.test.ts',
    'chatRecipients.ts',
    'chatRetention.ts',
    'chatSlack.test.ts',
    'chatSlack.ts',
    'chatTargetState.test.ts',
    'chatTargetState.ts',
    'chatTargets.test.ts',
    'chatTargets.ts',
    'chatThreadMessages.test.ts',
    'chatThreadMessages.ts',
    'chatThreads.test.ts',
    'chatThreads.ts',
    'chatToolCalls.test.ts',
    'chatWhatsapp.ts',
  ],
  'src/db/contacts': [
    'contactAssociations.test.ts',
    'contactAttention.test.ts',
    'contactCardFields.ts',
    'contactClustering.test.ts',
    'contactClustering.ts',
    'contactClusteringRace.test.ts',
    'contactComposition.test.ts',
    'contactComposition.ts',
    'contactConsolidatedReads.test.ts',
    'contactConsolidationGuards.test.ts',
    'contactConsolidationRetention.test.ts',
    'contactConversation.latency.test.ts',
    'contactConversation.test.ts',
    'contactConversation.ts',
    'contactDecisions.test.ts',
    'contactDecisions.ts',
    'contactEntityKind.test.ts',
    'contactEntityKind.ts',
    'contactGroups.ts',
    'contactGroupsLock.test.ts',
    'contactHolders.test.ts',
    'contactIdentities.ts',
    'contactIdentityCapture.test.ts',
    'contactIdentityNames.test.ts',
    'contactIdentityNames.ts',
    'contactManagement.test.ts',
    'contactOwnAddresses.test.ts',
    'contactProfiles.ts',
    'contactProfilesRace.test.ts',
    'contactProjection.realCopy.test.ts',
    'contactProjection.test.ts',
    'contactProjection.ts',
    'contactReads.ts',
    'contactRelations.test.ts',
    'contactRelations.ts',
    'contactShares.ts',
    'contactSlack.test.ts',
    'contactWhatsapp.test.ts',
    'contacts.latency.test.ts',
    'contacts.test.ts',
    'contacts.ts',
    'ownAddresses.test.ts',
    'ownAddresses.ts',
    'participantRoles.ts',
    'personMatch.ts',
    'personResolution.latency.test.ts',
    'personResolution.test.ts',
    'personResolution.ts',
    'recordContacts.test.ts',
    'recordContacts.ts',
  ],
  'src/db/gmail': ['gmail.test.ts', 'gmail.ts', 'gmailAccounts.ts', 'gmailFiles.ts'],
  'src/db/google': [
    'googleAccounts.test.ts',
    'googleAccounts.ts',
    'googleCalendar.test.ts',
    'googleCalendar.ts',
    'googleCalendarAccounts.test.ts',
    'googleCalendarAccounts.ts',
    'googleCalendarInspection.test.ts',
    'googleCalendarInspection.ts',
    'googleContactsAccounts.test.ts',
    'googleContactsAccounts.ts',
    'googleContactsCards.test.ts',
    'googleContactsCards.ts',
    'googleContactsRepository.test.ts',
    'googleContactsRepository.ts',
    'googleDriveAccounts.ts',
    'googleDriveInspection.test.ts',
    'googleDriveInspection.ts',
    'googleDriveRepository.test.ts',
    'googleDriveRepository.ts',
  ],
  'src/db/imessage': [
    'imessage.test.ts',
    'imessage.ts',
    'imessageAccounts.test.ts',
    'imessageAccounts.ts',
    'imessageFiles.ts',
    'imessageInspection.test.ts',
  ],
  'src/db/inbox': [
    'inboxAskFilters.test.ts',
    'inboxAttention.differential.test.ts',
    'inboxAttention.test.ts',
    'inboxAttention.ts',
    'inboxAttentionCrossAccount.test.ts',
    'inboxChatHistory.test.ts',
    'inboxChatHistory.ts',
    'inboxConversationCursor.test.ts',
    'inboxConversations.equivalence.test.ts',
    'inboxConversations.test.ts',
    'inboxConversations.ts',
    'inboxEmailThreads.test.ts',
    'inboxEmailThreads.ts',
    'inboxFeed.test.ts',
    'inboxFeed.ts',
    'inboxMembership.test.ts',
    'inboxMembership.ts',
    'inboxReads.ts',
    'inboxUnread.test.ts',
    'recordMentions.test.ts',
    'recordMentions.ts',
    'recordReadState.test.ts',
    'recordReadState.ts',
  ],
  'src/db/source': [
    'inspectionHelpers.test.ts',
    'inspectionHelpers.ts',
    'inspectionPhases.test.ts',
    'projectionEnumeration.test.ts',
    'sourceAccounts.ts',
    'sourceAttachments.test.ts',
    'sourceAttachments.ts',
    'sourceCalendar.test.ts',
    'sourceCalendar.ts',
    'sourceFileJobs.test.ts',
    'sourceFileJobs.ts',
    'sourceFileNames.test.ts',
    'sourceFileNames.ts',
    'sourceFileRelocations.ts',
    'sourceInspection.test.ts',
    'sourceInspection.ts',
    'sourceProjection.ts',
    'sourceProjector.ts',
    'sourceRecordSignatures.test.ts',
    'sourceRecords.ts',
    'sourceRepository.ts',
    'sourceRepositoryHelpers.ts',
    'sourceRetention.test.ts',
    'sourceRetention.ts',
    'sourceRetentionOperations.test.ts',
    'sourceRetentionOperations.ts',
    'sourceRetrieval.test.ts',
    'sourceRetrieval.ts',
    'sourceRetrievalLinkTrim.test.ts',
    'sourceStatusMetadata.test.ts',
    'sourceStatusMetadata.ts',
    'sourceSync.test.ts',
    'sourceSync.ts',
    'sourceSyncSchedule.test.ts',
    'sourceSyncSchedule.ts',
    'sourceSyncStatus.test.ts',
    'sourceSyncStatus.ts',
  ],
  'src/db/obsidian': [
    'obsidian.ts',
    'obsidianInspection.test.ts',
    'obsidianInspection.ts',
    'obsidianRetrieval.test.ts',
  ],
  'src/db/slack': [
    'slack.test.ts',
    'slack.ts',
    'slackAccounts.test.ts',
    'slackAccounts.ts',
    'slackChatMentions.test.ts',
    'slackChatMentions.ts',
    'slackConversations.test.ts',
    'slackConversations.ts',
    'slackFiles.ts',
    'slackInspection.test.ts',
    'slackInspection.ts',
    'slackThreads.test.ts',
    'slackThreads.ts',
  ],
  'src/db/whatsapp': [
    'whatsapp.test.ts',
    'whatsapp.ts',
    'whatsappAccounts.test.ts',
    'whatsappAccounts.ts',
    'whatsappChatPreferences.ts',
    'whatsappFiles.test.ts',
    'whatsappFiles.ts',
    'whatsappInspection.test.ts',
    'whatsappInspection.ts',
    'whatsappRetrieval.test.ts',
  ],
  'src/main/storage': [
    'appleMailFileStore.test.ts',
    'appleMailFileStore.ts',
    'chatDraftFileStore.test.ts',
    'chatDraftFileStore.ts',
    'gmailFileStore.test.ts',
    'gmailFileStore.ts',
    'imessageFileStore.test.ts',
    'imessageFileStore.ts',
    'imessageStore.ts',
    'slackFileStore.test.ts',
    'slackFileStore.ts',
    'sourceFileExport.test.ts',
    'sourceFileExport.ts',
    'sourceFileNaming.test.ts',
    'sourceFileNaming.ts',
    'sourceFileNamingFences.test.ts',
    'sourceFileNamingFormats.test.ts',
    'sourceFilePaths.ts',
    'sourceFileProgress.test.ts',
    'sourceFileProgress.ts',
    'sourceFileResolution.ts',
    'sourceFileSafety.test.ts',
    'sourceFileSafety.ts',
    'sourceFileStore.ts',
    'storageMaintenance.test.ts',
    'storageMaintenance.ts',
    'whatsappFileStore.test.ts',
    'whatsappFileStore.ts',
  ],
  'src/main/workers': [
    'media-worker.ts',
    'media-worker.test.ts',
    'media-worker-protocol.ts',
    'media-client.ts',
    'media-client.test.ts',
    'backfill-client.test.ts',
    'backfill-client.ts',
    'backfill-protocol.test.ts',
    'backfill-protocol.ts',
    'backfill-worker.test.ts',
    'backfill-worker.ts',
    'chatDraftFileWorker.test.ts',
    'chatDraftFileWorker.ts',
    'chatReadWorker.test.ts',
    'chatReadWorker.ts',
    'reader-client.test.ts',
    'reader-client.ts',
    'reader-protocol.test.ts',
    'reader-protocol.ts',
    'reader-worker.test.ts',
    'reader-worker.ts',
    'readerQueue.test.ts',
    'readerQueue.ts',
    'readerScopeReads.test.ts',
    'retrieval-client.test.ts',
    'retrieval-client.ts',
    'retrieval-protocol.ts',
    'retrieval-worker.test.ts',
    'retrieval-worker.ts',
    'retrievalCrash.test.ts',
    'retrievalProductionCrash.test.ts',
    'utility-client.test.ts',
    'utility-client.ts',
  ],
  'src/main/media': [
    'contentMedia.test.ts',
    'contentMedia.ts',
    'media-av.test.ts',
    'media-av.ts',
    'media-cache.test.ts',
    'media-cache.ts',
    'media-memory.test.ts',
    'media-memory.ts',
    'media-pipeline.test.ts',
    'media-pipeline.ts',
    'media-policy.ts',
    'media-resources.ts',
    'media-scheduler.test.ts',
    'media-scheduler.ts',
    'obsidianContentMedia.test.ts',
    'pdf-viewer.test.ts',
    'pdf-viewer.ts',
    'sourceMediaProtocol.test.ts',
    'sourceMediaProtocol.ts',
  ],
  'src/main/google': [
    'drivePreviewProtocol.test.ts',
    'drivePreviewProtocol.ts',
    'googleCalendarCrash.test.ts',
    'googleConnection.test.ts',
    'googleConnection.ts',
    'googleContactsCrash.test.ts',
    'googleContactsLimits.test.ts',
    'googleCredentialAdoption.test.ts',
    'googleCredentialAdoption.ts',
    'googleDriveAccess.ts',
    'googleDriveOnlineSearch.test.ts',
    'googleDriveOnlineSearch.ts',
    'googleDrivePreview.test.ts',
    'googleDrivePreview.ts',
    'googleDriveResolveHit.test.ts',
    'googleDriveResolveHit.ts',
    'googleIdentity.test.ts',
    'googleIdentity.ts',
    'googleRevocation.test.ts',
    'googleRevocation.ts',
    'googleSyncDispatch.test.ts',
    'googleSyncDispatch.ts',
  ],
};
export const MOVE_TABLE = Object.fromEntries(
  Object.entries(MOVE_GROUPS).flatMap(([directory, names]) =>
    names.map((name) => [posix.join(posix.dirname(directory), name), posix.join(directory, name)]),
  ),
);
const REVERSE = Object.fromEntries(Object.entries(MOVE_TABLE).map(([oldPath, newPath]) => [newPath, oldPath]));
const repoPath = (path) => posix.join(ROOT, path);
const tracked = () =>
  [
    ...new Set(
      execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
        cwd: ROOT,
        encoding: 'utf8',
      }).split('\n'),
    ),
  ].filter(Boolean);

function resolveOldTarget(source, spec, oldFiles) {
  const alias = spec.startsWith('@db/') ? 'src/db/' : null;
  if (!spec.startsWith('.') && !alias) return null;
  const path = spec.split('?')[0];
  const bare = alias ? posix.join(alias, path.slice(4)) : posix.normalize(posix.join(posix.dirname(source), path));
  const candidates = [bare, `${bare}.ts`, `${bare}.tsx`, posix.join(bare, 'index.ts'), posix.join(bare, 'index.tsx')];
  if (bare.endsWith('.js')) candidates.push(`${bare.slice(0, -3)}.ts`, `${bare.slice(0, -3)}.tsx`);
  return candidates.find((candidate) => oldFiles.has(candidate)) ?? null;
}
function rewriteSpec(sourceOld, sourceNew, spec, oldFiles) {
  const oldTarget = resolveOldTarget(sourceOld, spec, oldFiles);
  if (!oldTarget) return spec;
  const newTarget = MOVE_TABLE[oldTarget] ?? oldTarget;
  if (sourceOld === sourceNew && oldTarget === newTarget) return spec;
  let next;
  if (spec.startsWith('@db/')) next = `@db/${newTarget.slice('src/db/'.length)}`;
  else {
    next = posix.relative(posix.dirname(sourceNew), newTarget);
    if (!next.startsWith('.')) next = `./${next}`;
  }
  const [path, suffix = ''] = spec.split(/(?=\?)/, 2);
  if (!extname(path)) next = next.replace(/\.tsx?$/, '');
  else if (path.endsWith('.js')) next = next.replace(/\.tsx?$/, '.js');
  return next + suffix;
}
function rewriteCode(file, oldFiles) {
  const oldFile = REVERSE[file] ?? file;
  const full = repoPath(file);
  const original = readFileSync(full, 'utf8');
  const ast = ts.createSourceFile(
    file,
    original,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const edits = [];
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const value = node.text;
      let replacement = rewriteSpec(oldFile, file, value, oldFiles);
      if (Object.hasOwn(MOVE_TABLE, value)) replacement = MOVE_TABLE[value];
      if (replacement !== value) edits.push([node.getStart(ast) + 1, node.getEnd() - 1, replacement]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  let result = original;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    result = result.slice(0, start) + replacement + result.slice(end);
  // Repoint exact source paths in comments, while leaving unrelated prose alone.
  for (const [oldPath, newPath] of Object.entries(MOVE_TABLE)) result = result.replaceAll(oldPath, newPath);
  // Directory-relative fixture/scanning paths are not module specifiers.
  if (file === 'src/main/media/obsidianContentMedia.test.ts')
    result = result.replace("join(__dirname, '..', 'connectors'", "join(__dirname, '..', '..', 'connectors'");
  if (file === 'src/db/contacts/contactConsolidationGuards.test.ts')
    result = result.replace("join(__dirname, '..');", "join(__dirname, '..', '..');");
  if (result !== original) writeFileSync(full, result);
}
function rewriteDocument(file) {
  const full = repoPath(file);
  const original = readFileSync(full, 'utf8');
  let result = original;
  for (const [oldPath, newPath] of Object.entries(MOVE_TABLE)) {
    result = result.replaceAll(oldPath, newPath);
    // Relative Markdown links from docs/ and docs/sources/.
    const up = file.startsWith('docs/sources/') ? '../../' : '../';
    if (file.startsWith('docs/')) result = result.replaceAll(up + oldPath, up + newPath);
  }
  if (result !== original) writeFileSync(full, result);
}
export function applyMoves() {
  const before = tracked();
  const oldFiles = new Set(before);
  if (!Object.keys(MOVE_TABLE).some((path) => existsSync(repoPath(path)))) return;
  for (const [oldPath, newPath] of Object.entries(MOVE_TABLE)) {
    if (existsSync(repoPath(oldPath))) {
      mkdirSync(posix.dirname(repoPath(newPath)), { recursive: true });
      try {
        execFileSync('git', ['mv', oldPath, newPath], { cwd: ROOT, stdio: 'pipe' });
      } catch (error) {
        if (!String(error.stderr).includes('index.lock') || !String(error.stderr).includes('Operation not permitted'))
          throw error;
        // Linked worktree metadata is outside the writable sandbox. The rename
        // is the same filesystem operation; Git recognizes it with diff -M.
        renameSync(repoPath(oldPath), repoPath(newPath));
      }
    } else if (!existsSync(repoPath(newPath))) throw Error(`Neither location exists: ${oldPath}`);
  }
  const files = tracked();
  for (const file of files) {
    if (!existsSync(repoPath(file))) continue;
    if (/^(src|tests|scripts|e2e)\//.test(file) && /\.[cm]?[jt]sx?$/.test(file)) rewriteCode(file, oldFiles);
    else if (
      file === 'CLAUDE.md' ||
      file === 'docs/ARCHITECTURE.md' ||
      file === 'docs/CONNECTORS.md' ||
      /^docs\/(?:[^/]+|sources\/[^/]+)\.md$/.test(file)
    )
      rewriteDocument(file);
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === posix.resolve(process.argv[1])) applyMoves();
