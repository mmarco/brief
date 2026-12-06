import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../../db';
import { listReusableEmailFiles, selectEmailFiles } from '../../db/email-compose/files';
import { emailComposeTarget, type HeldEmailTarget } from '../../db/email-compose/targets';
import { heldEmailOperation } from '../../db/email-compose/operations';
import { readEmailRevision } from '../../db/email-compose/revisions';
import { nativeJournalForOperation } from '../../db/email-compose/nativeJournal';
import { acceptedGmailSentMessageId, acquiredGmailSentEvidence } from '../../db/email-compose/sentEvidence';
import type { PrivateEmailDraft } from '../../db/email-compose/types';
import type { GmailDraft, GogGmailWriter } from '../../connectors/gmail/gog-writer';
import type { GraphMessage } from '../../connectors/outlook-mail/graph-client';
import type { GraphAttachment, OutlookDraftWriter } from '../../connectors/outlook-mail/graph-writer';
import { extractSavedMailAttachment } from '../../connectors/apple-mail/mail-mime-proof';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftSnapshot,
  RenderedEmail,
  ProviderDraftBinding,
} from '../../shared/node/emailComposeProvider';
import type { ComposeFileOwner } from './files';
import { createProviderFileMaterializer, type ProviderFileStorePort } from './providerFiles';
import { createGmailComposeProvider } from './gmail';
import { createOutlookComposeProvider } from './outlook';
import { createAppleMailNativeProvider, type NativeAppleMailDeps } from './appleMailNative';
import { ownsNativeComparison, verifiedNativeBodyText } from './appleMailBody';
import type { EmailMarkupService } from './markup';

const semantic = (html: string, text: string): string =>
  createHash('sha256')
    .update(JSON.stringify([html, text]))
    .digest('hex');
const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const address = (value: string): string =>
  value
    .replace(/^.*<([^<>]+)>$/, '$1')
    .trim()
    .toLowerCase();
const graphAddresses = (recipients: GraphMessage['toRecipients']): string[] =>
  recipients.map((recipient) => {
    const value = recipient.emailAddress?.address;
    if (!value) throw new Error('outlook-mail-recipient-unavailable');
    return value;
  });

type EmailThread = NonNullable<RenderedEmail['thread']>;
type Header = { name: string; value: string };
type ThreadEvidence =
  | {
      provider: 'gmail';
      threadId: string;
      inReplyTo: string | null;
      references: readonly string[];
      draftId?: string;
      forwardOrigin?: Extract<ProviderDraftBinding, { provider: 'gmail' }>['forwardOrigin'];
    }
  | { provider: 'outlook-mail'; conversationId: string | null; headers: readonly Header[] }
  | { provider: 'apple-mail'; headers: readonly Header[]; nativeForwardCommand: boolean };

const headerValue = (headers: readonly Header[], name: string): string | null =>
  headers.find((header) => header.name.toLowerCase() === name)?.value.trim() ?? null;
const messageIds = (value: string | null): string[] => value?.match(/<[^<>\r\n]+>/g) ?? [];

/** Retain private thread identity only after independently acquired provider proof. */
export function proveProviderThread(
  draft: PrivateEmailDraft,
  expected: EmailThread | null,
  parent: HeldEmailTarget | null,
  evidence: ThreadEvidence,
): EmailThread | null {
  if (
    !expected ||
    !parent ||
    parent.isDraft ||
    draft.parentRecordId !== expected.parentRecordId ||
    draft.kind !== expected.kind ||
    parent.recordId !== expected.parentRecordId ||
    parent.accountId !== draft.accountId ||
    parent.generation !== draft.generation ||
    parent.provider !== draft.provider ||
    parent.payload.source !== evidence.provider ||
    parent.payload.messageId !== expected.nativeParentId
  )
    return null;
  if (evidence.provider === 'gmail') {
    if (expected.kind === 'forward') {
      const origin = evidence.forwardOrigin;
      return origin &&
        origin.nativeParentId === expected.nativeParentId &&
        origin.draftId === evidence.draftId &&
        origin.threadId === evidence.threadId
        ? expected
        : null;
    }
    if (parent.payload.source !== 'gmail' || !parent.payload.threadId || evidence.threadId !== parent.payload.threadId)
      return null;
  } else if (evidence.provider === 'outlook-mail') {
    if (
      parent.payload.source !== 'outlook-mail' ||
      !parent.payload.threadId ||
      evidence.conversationId !== parent.payload.threadId
    )
      return null;
  }
  if (expected.kind === 'forward')
    return evidence.provider === 'apple-mail' && !evidence.nativeForwardCommand ? null : expected;
  if (!expected.inReplyTo) return null;
  const inReplyTo = evidence.provider === 'gmail' ? evidence.inReplyTo : headerValue(evidence.headers, 'in-reply-to');
  const references =
    evidence.provider === 'gmail' ? evidence.references : messageIds(headerValue(evidence.headers, 'references'));
  if (
    inReplyTo !== expected.inReplyTo ||
    !references.includes(expected.inReplyTo) ||
    expected.references.some((id) => !references.includes(id))
  )
    return null;
  return expected;
}

export interface EmailComposeProvidersDeps {
  db(): Db;
  files(): ProviderFileStorePort;
  stagingRoot: string;
  /** Rechecks the account and exact draft generation/revision before private file changes. */
  authorize(owner: ComposeFileOwner): void;
  markup: Pick<EmailMarkupService, 'import' | 'render'> & Partial<Pick<EmailMarkupService, 'normalizeAppleMailHtml'>>;
  gmailWriterFor(owner: ComposeAccountFence, signal: AbortSignal): GogGmailWriter | Promise<GogGmailWriter>;
  gmailDownload(
    owner: ComposeAccountFence,
    messageId: string,
    attachmentId: string,
    path: string,
    signal: AbortSignal,
  ): Promise<void>;
  outlookWriterFor(owner: ComposeAccountFence, signal: AbortSignal): OutlookDraftWriter | Promise<OutlookDraftWriter>;
  outlookDownload(
    owner: ComposeAccountFence,
    messageId: string,
    attachment: GraphAttachment,
    path: string,
    signal: AbortSignal,
  ): Promise<void>;
  /** Durable main-owned private provider revision journal. */
  recordObserved(draft: PrivateEmailDraft, operationId: string, snapshot: ProviderDraftSnapshot | null): Promise<void>;
  apple: Omit<NativeAppleMailDeps, 'materialize'>;
  now?: () => number;
}

/** Concrete adapters bound to one private logical draft and one account generation. */
export function createEmailComposeProviders(deps: EmailComposeProvidersDeps) {
  const privateFiles = createProviderFileMaterializer({
    stagingRoot: deps.stagingRoot,
    files: deps.files,
    authorize: deps.authorize,
    findReusable: (owner, key) => listReusableEmailFiles(deps.db(), owner, key).map((file) => file.id),
  });
  const owner = (draft: PrivateEmailDraft): ComposeFileOwner => ({
    accountId: draft.accountId,
    generation: draft.generation,
    draftId: draft.id,
    revision: draft.revision,
  });
  const canonicalText = async (html: string, draft?: PrivateEmailDraft): Promise<string> => {
    if (draft) {
      const committed = draft.providerRevisionId
        ? readEmailRevision(deps.db(), draft.id, draft.providerRevisionId)?.snapshot
        : null;
      if (committed?.message.html === html) return committed.message.text;
      // Graph supplies HTML only. Exact rendered HTML proves the corresponding readable text,
      // including table cells that a lossy HTML-to-Markdown import cannot reconstruct.
      const prepared = await deps.markup.render(draft.id, draft.revision, draft.fields.markdown);
      if (prepared.kind === 'ok' && prepared.html === html) return prepared.text;
    }
    const imported = await deps.markup.import(html);
    const rendered = await deps.markup.render(`provider-observation-${randomUUID()}`, 1, imported.markdown);
    if (rendered.kind !== 'ok') throw new Error('email-compose-provider-body-unavailable');
    return rendered.text;
  };
  const threadFor = (
    draft: PrivateEmailDraft,
    binding: ProviderDraftBinding,
    evidence: ThreadEvidence,
  ): EmailThread | null => {
    if (!draft.parentRecordId) return null;
    const db = deps.db();
    const operation = heldEmailOperation(db, draft.id);
    const committed = readEmailRevision(db, draft.id, draft.providerRevisionId);
    const candidates = [
      operation?.kind === 'save' && operation.prepared?.thread
        ? { thread: operation.prepared.thread, operationId: operation.id }
        : null,
      committed?.snapshot.message.thread
        ? { thread: committed.snapshot.message.thread, operationId: committed.operationId }
        : null,
    ].filter((item): item is { thread: EmailThread; operationId: string } => item !== null);
    for (const candidate of candidates) {
      const parent = emailComposeTarget(db, candidate.thread.parentRecordId);
      const nativeForwardCommand =
        evidence.provider === 'apple-mail' &&
        nativeJournalForOperation(db, candidate.operationId).some((entry) => {
          const created = entry.candidate;
          return (
            entry.stage !== 'prepared' &&
            !!created &&
            created.provider === 'apple-mail' &&
            binding.provider === 'apple-mail' &&
            created.accountId === binding.accountId &&
            created.generation === binding.generation &&
            created.storeEpoch === binding.storeEpoch &&
            created.nativeAccountId === binding.nativeAccountId &&
            created.mailboxId === binding.mailboxId &&
            created.messageId === binding.messageId
          );
        });
      const proven = proveProviderThread(
        draft,
        candidate.thread,
        parent,
        evidence.provider === 'apple-mail'
          ? { ...evidence, nativeForwardCommand }
          : evidence.provider === 'gmail' && binding.provider === 'gmail'
            ? {
                ...evidence,
                draftId: binding.draftId,
                ...(binding.forwardOrigin ? { forwardOrigin: binding.forwardOrigin } : {}),
              }
            : evidence,
      );
      if (proven) return proven;
    }
    return null;
  };
  return {
    /** Called only by explicit load/import after caller validates revision and lossiness. */
    adoptProviderSnapshot(draft: PrivateEmailDraft, snapshot: ProviderDraftSnapshot): void {
      if (
        draft.accountId !== snapshot.binding.accountId ||
        draft.generation !== snapshot.binding.generation ||
        draft.provider !== snapshot.binding.provider ||
        draft.state !== 'active'
      )
        throw new Error('email-compose-provider-binding');
      const fileOwner = owner(draft);
      deps.authorize(fileOwner);
      selectEmailFiles(
        deps.db(),
        fileOwner,
        snapshot.message.files.map((file) => file.id),
      );
    },
    async providerFor(
      account: ComposeAccountFence,
      draft: PrivateEmailDraft | null,
      signal: AbortSignal,
    ): Promise<EmailComposeProvider> {
      if (
        !draft ||
        draft.accountId !== account.accountId ||
        draft.provider !== account.provider ||
        draft.generation !== account.generation ||
        signal.aborted
      )
        throw new Error('email-compose-draft-fence');
      const fileOwner = owner(draft);
      deps.authorize(fileOwner);
      if (account.provider === 'gmail')
        return createGmailComposeProvider({
          writerFor: deps.gmailWriterFor,
          ...(deps.now ? { now: deps.now } : {}),
          recordObserved: (snapshot) => deps.recordObserved(draft, `observation-${randomUUID()}`, snapshot),
          readSentEvidence: async (attempt, checkSignal) => {
            if (checkSignal.aborted || attempt.logicalDraftId !== draft.id || attempt.accountId !== account.accountId)
              return null;
            return acquiredGmailSentEvidence(deps.db(), draft, attempt.attemptId, (deps.now ?? Date.now)());
          },
          acceptedSentMessageId: async (attempt, checkSignal) => {
            if (checkSignal.aborted || attempt.logicalDraftId !== draft.id || attempt.accountId !== account.accountId)
              return null;
            return acceptedGmailSentMessageId(deps.db(), draft, attempt.attemptId);
          },
          materialize: async (remote: GmailDraft, binding) => {
            const files = await privateFiles.stageObserved(
              fileOwner,
              remote.attachments.map((part) => ({
                name: part.filename,
                mimeType: part.mimeType,
                size: part.size,
                download: (path, downloadSignal) =>
                  deps.gmailDownload(account, remote.messageId, part.attachmentId, path, downloadSignal),
              })),
              signal,
            );
            const html = remote.bodyHtml || escapeHtml(remote.bodyText).replace(/\n/g, '<br>');
            const text = remote.bodyText || (await canonicalText(html));
            return {
              from: remote.from,
              to: remote.to,
              cc: remote.cc,
              bcc: remote.bcc,
              subject: remote.subject,
              html,
              text,
              semanticFingerprint: semantic(html, text),
              files,
              thread: threadFor(draft, binding, {
                provider: 'gmail',
                threadId: remote.threadId,
                inReplyTo: remote.inReplyTo,
                references: remote.references,
              }),
              inReplyTo: remote.inReplyTo?.trim() || null,
            };
          },
        });
      if (account.provider === 'outlook-mail') {
        const writer = await deps.outlookWriterFor(account, signal);
        return createOutlookComposeProvider({
          writer,
          ...(deps.now ? { now: deps.now } : {}),
          recordObserved: (operationId, snapshot) => deps.recordObserved(draft, operationId, snapshot),
          materialize: async (
            remote: GraphMessage,
            remoteFiles: readonly GraphAttachment[],
          ): Promise<RenderedEmail> => {
            const files = await privateFiles.stageObserved(
              fileOwner,
              remoteFiles.map((part) => ({
                name: part.name,
                mimeType: part.contentType || 'application/octet-stream',
                size: part.size,
                download: (path, downloadSignal) =>
                  deps.outlookDownload(account, remote.id, part, path, downloadSignal),
              })),
              signal,
            );
            const text =
              remote.body.contentType === 'text'
                ? remote.body.content
                : await canonicalText(remote.body.content, draft);
            const html =
              remote.body.contentType === 'html' ? remote.body.content : escapeHtml(text).replace(/\n/g, '<br>');
            return {
              from: remote.from?.emailAddress?.address ?? '',
              to: graphAddresses(remote.toRecipients),
              cc: graphAddresses(remote.ccRecipients),
              bcc: graphAddresses(remote.bccRecipients),
              subject: remote.subject ?? '',
              html,
              text,
              semanticFingerprint: semantic(html, text),
              files,
              thread: threadFor(
                draft,
                {
                  provider: 'outlook-mail',
                  accountId: account.accountId,
                  generation: account.generation,
                  messageId: remote.id,
                },
                {
                  provider: 'outlook-mail',
                  conversationId: remote.conversationId,
                  headers: remote.internetMessageHeaders ?? [],
                },
              ),
              inReplyTo: headerValue(remote.internetMessageHeaders ?? [], 'in-reply-to') || null,
            };
          },
        });
      }
      if (account.provider === 'apple-mail') {
        const nativeEvidence = () => {
          const db = deps.db();
          const operation = heldEmailOperation(db, draft.id);
          const committed = readEmailRevision(db, draft.id, draft.providerRevisionId);
          const operationIds = new Set(
            [operation?.kind === 'save' ? operation.id : null, committed?.operationId].filter((id): id is string =>
              Boolean(id),
            ),
          );
          return {
            operation,
            committed,
            entries: [...operationIds].flatMap((id) => nativeJournalForOperation(db, id)),
          };
        };
        return createAppleMailNativeProvider({
          ...deps.apple,
          normalizeHtml: async (html, binding) => {
            const context = nativeEvidence();
            return ownsNativeComparison(draft, binding, context.entries) && deps.markup.normalizeAppleMailHtml
              ? deps.markup.normalizeAppleMailHtml(html)
              : html;
          },
          materialize: async (
            { binding, envelope, sourcePath, mime, comparisonHtml },
            readSignal,
          ): Promise<RenderedEmail> => {
            const files = await privateFiles.stageObserved(
              fileOwner,
              mime.attachments.map((part, index) => ({
                name: part.name,
                mimeType: part.mimeType,
                size: part.size,
                sha256: part.sha256,
                download: (path, downloadSignal) =>
                  extractSavedMailAttachment(sourcePath, mime, index, path, downloadSignal),
              })),
              readSignal,
            );
            const from = address(envelope.participants.find((part) => part.role === 'sender')?.value ?? '');
            const recipients = (role: 'to' | 'cc' | 'bcc') =>
              envelope.participants.filter((part) => part.role === role).map((part) => address(part.value));
            const html = mime.mimeType === 'text/html' ? mime.body : escapeHtml(mime.body).replace(/\n/g, '<br>');
            const context = nativeEvidence();
            const committed = context.committed?.snapshot;
            const provenText = verifiedNativeBodyText({
              owned: ownsNativeComparison(draft, binding, context.entries),
              comparisonHtml,
              rawHtml: html,
              sourceSha256: mime.sourceSha256,
              prepared: context.operation?.kind === 'save' ? context.operation.prepared : null,
              committed: committed?.revision ? { revision: committed.revision, message: committed.message } : null,
            });
            const text =
              mime.mimeType === 'text/plain' ? mime.body : (provenText ?? (await canonicalText(comparisonHtml)));
            return {
              from,
              to: recipients('to'),
              cc: recipients('cc'),
              bcc: recipients('bcc'),
              subject: envelope.subject,
              html,
              text,
              semanticFingerprint: semantic(mime.mimeType === 'text/html' ? comparisonHtml : html, text),
              files,
              thread: threadFor(draft, binding, {
                provider: 'apple-mail',
                headers: mime.headers,
                nativeForwardCommand: false,
              }),
              inReplyTo: headerValue(mime.headers, 'in-reply-to') || null,
            };
          },
        });
      }
      throw new Error('email-compose-provider-unavailable');
    },
  };
}
