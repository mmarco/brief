import { createHash } from 'node:crypto';
import type {
  EmailComposeProvider,
  ProviderDraftBinding,
  ProviderDraftSnapshot,
  ProviderRevision,
  RenderedEmail,
  VerifiedComposeFile,
} from '../../shared/node/emailComposeProvider';
import { validateProviderBinding } from '../../shared/node/emailComposeProvider';
import {
  OutlookCreatedDraftError,
  OutlookGraphError,
  OutlookWriteNotStartedError,
  type GraphAttachment,
  type GraphMessage,
  type OutlookDraftWriter,
} from '../../connectors/outlook-mail/types';

export interface OutlookComposeProviderDeps {
  writer: OutlookDraftWriter;
  /** Main-owned private file store copies provider attachments before exposing a draft snapshot. */
  materialize(message: GraphMessage, attachments: readonly GraphAttachment[]): Promise<RenderedEmail>;
  /** Durable private observation, completed before the first provider mutation. */
  recordObserved(operationId: string, snapshot: ProviderDraftSnapshot | null): Promise<void>;
  now?: () => number;
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const providerFingerprint = (message: GraphMessage, files: readonly GraphAttachment[], staged = false): string =>
  hash({
    id: message.id,
    from: message.from?.emailAddress?.address ?? message.sender?.emailAddress?.address ?? null,
    to: message.toRecipients.map((r) => r.emailAddress?.address ?? null),
    cc: message.ccRecipients.map((r) => r.emailAddress?.address ?? null),
    bcc: message.bccRecipients.map((r) => r.emailAddress?.address ?? null),
    subject: message.subject,
    body: message.body,
    ...(staged
      ? {
          conversationId: message.conversationId,
          replyHeaders: (message.internetMessageHeaders ?? []).filter((header) =>
            ['in-reply-to', 'references'].includes(header.name.toLowerCase()),
          ),
        }
      : {}),
    attachments: files
      .map((f) => [f.id, f.name, f.size, f.contentType])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  });
const fileSignature = (files: readonly VerifiedComposeFile[]): string =>
  hash(files.map((f) => [f.id, f.name, f.size, f.sha256]));
const matchesRendered = (actual: RenderedEmail, desired: RenderedEmail): boolean =>
  actual.from.toLowerCase() === desired.from.toLowerCase() &&
  hash(actual.to.map((value) => value.toLowerCase())) === hash(desired.to.map((value) => value.toLowerCase())) &&
  hash(actual.cc.map((value) => value.toLowerCase())) === hash(desired.cc.map((value) => value.toLowerCase())) &&
  hash(actual.bcc.map((value) => value.toLowerCase())) === hash(desired.bcc.map((value) => value.toLowerCase())) &&
  actual.subject === desired.subject &&
  actual.html === desired.html &&
  hash(actual.files.map((file) => [file.name, file.size, file.sha256])) ===
    hash(desired.files.map((file) => [file.name, file.size, file.sha256]));
const sameRevision = (expected: ProviderRevision | null, current: ProviderDraftSnapshot): boolean =>
  expected?.provider === 'outlook-mail' &&
  expected.token === current.revision.token &&
  expected.semanticFingerprint === current.revision.semanticFingerprint;
const code = (error: unknown): string =>
  error instanceof OutlookGraphError || error instanceof OutlookWriteNotStartedError
    ? error.code
    : 'outlook-mail-unavailable';
/** A write that stopped before anything changed at Outlook (the browser path): never an unknown outcome. */
const notStarted = (error: unknown): error is OutlookWriteNotStartedError =>
  error instanceof OutlookWriteNotStartedError;
const conflict = (error: unknown): boolean =>
  error instanceof OutlookGraphError &&
  (error.code === 'outlook-mail-conflict' || error.code === 'outlook-mail-not-draft');
const owned = (binding: ProviderDraftBinding): binding is Extract<ProviderDraftBinding, { provider: 'outlook-mail' }> =>
  binding.provider === 'outlook-mail' && Boolean(binding.messageId);

export function createOutlookComposeProvider(deps: OutlookComposeProviderDeps): EmailComposeProvider {
  const now = deps.now ?? Date.now;
  const snapshot = async (
    binding: Extract<ProviderDraftBinding, { provider: 'outlook-mail' }>,
    staged = false,
  ): Promise<ProviderDraftSnapshot | null> => {
    const message = await deps.writer.message(binding.messageId);
    if (!message || !message.isDraft) return null;
    if (!message.changeKey) throw new OutlookGraphError('outlook-mail-missing-change-key', null, null);
    const files = await deps.writer.attachments(binding.messageId);
    if (files.reduce((sum, file) => sum + file.size, 0) > 25 * 1024 * 1024)
      throw new OutlookGraphError('outlook-mail-file-too-large', null, null);
    return {
      binding,
      revision: {
        provider: 'outlook-mail',
        token: message.changeKey,
        semanticFingerprint: providerFingerprint(message, files, staged),
      },
      message: await deps.materialize(message, files),
    };
  };
  const fields = (message: RenderedEmail) => ({
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    subject: message.subject,
    html: message.html,
  });
  return {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    async readDraft(binding) {
      if (!owned(binding)) return { kind: 'unavailable', code: 'outlook-mail-binding-invalid' };
      try {
        const current = await snapshot(binding);
        return current ? { kind: 'found', snapshot: current } : { kind: 'gone' };
      } catch (error) {
        return { kind: 'unavailable', code: code(error) };
      }
    },
    async saveDraft(input, signal) {
      if (
        input.provider !== 'outlook-mail' ||
        (input.binding && (!owned(input.binding) || !validateProviderBinding(input, input.binding).ok))
      )
        return { kind: 'unavailable', code: 'outlook-mail-binding-invalid' };
      if (input.message.files.reduce((sum, file) => sum + file.size, 0) > 25 * 1024 * 1024)
        return { kind: 'unavailable', code: 'outlook-mail-file-too-large' };
      if (signal.aborted) return { kind: 'unavailable', code: 'outlook-mail-cancelled' };
      const binding = input.binding as Extract<ProviderDraftBinding, { provider: 'outlook-mail' }> | null;
      let mutationStarted = false;
      /** A writer call changed the provider draft; a later not-started failure still leaves an unknown outcome. */
      let applied = false;
      let candidate: Extract<ProviderDraftBinding, { provider: 'outlook-mail' }> | null = binding;
      try {
        let before: ProviderDraftSnapshot | null = null;
        if (binding) {
          before = await snapshot(binding);
          if (!before) return { kind: 'gone' };
          if (!sameRevision(input.expectedRevision, before))
            return { kind: 'conflict', current: before, candidate: null };
        } else if (input.expectedRevision) return { kind: 'unavailable', code: 'outlook-mail-binding-invalid' };
        if (signal.aborted) return { kind: 'unavailable', code: 'outlook-mail-cancelled' };
        await deps.recordObserved(input.operationId, before);
        const parent = input.message.thread
          ? { id: input.message.thread.nativeParentId, kind: input.message.thread.kind }
          : null;
        if (binding) {
          mutationStarted = true;
          await deps.writer.update(binding.messageId, fields(input.message));
          applied = true;
        } else {
          mutationStarted = true;
          const created = await deps.writer.create(fields(input.message), parent);
          applied = true;
          candidate = {
            provider: 'outlook-mail',
            accountId: input.accountId,
            generation: input.generation,
            messageId: created.id,
          };
        }
        const target = candidate!;
        // Existing files are kept when the exact private file set is unchanged.
        if (!before || fileSignature(before.message.files) !== fileSignature(input.message.files)) {
          if (before)
            for (const attachment of await deps.writer.attachments(target.messageId)) {
              await deps.writer.removeAttachment(target.messageId, attachment.id);
              applied = true;
            }
          for (const file of input.message.files) {
            await deps.writer.addFile(target.messageId, file);
            applied = true;
          }
        }
        const after = await snapshot(target, !!input.stageForAttempt);
        if (!after) return { kind: 'unknown', operationId: input.operationId, candidate: target };
        if (input.stageForAttempt) await deps.recordObserved(input.operationId, after);
        if (!matchesRendered(after.message, input.message))
          return { kind: 'conflict', current: after, candidate: target };
        return { kind: 'saved', snapshot: after };
      } catch (error) {
        if (error instanceof OutlookCreatedDraftError)
          candidate = {
            provider: 'outlook-mail',
            accountId: input.accountId,
            generation: input.generation,
            messageId: error.messageId,
          };
        if (conflict(error)) return { kind: 'conflict', current: null, candidate };
        if (notStarted(error) && !applied) return { kind: 'unavailable', code: error.code };
        if (mutationStarted) return { kind: 'unknown', operationId: input.operationId, candidate };
        return { kind: 'unavailable', code: code(error) };
      }
    },
    async discardDraft(input, signal) {
      if (
        input.provider !== 'outlook-mail' ||
        !owned(input.binding) ||
        !validateProviderBinding(input, input.binding).ok
      )
        return { kind: 'unavailable', code: 'outlook-mail-binding-invalid' };
      let mutationStarted = false;
      try {
        const before = await snapshot(input.binding);
        if (!before || !sameRevision(input.expectedRevision, before)) return { kind: 'conflict', current: before };
        if (signal.aborted) return { kind: 'unavailable', code: 'outlook-mail-cancelled' };
        await deps.recordObserved(input.operationId, before);
        mutationStarted = true;
        await deps.writer.discard(input.binding.messageId);
        const after = await deps.writer.message(input.binding.messageId);
        return after === null ? { kind: 'discarded' } : { kind: 'conflict', current: await snapshot(input.binding) };
      } catch (error) {
        if (conflict(error)) return { kind: 'conflict', current: null };
        if (notStarted(error)) return { kind: 'unavailable', code: error.code };
        return mutationStarted
          ? { kind: 'unknown', operationId: input.operationId }
          : { kind: 'unavailable', code: code(error) };
      }
    },
    async dispatch(input, signal) {
      if (
        input.provider !== 'outlook-mail' ||
        !owned(input.binding) ||
        !validateProviderBinding(input, input.binding).ok
      )
        return { kind: 'not-sent', code: 'outlook-mail-binding-invalid' };
      let mutationStarted = false;
      try {
        if (
          input.expectedRevision.provider !== 'outlook-mail' ||
          input.messageFingerprint !== input.message.semanticFingerprint
        )
          return { kind: 'conflict', current: null };
        if (!input.locallyStaged) {
          const before = await snapshot(input.binding);
          if (!before || !sameRevision(input.expectedRevision, before)) return { kind: 'conflict', current: before };
          if (signal.aborted) return { kind: 'not-sent', code: 'outlook-mail-cancelled' };
          await deps.recordObserved(input.operationId, before);
        }
        if (signal.aborted) return { kind: 'not-sent', code: 'outlook-mail-cancelled' };
        mutationStarted = true;
        const sent = await deps.writer.send(input.binding.messageId, {
          to: input.message.to,
          cc: input.message.cc,
          bcc: input.message.bcc,
          ...(input.locallyStaged
            ? {
                // Exchange can rotate ChangeKey on a saved draft without changing the authorized content.
                // The browser writer compares this fingerprint under the same lease as Send and uses its fresh key.
                stillMatchesDraft: (message, files) =>
                  providerFingerprint(message, files, true) === input.expectedRevision.semanticFingerprint,
              }
            : {}),
        });
        // The browser path confirms the send from Sent Items (add-browser-session-sources D6).
        return sent === 'accepted'
          ? { kind: 'accepted', evidence: null }
          : { kind: 'sent-confirmed', evidence: { nativeMessageId: sent.sentMessageId, observedAt: now() } };
      } catch (error) {
        if (conflict(error)) return { kind: 'conflict', current: null };
        // A read-back mismatch, a lost session or a changed page stopped before the send: nothing was sent.
        if (notStarted(error)) return { kind: 'not-sent', code: error.code };
        return mutationStarted ? { kind: 'unknown' } : { kind: 'not-sent', code: code(error) };
      }
    },
    async checkOutcome(attempt) {
      if (
        attempt.provider !== 'outlook-mail' ||
        !owned(attempt.binding) ||
        !validateProviderBinding(attempt, attempt.binding).ok
      )
        return { kind: 'unknown' };
      try {
        const message = await deps.writer.message(attempt.binding.messageId);
        if (message && !message.isDraft && message.sentDateTime)
          return { kind: 'sent-confirmed', evidence: { nativeMessageId: message.id, observedAt: now() } };
        return { kind: 'unknown' };
      } catch {
        return { kind: 'unknown' };
      }
    },
  };
}
