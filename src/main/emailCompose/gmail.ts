import { createHash } from 'node:crypto';
import {
  GmailWriteNotStartedError,
  type GmailDraft,
  type GmailDraftFields,
  type GmailDraftRef,
  type GmailDraftWriter,
} from '../../connectors/gmail/draft-writer';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
  ProviderDraftSnapshot,
  ProviderAttemptRef,
  ProviderEvidence,
  ProviderRevision,
  RenderedEmail,
} from '../../shared/node/emailComposeProvider';
import { validateProviderBinding } from '../../shared/node/emailComposeProvider';
import { describeSyncError } from '../sourceSyncErrors';

type GmailBinding = Extract<ProviderDraftBinding, { provider: 'gmail' }>;

export interface GmailComposeProviderDeps {
  /** Main's account/generation fence constructs the writer for this operation only. */
  writerFor(owner: ComposeAccountFence, signal: AbortSignal): GmailDraftWriter | Promise<GmailDraftWriter>;
  /** Materializes every held attachment into a verified private copy before replacement. */
  materialize(draft: GmailDraft, binding: GmailBinding): Promise<RenderedEmail>;
  /** Durable private history commit; failure must stop mutation. */
  recordObserved(snapshot: ProviderDraftSnapshot, operationId?: string): Promise<void>;
  /** Proof from acquisition: the attempt's exact Sent message, acquired. The only source of the stored Sent record. */
  readSentEvidence(attempt: ProviderAttemptRef, signal: AbortSignal): Promise<ProviderEvidence | null>;
  /**
   * The Sent message API id an accepted attempt's receipt holds, or null (an unknown or dispatching attempt has none).
   * When acquisition has no proof yet, the outcome check reads that one message directly and confirms the send status
   * only (confirm-gmail-send-by-direct-read; supersedes complete-uat-ws08-compose-sending D11 for the status). The read
   * stores no source record.
   */
  acceptedSentMessageId(attempt: ProviderAttemptRef, signal: AbortSignal): Promise<string | null>;
  now?: () => number;
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields = (message: RenderedEmail): GmailDraftFields => ({
  to: message.to,
  cc: message.cc,
  bcc: message.bcc,
  subject: message.subject,
  body: message.text,
  html: message.html,
  text: message.text,
  attachPaths: message.files.map((file) => file.path),
});
const rawFingerprint = (draft: GmailDraft): string =>
  hash({
    draftId: draft.draftId,
    messageId: draft.messageId,
    threadId: draft.threadId,
    from: draft.from.toLowerCase(),
    to: draft.to.map((v) => v.toLowerCase()),
    cc: draft.cc.map((v) => v.toLowerCase()),
    bcc: draft.bcc.map((v) => v.toLowerCase()),
    subject: draft.subject,
    text: draft.bodyText,
    html: draft.bodyHtml,
    files: draft.attachments.map((f) => [f.attachmentId, f.filename, f.size]),
    inReplyTo: draft.inReplyTo,
    references: draft.references,
  });
const sameRevision = (expected: ProviderRevision | null, current: ProviderDraftSnapshot): boolean =>
  expected?.provider === 'gmail' &&
  expected.token === current.revision.token &&
  expected.semanticFingerprint === current.revision.semanticFingerprint;
const sameMessage = (actual: RenderedEmail, desired: RenderedEmail): boolean =>
  actual.from.toLowerCase() === desired.from.toLowerCase() &&
  hash(actual.to.map((v) => v.toLowerCase())) === hash(desired.to.map((v) => v.toLowerCase())) &&
  hash(actual.cc.map((v) => v.toLowerCase())) === hash(desired.cc.map((v) => v.toLowerCase())) &&
  hash(actual.bcc.map((v) => v.toLowerCase())) === hash(desired.bcc.map((v) => v.toLowerCase())) &&
  actual.subject === desired.subject &&
  actual.html === desired.html &&
  actual.text === desired.text &&
  hash(actual.files.map((f) => [f.name, f.size, f.sha256])) ===
    hash(desired.files.map((f) => [f.name, f.size, f.sha256]));
const code = (error: unknown): string => (error instanceof Error ? error.message : 'gmail-unavailable');

export function createGmailComposeProvider(deps: GmailComposeProviderDeps): EmailComposeProvider {
  const now = deps.now ?? Date.now;
  const snapshot = async (writer: GmailDraftWriter, binding: GmailBinding): Promise<ProviderDraftSnapshot | null> => {
    const draft = await writer.getDraft(binding.draftId);
    if (draft === 'gone') return null;
    if (draft.draftId !== binding.draftId) throw new Error('gmail-draft-identity-changed');
    // Draft and message identity are both bound: a replaced Gmail message is an external revision. The message's RFC
    // Message-ID is bound too: drafts.send gives the sent message a new API id but keeps it (BUG-016, D11).
    const { rfcMessageId: _previous, ...held } = binding;
    const currentBinding: GmailBinding = {
      ...held,
      messageId: draft.messageId,
      ...(draft.messageIdHeader ? { rfcMessageId: draft.messageIdHeader } : {}),
    };
    return {
      binding: currentBinding,
      revision: { provider: 'gmail', token: draft.messageId, semanticFingerprint: rawFingerprint(draft) },
      message: await deps.materialize(draft, currentBinding),
    };
  };
  /**
   * The binding under the id that the writer holds the draft by, or null when the writer holds no such draft. A
   * binding of the removed Gmail API path names the draft by its API id, which the browser writer finds again by the
   * bound message (task 17.13).
   */
  const current = async (writer: GmailDraftWriter, binding: GmailBinding): Promise<GmailBinding | null> => {
    if (!writer.currentDraftId) return binding;
    const draftId = await writer.currentDraftId(binding.draftId, binding.messageId);
    return draftId ? { ...binding, draftId } : null;
  };
  const owned = (binding: ProviderDraftBinding): binding is GmailBinding => binding.provider === 'gmail';
  return {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    async readDraft(binding, signal) {
      if (!owned(binding)) return { kind: 'unavailable', code: 'gmail-binding-invalid' };
      if (signal.aborted) return { kind: 'unavailable', code: 'gmail-cancelled' };
      try {
        const writer = await deps.writerFor(binding, signal);
        const held = await current(writer, binding);
        const found = held && (await snapshot(writer, held));
        return found ? { kind: 'found', snapshot: found } : { kind: 'gone' };
      } catch (error) {
        return { kind: 'unavailable', code: code(error) };
      }
    },
    async saveDraft(input, signal) {
      if (
        input.provider !== 'gmail' ||
        (input.binding && (!owned(input.binding) || !validateProviderBinding(input, input.binding).ok))
      )
        return { kind: 'unavailable', code: 'gmail-binding-invalid' };
      if (signal.aborted) return { kind: 'unavailable', code: 'gmail-cancelled' };
      let binding = input.binding as GmailBinding | null;
      let started = false;
      let candidate: GmailBinding | null = binding;
      let forwardOrigin = binding?.forwardOrigin;
      const bind = (ref: GmailDraftRef): GmailBinding => ({
        provider: 'gmail',
        accountId: input.accountId,
        generation: input.generation,
        draftId: ref.draftId,
        messageId: ref.messageId,
        ...(forwardOrigin ? { forwardOrigin } : {}),
      });
      try {
        const writer = await deps.writerFor(input, signal);
        if (binding) {
          binding = await current(writer, binding);
          const before = binding && (await snapshot(writer, binding));
          if (!binding || !before) return { kind: 'gone' };
          await deps.recordObserved(before);
          if (!sameRevision(input.expectedRevision, before))
            return { kind: 'conflict', current: before, candidate: null };
        } else if (input.expectedRevision) return { kind: 'unavailable', code: 'gmail-binding-invalid' };
        if (signal.aborted) return { kind: 'unavailable', code: 'gmail-cancelled' };
        const prepared = fields(input.message);
        started = true;
        let ref;
        if (binding) ref = await writer.updateDraft(binding.draftId, prepared);
        else if (input.message.thread?.kind === 'forward') {
          ref = await writer.forwardDraft(input.message.thread.nativeParentId, {
            to: prepared.to,
            cc: prepared.cc,
            bcc: prepared.bcc,
            subject: prepared.subject,
            body: '',
          });
          forwardOrigin = {
            draftId: ref.draftId,
            nativeParentId: input.message.thread.nativeParentId,
            threadId: ref.threadId,
          };
          candidate = bind(ref);
          // Native forward carries its original body/files. The complete rendered version replaces it once.
          const forwarded = await snapshot(writer, candidate);
          if (!forwarded) return { kind: 'unknown', operationId: input.operationId, candidate };
          await deps.recordObserved(forwarded);
          ref = await writer.updateDraft(ref.draftId, prepared);
        } else if (input.message.thread?.kind === 'reply' || input.message.thread?.kind === 'reply-all')
          ref = await writer.replyDraft(input.message.thread.nativeParentId, prepared);
        else ref = await writer.createDraft(prepared);
        candidate = bind(ref);
        const after = await snapshot(writer, candidate);
        if (!after) return { kind: 'unknown', operationId: input.operationId, candidate };
        if (input.stageForAttempt) await deps.recordObserved(after, input.operationId);
        if (!sameMessage(after.message, input.message)) return { kind: 'conflict', current: after, candidate };
        return { kind: 'saved', snapshot: after };
      } catch (error) {
        // The browser writer stopped before it changed anything at Gmail (add-browser-session-sources D6).
        if (error instanceof GmailWriteNotStartedError) return { kind: 'unavailable', code: error.code };
        // The class, code and first frame only, never the provider's text: an unknown save must leave a trace.
        if (started) console.warn('[gmail-compose] draft save outcome unknown:', describeSyncError(error));
        return started
          ? { kind: 'unknown', operationId: input.operationId, candidate }
          : { kind: 'unavailable', code: code(error) };
      }
    },
    async discardDraft(input, signal) {
      if (input.provider !== 'gmail' || !owned(input.binding) || !validateProviderBinding(input, input.binding).ok)
        return { kind: 'unavailable', code: 'gmail-binding-invalid' };
      let started = false;
      try {
        const writer = await deps.writerFor(input, signal);
        const binding = await current(writer, input.binding);
        const before = binding && (await snapshot(writer, binding));
        if (!binding || !before) return { kind: 'conflict', current: null };
        await deps.recordObserved(before);
        if (!sameRevision(input.expectedRevision, before)) return { kind: 'conflict', current: before };
        if (signal.aborted) return { kind: 'unavailable', code: 'gmail-cancelled' };
        started = true;
        await writer.deleteDraft(binding.draftId);
        return (await writer.getDraft(binding.draftId)) === 'gone'
          ? { kind: 'discarded' }
          : { kind: 'conflict', current: await snapshot(writer, binding) };
      } catch (error) {
        if (error instanceof GmailWriteNotStartedError) return { kind: 'unavailable', code: error.code };
        return started
          ? { kind: 'unknown', operationId: input.operationId }
          : { kind: 'unavailable', code: code(error) };
      }
    },
    async dispatch(input, signal) {
      if (input.provider !== 'gmail' || !owned(input.binding) || !validateProviderBinding(input, input.binding).ok)
        return { kind: 'not-sent', code: 'gmail-binding-invalid' };
      let started = false;
      try {
        const writer = await deps.writerFor(input, signal);
        const binding = await current(writer, input.binding);
        const before = binding && (await snapshot(writer, binding));
        if (!binding || !before) return { kind: 'conflict', current: null };
        await deps.recordObserved(before);
        if (
          !sameRevision(input.expectedRevision, before) ||
          input.messageFingerprint !== input.message.semanticFingerprint ||
          !sameMessage(before.message, input.message)
        )
          return { kind: 'conflict', current: before };
        if (signal.aborted) return { kind: 'not-sent', code: 'gmail-cancelled' };
        started = true;
        // The attempt's own recipients go to the send step, which compares them with the form just before Send.
        const sent = await writer.sendDraft(binding.draftId, {
          to: [...input.message.to],
          cc: [...input.message.cc],
          bcc: [...input.message.bcc],
        });
        return { kind: 'accepted', evidence: { nativeMessageId: sent.messageId, observedAt: now() } };
      } catch (error) {
        // A read-back mismatch, a lost session or a changed page stops the send before dispatch (D6).
        if (error instanceof GmailWriteNotStartedError) return { kind: 'not-sent', code: error.code };
        return started ? { kind: 'unknown' } : { kind: 'not-sent', code: code(error) };
      }
    },
    async checkOutcome(attempt, signal) {
      if (
        attempt.provider !== 'gmail' ||
        !owned(attempt.binding) ||
        !validateProviderBinding(attempt, attempt.binding).ok ||
        signal.aborted
      )
        return { kind: 'unknown' };
      try {
        const evidence = await deps.readSentEvidence(attempt, signal);
        if (!signal.aborted && evidence) return { kind: 'sent-confirmed', evidence };
      } catch {
        /* A failed local evidence read has no send meaning. */
      }
      if (signal.aborted) return { kind: 'unknown' };
      let receipt: string | null;
      try {
        receipt = await deps.acceptedSentMessageId(attempt, signal);
      } catch {
        return { kind: 'unknown' };
      }
      if (!receipt || signal.aborted) return { kind: 'unknown' };
      // One read of the exact message drafts.send returned, through the compose writer: it never waits on the
      // acquisition hold (D10) and starts no acquisition. Anything short of an exact match is "no proof yet".
      try {
        const writer = await deps.writerFor(attempt, signal);
        const sent = await writer.readSentMessage(receipt);
        // The same proof as the acquired row: the exact id, Sent and not a draft. The Message-ID header is not compared:
        // a real sent message carried another header than the one bound to its draft (2026-12-04).
        if (
          !signal.aborted &&
          sent !== 'gone' &&
          sent.id === receipt &&
          sent.labelIds.includes('SENT') &&
          !sent.labelIds.includes('DRAFT')
        )
          return { kind: 'sent-confirmed', evidence: { nativeMessageId: receipt, observedAt: now() } };
      } catch (error) {
        // The class, code and first frame only, never the provider's text.
        console.warn('[gmail-compose] sent read failed:', describeSyncError(error));
      }
      return { kind: 'unknown' };
    },
  };
}
