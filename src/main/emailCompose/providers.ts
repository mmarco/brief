import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../../db';
import { listReusableEmailFiles, selectEmailFiles } from '../../db/email-compose/files';
import { emailComposeTarget, type HeldEmailTarget } from '../../db/email-compose/targets';
import { heldEmailOperation } from '../../db/email-compose/operations';
import { readEmailRevision } from '../../db/email-compose/revisions';
import { acceptedGmailSentMessageId, acquiredGmailSentEvidence } from '../../db/email-compose/sentEvidence';
import type { PrivateEmailDraft } from '../../db/email-compose/types';
import type { GmailDraft, GmailDraftWriter } from '../../connectors/gmail/draft-writer';
import type { GraphAttachment, GraphMessage, OutlookDraftWriter } from '../../connectors/outlook-mail/types';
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
import { createIcloudMailComposeProvider, type IcloudComposeWriter } from './icloudMail';
import { readFile, writeFile } from 'node:fs/promises';
import type { EmailMarkupService } from './markup';

const semantic = (html: string, text: string): string =>
  createHash('sha256')
    .update(JSON.stringify([html, text]))
    .digest('hex');
const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** iCloud wraps the saved fragment. Ignore one exact pair only for the message fingerprint. */
function icloudDraftBody(html: string): string {
  const start = '<html><body>';
  const end = '</body></html>';
  return html.startsWith(start) && html.endsWith(end) ? html.slice(start.length, -end.length) : html;
}

/** Exchange adds this inert document around the saved body. Compare the inner markup without changing it. */
const outlookDraftBody = (html: string): string =>
  /^<html><head>\s*<meta http-equiv="Content-Type" content="text\/html; charset=utf-8"><\/head><body>([\s\S]*)<\/body><\/html>\s*$/i.exec(
    html,
  )?.[1] ?? html;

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
  | { provider: 'apple-mail'; headers: readonly Header[] };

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
  // An iCloud Mail draft has no provider proof of its forwarded original.
  if (expected.kind === 'forward') return evidence.provider === 'apple-mail' ? null : expected;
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
  markup: Pick<EmailMarkupService, 'import' | 'render' | 'shape'>;
  gmailWriterFor(owner: ComposeAccountFence, signal: AbortSignal): GmailDraftWriter | Promise<GmailDraftWriter>;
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
  /** Apple Mail on the browser path (add-browser-session-sources task 10.4): the account's iCloud Mail writer. */
  icloud?: {
    writerFor(owner: ComposeAccountFence, signal: AbortSignal): IcloudComposeWriter | Promise<IcloudComposeWriter>;
    /** The Apple Account's address of the compose account. */
    accountAddress(owner: ComposeAccountFence): string;
    /** True once the stored-MIME fidelity check passed on a real account (task 15.8). */
    fidelityVerified: boolean;
  };
  now?: () => number;
}

/** Concrete adapters bound to one private logical draft and one account generation. */
export function createEmailComposeProviders(deps: EmailComposeProvidersDeps) {
  const privateFiles = createProviderFileMaterializer({
    stagingRoot: deps.stagingRoot,
    files: deps.files,
    authorize: deps.authorize,
    // An observation is fenced by its draft, account and generation; the draft's local revision may be newer.
    findReusable: ({ revision: _revision, ...draft }, key) =>
      listReusableEmailFiles(deps.db(), draft, key).map((file) => file.id),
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
  /**
   * Gmail's compose form does not keep the HTML that Brief pasted (see `emailHtmlShape`). An exact comparison then
   * refused every send (`email-compose-stage-conflict`). The body is the draft's own when both have the same shape:
   * the result is then the draft's rendered HTML and text. Any other body stays as Gmail gave it, and is a conflict as
   * before.
   */
  const ownGmailBody = async (
    html: string,
    draft: PrivateEmailDraft,
  ): Promise<{ html: string; text: string } | null> => {
    const prepared = await deps.markup.render(draft.id, draft.revision, draft.fields.markdown);
    if (prepared.kind !== 'ok' || prepared.html === html) return null;
    const [observed, own] = await Promise.all([deps.markup.shape(html), deps.markup.shape(prepared.html)]);
    return observed === own ? { html: prepared.html, text: prepared.text } : null;
  };
  const threadFor = (
    draft: PrivateEmailDraft,
    binding: ProviderDraftBinding,
    evidence: ThreadEvidence,
  ): EmailThread | null => {
    const replyParentRecordId =
      draft.savePolicy === 'local' && draft.kind === 'draft' ? draft.replyParentRecordId : null;
    if (!draft.parentRecordId && !replyParentRecordId) return null;
    const effectiveDraft = replyParentRecordId
      ? { ...draft, kind: 'reply' as const, parentRecordId: replyParentRecordId }
      : draft;
    const db = deps.db();
    const operation = heldEmailOperation(db, draft.id);
    const committed = readEmailRevision(db, draft.id, draft.providerRevisionId);
    const candidates = [
      operation?.kind === 'save' ? operation.prepared?.thread : null,
      committed?.snapshot.message.thread,
    ].filter((thread): thread is EmailThread => !!thread);
    for (const thread of candidates) {
      const parent = emailComposeTarget(db, thread.parentRecordId);
      const proven = proveProviderThread(
        effectiveDraft,
        thread,
        parent,
        evidence.provider === 'gmail' && binding.provider === 'gmail'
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
      // The provider reads its own draft back during a save, which takes seconds on the browser path, while the user
      // can type: its reads are observations of this revision, and a newer local revision does not fence them.
      const fileOwner: ComposeFileOwner = { ...owner(draft), observation: true };
      deps.authorize(fileOwner);
      if (account.provider === 'gmail')
        return createGmailComposeProvider({
          writerFor: deps.gmailWriterFor,
          ...(deps.now ? { now: deps.now } : {}),
          recordObserved: (snapshot, operationId) =>
            deps.recordObserved(draft, operationId ?? `observation-${randomUUID()}`, snapshot),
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
            const observed = remote.bodyHtml || escapeHtml(remote.bodyText).replace(/\n/g, '<br>');
            const own = remote.bodyHtml ? await ownGmailBody(observed, draft) : null;
            const html = own?.html ?? observed;
            // Gmail's compose form makes the text form itself, without the "> " marks of a quotation. As for Outlook,
            // the draft's own HTML proves Brief's readable text.
            const text =
              own?.text ??
              (remote.bodyHtml ? await canonicalText(html, draft) : remote.bodyText || (await canonicalText(html)));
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
                // Exchange attachment metadata can include storage overhead. The materializer checks the bytes.
                download: (path, downloadSignal) =>
                  deps.outlookDownload(account, remote.id, part, path, downloadSignal),
              })),
              signal,
            );
            const body = outlookDraftBody(remote.body.content);
            const text = remote.body.contentType === 'text' ? remote.body.content : await canonicalText(body, draft);
            const html = remote.body.contentType === 'html' ? body : escapeHtml(text).replace(/\n/g, '<br>');
            const from =
              remote.from?.emailAddress?.address ||
              remote.sender?.emailAddress?.address ||
              (await writer.verifyAccount()).mail ||
              '';
            return {
              from,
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
      if (account.provider === 'apple-mail' && deps.icloud) {
        const icloud = deps.icloud;
        return createIcloudMailComposeProvider({
          writer: await icloud.writerFor(account, signal),
          accountAddress: icloud.accountAddress(account),
          fidelityVerified: icloud.fidelityVerified,
          ...(deps.now ? { now: deps.now } : {}),
          readFile: (file) => readFile(file.path),
          recordObserved: (operationId, snapshot) => deps.recordObserved(draft, operationId, snapshot),
          materialize: async (stored, binding): Promise<RenderedEmail> => {
            const files = await privateFiles.stageObserved(
              fileOwner,
              stored.files.map((part) => ({
                name: part.name,
                mimeType: part.mimeType || 'application/octet-stream',
                size: part.size,
                sha256: part.sha256,
                download: (path) => writeFile(path, part.bytes, { mode: 0o600 }),
              })),
              signal,
            );
            const html = stored.html || escapeHtml(stored.text).replace(/\n/g, '<br>');
            const text = stored.text || (await canonicalText(html, draft));
            const headers = [
              ...(stored.inReplyTo ? [{ name: 'In-Reply-To', value: stored.inReplyTo }] : []),
              ...(stored.references.length ? [{ name: 'References', value: stored.references.join(' ') }] : []),
            ];
            return {
              from: stored.from ?? '',
              to: stored.to,
              cc: stored.cc,
              bcc: stored.bcc,
              subject: stored.subject,
              html,
              text,
              semanticFingerprint: semantic(icloudDraftBody(html), text),
              files,
              thread: threadFor(draft, binding, { provider: 'apple-mail', headers }),
              inReplyTo: stored.inReplyTo,
            };
          },
        });
      }
      throw new Error('email-compose-provider-unavailable');
    },
  };
}
