import type {
  EmailComposeProvider,
  ProviderDraftBinding,
  ProviderEvidence,
  ProviderOutcome,
} from '../../shared/node/emailComposeProvider';
import {
  createMailWriter,
  hasMimeProof,
  isAppleBinding,
  sameNativeBinding,
  type AppleBinding,
  type MailWriterDeps,
} from '../../connectors/apple-mail/mail-writer';

export interface AppleMailComposeDeps extends MailWriterDeps {
  /** Exact sent identity evidence from the existing readonly Mail acquisition path. */
  readSentEvidence(attemptId: string, binding: AppleBinding, signal: AbortSignal): Promise<ProviderEvidence | null>;
  /** Set only after the separate real native fidelity gate has passed. */
  nativeFidelityVerified?: boolean;
}

function owned(binding: ProviderDraftBinding, accountId: string, generation: number): binding is AppleBinding {
  return isAppleBinding(binding) && binding.accountId === accountId && binding.generation === generation;
}

function sameRevision(
  a: { token: string; semanticFingerprint: string },
  b: { token: string; semanticFingerprint: string },
): boolean {
  return a.token === b.token && a.semanticFingerprint === b.semanticFingerprint;
}

export function createAppleMailComposeProvider(deps: AppleMailComposeDeps): EmailComposeProvider {
  const writer = createMailWriter(deps);
  return {
    capabilities: () => ({
      newMessage: deps.nativeFidelityVerified === true,
      reply: deps.nativeFidelityVerified === true,
      replyAll: deps.nativeFidelityVerified === true,
      forward: deps.nativeFidelityVerified === true,
      editDraft: deps.nativeFidelityVerified === true,
      unavailableReason:
        deps.nativeFidelityVerified === true
          ? null
          : 'Apple Mail native draft fidelity has not been verified on this runtime',
    }),
    async readDraft(binding, signal) {
      if (!isAppleBinding(binding)) return { kind: 'unavailable', code: 'provider-mismatch' };
      const account = await deps.resolveAccount(binding.accountId, binding.generation, signal);
      if (!account || account.nativeAccountId !== binding.nativeAccountId || account.storeEpoch !== binding.storeEpoch)
        return { kind: 'unavailable', code: 'native-account-mismatch' };
      const found = await deps.read(binding, signal);
      if (!found) return { kind: 'gone' };
      if (!sameNativeBinding(found.binding, binding)) return { kind: 'unavailable', code: 'native-identity-mismatch' };
      if (found.editorState !== 'closed' || !hasMimeProof(found))
        return { kind: 'unavailable', code: 'native-editor-or-mime-uncertain' };
      return { kind: 'found', snapshot: found };
    },
    saveDraft: (input, signal) => writer.save(input, signal),
    async discardDraft(input, signal) {
      if (!owned(input.binding, input.accountId, input.generation))
        return { kind: 'unavailable', code: 'account-mismatch' };
      const account = await deps.resolveAccount(input.accountId, input.generation, signal);
      if (
        !account ||
        account.nativeAccountId !== input.binding.nativeAccountId ||
        account.storeEpoch !== input.binding.storeEpoch
      )
        return { kind: 'unavailable', code: 'native-account-mismatch' };
      const current = await deps.read(input.binding, signal);
      if (
        !current ||
        !hasMimeProof(current) ||
        current.editorState !== 'closed' ||
        !sameRevision(current.revision, input.expectedRevision)
      )
        return { kind: 'conflict', current };
      const result = await deps.command(
        {
          kind: 'retire',
          account,
          operationId: input.operationId,
          messageId: input.binding.messageId,
          mailboxId: input.binding.mailboxId,
        },
        signal,
      );
      if (result.kind === 'unavailable') return { kind: 'unavailable', code: result.code };
      if (result.kind !== 'moved') return { kind: 'unknown', operationId: input.operationId };
      const retiredBinding = { ...input.binding, mailboxId: result.mailboxId, messageId: result.messageId };
      const retired = await deps.readRetired(retiredBinding, signal);
      if (!retired || !hasMimeProof(retired)) return { kind: 'unknown', operationId: input.operationId };
      if (!sameRevision(retired.revision, input.expectedRevision)) {
        const restored = await deps.command(
          {
            kind: 'restore',
            account,
            operationId: input.operationId,
            mailboxId: retiredBinding.mailboxId,
            messageId: retiredBinding.messageId,
          },
          signal,
        );
        if (restored.kind !== 'moved' || restored.mailboxId !== input.binding.mailboxId)
          return { kind: 'unknown', operationId: input.operationId };
        return { kind: 'conflict', current: retired };
      }
      return { kind: 'discarded' };
    },
    async dispatch(input, signal) {
      if (!owned(input.binding, input.accountId, input.generation))
        return { kind: 'not-sent', code: 'account-mismatch' };
      const account = await deps.resolveAccount(input.accountId, input.generation, signal);
      if (
        !account ||
        account.nativeAccountId !== input.binding.nativeAccountId ||
        account.storeEpoch !== input.binding.storeEpoch
      )
        return { kind: 'not-sent', code: 'native-account-mismatch' };
      const current = await deps.read(input.binding, signal);
      if (
        !current ||
        !hasMimeProof(current) ||
        current.editorState !== 'closed' ||
        !sameRevision(current.revision, input.expectedRevision) ||
        current.message.semanticFingerprint !== input.messageFingerprint
      )
        return { kind: 'conflict', current };
      if (!deps.nativeFidelityVerified) return { kind: 'not-sent', code: 'native-fidelity-unverified' };
      const result = await deps.command(
        {
          kind: 'dispatch',
          account,
          operationId: input.operationId,
          messageId: input.binding.messageId,
          mailboxId: input.binding.mailboxId,
          expected: {
            from: current.message.from,
            to: current.message.to,
            cc: current.message.cc,
            bcc: current.message.bcc,
            subject: current.message.subject,
          },
        },
        signal,
      );
      if (result.kind === 'dispatch-accepted')
        return { kind: 'accepted', evidence: { nativeMessageId: result.rfcMessageId, observedAt: Date.now() } };
      if (result.kind === 'ok') return { kind: 'accepted', evidence: null };
      if (result.kind === 'unavailable') return { kind: 'not-sent', code: result.code };
      return { kind: 'unknown' };
    },
    async checkOutcome(attempt, signal): Promise<ProviderOutcome> {
      if (!owned(attempt.binding, attempt.accountId, attempt.generation)) return { kind: 'unknown' };
      const account = await deps.resolveAccount(attempt.accountId, attempt.generation, signal);
      if (
        !account ||
        account.nativeAccountId !== attempt.binding.nativeAccountId ||
        account.storeEpoch !== attempt.binding.storeEpoch
      )
        return { kind: 'unknown' };
      const evidence = await deps.readSentEvidence(attempt.attemptId, attempt.binding, signal);
      return evidence ? { kind: 'sent-confirmed', evidence } : { kind: 'unknown' };
    },
  };
}
