/**
 * The Apple Mail compose provider on the browser path (add-browser-session-sources task 10.4, D6): drafts and sends
 * through the account's iCloud Mail session, with no Mail app, no IMAP and no SMTP.
 *
 * - A draft's binding is the `apple-mail` variant with the iCloud store key: its message is the draft's UID in Drafts.
 *   Each save gives a new UID; Brief's logical draft stays the same.
 * - Each save is confirmed from the raw message that iCloud Mail stores, not from the page's answer: the recipients,
 *   the subject and the stored-MIME fidelity check (text, links, formatting, quotation and exact files).
 * - A save of a held draft replaces it as the web app does (`draftGuid`). iCloud Mail then removes the earlier draft;
 *   it does not keep it in Deleted Messages (seen 2026-12-07). Brief records the earlier snapshot in its private
 *   journal before the save.
 * - A send goes through the writer's `runWriteStep`: recipient read-back, 1 dispatch, confirmation in Sent Messages.
 *   An uncertain outcome is never sent again.
 */
import { createHash } from 'node:crypto';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
  ProviderDraftSnapshot,
  ProviderRevision,
  RenderedEmail,
  VerifiedComposeFile,
} from '../../shared/node/emailComposeProvider';
import { validateProviderBinding } from '../../shared/node/emailComposeProvider';
import type { ComposeCapabilities } from '../../shared/web/emailCompose';
import { readStoredMessage, type StoredMessage } from '../../connectors/apple-mail/browser/storedMessage';
import { storedFidelity } from '../../connectors/apple-mail/browser/fidelity';
import type { IcloudMailBrowserWriter } from '../../connectors/apple-mail/browser/writer';
import { ICLOUD_MAIL_STORE_EPOCH } from '../../db/apple/appleMailAccounts';

/** What the provider uses of the iCloud Mail writer. */
export type IcloudComposeWriter = Pick<
  IcloudMailBrowserWriter,
  'from' | 'uploadFile' | 'saveDraft' | 'raw' | 'discard' | 'send' | 'sentUid'
>;

export interface IcloudMailComposeProviderDeps {
  writer: IcloudComposeWriter;
  /** The Apple Account's address: the account of every binding. */
  accountAddress: string;
  /** Main's private file store copies the stored files before a snapshot is exposed. */
  materialize(stored: StoredMessage, binding: IcloudBinding): Promise<RenderedEmail>;
  /** The bytes of a verified private file. */
  readFile(file: VerifiedComposeFile): Promise<Buffer>;
  /** Durable private observation, completed before the first provider mutation. */
  recordObserved(operationId: string, snapshot: ProviderDraftSnapshot | null): Promise<void>;
  /** True once the stored-MIME fidelity check passed on a real account (task 15.8). */
  fidelityVerified: boolean;
  now?: () => number;
}

export type IcloudBinding = Extract<ProviderDraftBinding, { provider: 'apple-mail' }>;

/** The largest set of files a draft takes, as the web app allows without Mail Drop. */
const MAX_FILE_BYTES = 20_000_000;
const DRAFTS = 'Drafts';

/**
 * The stored-MIME fidelity check passed on the owner's real iCloud account on 2026-12-07 (task 15.8,
 * docs/validation/browser-session-icloud.md): a formatted draft with a link, a list, a quotation and a binary file, and
 * its sent copy, kept every checked feature and the exact file bytes. Set it to false if a later check fails.
 */
export const ICLOUD_MAIL_FIDELITY_VERIFIED = true;

export const ICLOUD_MAIL_FIDELITY_UNVERIFIED =
  'iCloud Mail draft fidelity has not been verified, so Apple Mail composition is not available';

/** What Apple Mail composition offers on the browser path. */
export function icloudMailCapabilities(fidelityVerified: boolean): ComposeCapabilities {
  return fidelityVerified
    ? // Forward needs the original's files, and an imported draft has no proven identity: neither is offered.
      { newMessage: true, reply: true, replyAll: true, forward: false, editDraft: false, unavailableReason: null }
    : {
        newMessage: false,
        reply: false,
        replyAll: false,
        forward: false,
        editDraft: false,
        unavailableReason: ICLOUD_MAIL_FIDELITY_UNVERIFIED,
      };
}

export function icloudBinding(fence: ComposeAccountFence, address: string, uid: number): IcloudBinding {
  return {
    provider: 'apple-mail',
    accountId: fence.accountId,
    generation: fence.generation,
    storeEpoch: ICLOUD_MAIL_STORE_EPOCH,
    nativeAccountId: address,
    mailboxId: DRAFTS,
    messageId: String(uid),
  };
}

const ownedBy = (address: string, binding: ProviderDraftBinding | null): binding is IcloudBinding =>
  !!binding &&
  binding.provider === 'apple-mail' &&
  binding.nativeAccountId === address &&
  binding.storeEpoch === ICLOUD_MAIL_STORE_EPOCH &&
  binding.mailboxId === DRAFTS &&
  /^\d+$/.test(binding.messageId);
const uidOf = (binding: IcloudBinding): number => Number(binding.messageId);
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const sameRevision = (expected: ProviderRevision | null, current: ProviderDraftSnapshot): boolean =>
  expected?.provider === 'apple-mail' &&
  expected.token === current.revision.token &&
  expected.semanticFingerprint === current.revision.semanticFingerprint;
const lower = (values: readonly string[]): string => JSON.stringify(values.map((v) => v.toLowerCase()).sort());

/** A failure that stopped before anything changed at iCloud Mail: the page or the session was not usable. */
function notStartedCode(error: unknown): string | null {
  const name = (error as Error | undefined)?.name;
  if (name === 'BrowserSignInNeededError' || name === 'AccountNotUsableError' || name === 'BrowserLeaseDeniedError')
    return 'sign-in-needed';
  if (name === 'ChromeUnavailableError') return 'browser-unavailable';
  return null;
}
const failureCode = (error: unknown): string =>
  notStartedCode(error) ??
  ((error as Error | undefined)?.name === 'BrowserNeedsUpdateError' ? 'needs-update' : 'icloud-mail-unavailable');

export function createIcloudMailComposeProvider(deps: IcloudMailComposeProviderDeps): EmailComposeProvider {
  const now = deps.now ?? Date.now;
  const owned = (binding: ProviderDraftBinding | null): binding is IcloudBinding =>
    ownedBy(deps.accountAddress, binding);

  async function snapshot(binding: IcloudBinding): Promise<ProviderDraftSnapshot | null> {
    const raw = await deps.writer.raw(uidOf(binding));
    if (raw === null) return null;
    const stored = readStoredMessage(raw);
    return {
      binding,
      revision: {
        provider: 'apple-mail',
        token: `icloud:${binding.messageId}:${stored.messageId ?? ''}`,
        semanticFingerprint: sha(raw),
      },
      message: await deps.materialize(stored, binding),
    };
  }

  /** The stored draft keeps what Brief meant to save. */
  function verified(after: ProviderDraftSnapshot, wanted: RenderedEmail): boolean {
    const got = after.message;
    return (
      lower(got.to) === lower(wanted.to) &&
      lower(got.cc) === lower(wanted.cc) &&
      lower(got.bcc) === lower(wanted.bcc) &&
      got.subject === wanted.subject &&
      storedFidelity({ html: wanted.html, files: wanted.files }, { html: got.html, files: got.files }).ok
    );
  }

  const capabilities = (): ComposeCapabilities => icloudMailCapabilities(deps.fidelityVerified);

  return {
    capabilities,
    async readDraft(binding) {
      if (!owned(binding)) return { kind: 'unavailable', code: 'icloud-mail-binding-invalid' };
      try {
        const current = await snapshot(binding);
        return current ? { kind: 'found', snapshot: current } : { kind: 'gone' };
      } catch (error) {
        return { kind: 'unavailable', code: failureCode(error) };
      }
    },
    async saveDraft(input, signal) {
      if (!deps.fidelityVerified) return { kind: 'unavailable', code: 'icloud-mail-fidelity-unverified' };
      if (
        input.provider !== 'apple-mail' ||
        (input.binding && (!owned(input.binding) || !validateProviderBinding(input, input.binding).ok))
      )
        return { kind: 'unavailable', code: 'icloud-mail-binding-invalid' };
      if (input.message.files.reduce((sum, f) => sum + f.size, 0) > MAX_FILE_BYTES)
        return { kind: 'unavailable', code: 'icloud-mail-file-too-large' };
      const thread = input.message.thread;
      if (thread?.kind === 'forward') return { kind: 'unavailable', code: 'icloud-mail-forward-unsupported' };
      if (thread && !thread.inReplyTo) return { kind: 'unavailable', code: 'icloud-mail-reply-parent-unknown' };
      const binding = input.binding as IcloudBinding | null;
      let mutationStarted = false;
      let candidate: IcloudBinding | null = null;
      try {
        let before: ProviderDraftSnapshot | null = null;
        if (binding) {
          before = await snapshot(binding);
          if (!before) return { kind: 'gone' };
          if (!sameRevision(input.expectedRevision, before))
            return { kind: 'conflict', current: before, candidate: null };
        } else if (input.expectedRevision) return { kind: 'unavailable', code: 'icloud-mail-binding-invalid' };
        // Only the account's iCloud Mail address sends.
        if ((await deps.writer.from()).toLowerCase() !== input.message.from.toLowerCase())
          return { kind: 'unavailable', code: 'icloud-mail-from-mismatch' };
        if (signal.aborted) return { kind: 'unavailable', code: 'icloud-mail-cancelled' };
        await deps.recordObserved(input.operationId, before);
        // A file part is held for the next save only: an upload changes no mailbox.
        const attachments = [];
        for (const file of input.message.files)
          attachments.push(
            await deps.writer.uploadFile({
              name: file.name,
              mimeType: file.mimeType,
              bytes: await deps.readFile(file),
            }),
          );
        if (signal.aborted) return { kind: 'unavailable', code: 'icloud-mail-cancelled' };
        mutationStarted = true;
        const saved = await deps.writer.saveDraft(
          {
            to: [...input.message.to],
            cc: [...input.message.cc],
            bcc: [...input.message.bcc],
            subject: input.message.subject,
            text: input.message.text,
            html: input.message.html,
            attachments,
          },
          {
            ...(binding ? { replaces: uidOf(binding) } : {}),
            ...(thread
              ? {
                  reply: {
                    folder: '',
                    uid: 0,
                    messageId: thread.inReplyTo,
                    references: thread.references.length > 0 ? [...thread.references] : [thread.inReplyTo!],
                  },
                }
              : {}),
          },
        );
        candidate = icloudBinding(input, deps.accountAddress, saved.uid);
        const after = await snapshot(candidate);
        if (!after) return { kind: 'unknown', operationId: input.operationId, candidate };
        if (input.stageForAttempt) await deps.recordObserved(input.operationId, after);
        if (!verified(after, input.message)) return { kind: 'unavailable', code: 'icloud-mail-fidelity' };
        return { kind: 'saved', snapshot: after };
      } catch (error) {
        const code = notStartedCode(error);
        if (code && !candidate) return { kind: 'unavailable', code };
        if (mutationStarted) return { kind: 'unknown', operationId: input.operationId, candidate };
        return { kind: 'unavailable', code: failureCode(error) };
      }
    },
    async discardDraft(input, signal) {
      if (input.provider !== 'apple-mail' || !owned(input.binding) || !validateProviderBinding(input, input.binding).ok)
        return { kind: 'unavailable', code: 'icloud-mail-binding-invalid' };
      let mutationStarted = false;
      try {
        const before = await snapshot(input.binding);
        if (!before || !sameRevision(input.expectedRevision, before)) return { kind: 'conflict', current: before };
        if (signal.aborted) return { kind: 'unavailable', code: 'icloud-mail-cancelled' };
        await deps.recordObserved(input.operationId, before);
        mutationStarted = true;
        const result = await deps.writer.discard(uidOf(input.binding));
        if (result === 'discarded') return { kind: 'discarded' };
        // Another draft shares the thread in Drafts: nothing moved, and nothing is moved that Brief does not own.
        if (result === 'not-alone') return { kind: 'unavailable', code: 'icloud-mail-discard-shared-thread' };
        return { kind: 'conflict', current: null };
      } catch (error) {
        const code = notStartedCode(error);
        if (code) return { kind: 'unavailable', code };
        return mutationStarted
          ? { kind: 'unknown', operationId: input.operationId }
          : { kind: 'unavailable', code: failureCode(error) };
      }
    },
    async dispatch(input, signal) {
      if (input.provider !== 'apple-mail' || !owned(input.binding) || !validateProviderBinding(input, input.binding).ok)
        return { kind: 'not-sent', code: 'icloud-mail-binding-invalid' };
      if (!deps.fidelityVerified) return { kind: 'not-sent', code: 'icloud-mail-fidelity-unverified' };
      let mutationStarted = false;
      try {
        const before = await snapshot(input.binding);
        if (
          !before ||
          !sameRevision(input.expectedRevision, before) ||
          input.messageFingerprint !== input.message.semanticFingerprint
        )
          return { kind: 'conflict', current: before };
        if (signal.aborted) return { kind: 'not-sent', code: 'icloud-mail-cancelled' };
        await deps.recordObserved(input.operationId, before);
        mutationStarted = true;
        const sent = await deps.writer.send(uidOf(input.binding), {
          to: [...input.message.to],
          cc: [...input.message.cc],
          bcc: [...input.message.bcc],
        });
        if (sent.outcome.kind === 'not-sent') return { kind: 'not-sent', code: sent.outcome.reason };
        if (sent.outcome.kind === 'sent-confirmed' && sent.sentUid !== null)
          return {
            kind: 'sent-confirmed',
            evidence: { nativeMessageId: `Sent Messages/${sent.sentUid}`, observedAt: now() },
          };
        return { kind: 'unknown' };
      } catch (error) {
        const code = notStartedCode(error);
        if (code) return { kind: 'not-sent', code };
        return mutationStarted ? { kind: 'unknown' } : { kind: 'not-sent', code: failureCode(error) };
      }
    },
    async checkOutcome(attempt) {
      if (
        attempt.provider !== 'apple-mail' ||
        !owned(attempt.binding) ||
        !validateProviderBinding(attempt, attempt.binding).ok
      )
        return { kind: 'unknown' };
      try {
        // A draft still in Drafts proves nothing; a sent copy with the draft's Message-ID confirms the send.
        if ((await deps.writer.raw(uidOf(attempt.binding))) !== null) return { kind: 'unknown' };
        const messageId = /^icloud:\d+:(.+)$/.exec(attempt.expectedRevision.token)?.[1];
        if (!messageId) return { kind: 'unknown' };
        const sentUid = await deps.writer.sentUid(messageId, now() - 7 * 86_400_000);
        return sentUid === null
          ? { kind: 'unknown' }
          : { kind: 'sent-confirmed', evidence: { nativeMessageId: `Sent Messages/${sentUid}`, observedAt: now() } };
      } catch {
        return { kind: 'unknown' };
      }
    },
  };
}
