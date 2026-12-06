import type {
  ProviderDraftBinding,
  ProviderDraftSnapshot,
  ProviderSaveInput,
  ProviderSaveResult,
} from '../../shared/node/emailComposeProvider';
import type { MailAccountIdentity, MailAutomationCommand, MailAutomationResult } from './mail-automation';
import type { MailMimeProof } from './mail-mime-proof';

export type AppleBinding = Extract<ProviderDraftBinding, { provider: 'apple-mail' }>;
export type NativeMailSnapshot = ProviderDraftSnapshot & {
  readonly binding: AppleBinding;
  /** An open or unresolved native editor cannot be safely replaced. */
  readonly editorState: 'closed' | 'open' | 'unknown';
  /** Computed from the exact stored MIME and decoded attachment bytes. */
  readonly mimeProof: Extract<MailMimeProof, { kind: 'verified' }>;
  /** The single recognized native-generated wrapper may be omitted for comparison only. */
  readonly comparisonHtml?: string;
};

async function awaitStoredRead(
  read: (binding: AppleBinding, signal: AbortSignal) => Promise<NativeMailSnapshot | null>,
  binding: AppleBinding,
  signal: AbortSignal,
): Promise<NativeMailSnapshot | null> {
  const until = Date.now() + 2_000;
  let observed: NativeMailSnapshot | null;
  do {
    observed = await read(binding, signal);
    if (observed || signal.aborted || Date.now() >= until) return observed;
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
  } while (true);
}
export type MailReplacementStage =
  | 'prepared'
  | 'candidate-created'
  | 'candidate-verified'
  | 'predecessor-rechecked'
  | 'predecessor-retired'
  | 'predecessor-restored'
  | 'committed';

export interface MailWriterDeps {
  resolveAccount(accountId: string, generation: number, signal: AbortSignal): Promise<MailAccountIdentity | null>;
  resolveParent?(
    recordId: string,
    nativeMessageId: string,
    account: MailAccountIdentity,
    signal: AbortSignal,
  ): Promise<{ mailboxId: string; mailboxRole: 'received' | 'sent' | 'drafts' } | null>;
  /** Must resolve exact native account/store/mailbox/message and parse actual stored MIME. */
  read(binding: AppleBinding, signal: AbortSignal): Promise<NativeMailSnapshot | null>;
  /** Reads the exact retired identity in Trash and its actual stored MIME. */
  readRetired(binding: AppleBinding, signal: AbortSignal): Promise<NativeMailSnapshot | null>;
  command(command: MailAutomationCommand, signal: AbortSignal): Promise<MailAutomationResult>;
  /** Durable private journal transaction. A rejected write stops the operation. */
  journal(
    stage: MailReplacementStage,
    input: ProviderSaveInput,
    candidate: AppleBinding | null,
    predecessor: AppleBinding | null,
    /** Latest binding after a recoverable move; Mail can rotate the row ID. */
    movedBinding?: AppleBinding | null,
  ): Promise<void>;
}

export function isAppleBinding(binding: ProviderDraftBinding | null): binding is AppleBinding {
  return binding?.provider === 'apple-mail';
}

function sameRevision(a: ProviderDraftSnapshot['revision'], b: ProviderDraftSnapshot['revision']): boolean {
  return a.provider === b.provider && a.token === b.token && a.semanticFingerprint === b.semanticFingerprint;
}

export function sameNativeBinding(a: AppleBinding, b: AppleBinding): boolean {
  return (
    a.accountId === b.accountId &&
    a.generation === b.generation &&
    a.storeEpoch === b.storeEpoch &&
    a.nativeAccountId === b.nativeAccountId &&
    a.mailboxId === b.mailboxId &&
    a.messageId === b.messageId
  );
}

function sameFiles(
  expected: ProviderSaveInput['message']['files'],
  actual: ProviderDraftSnapshot['message']['files'],
): boolean {
  return (
    expected.length === actual.length &&
    expected.every(
      (file, i) => actual[i]?.sha256 === file.sha256 && actual[i]?.size === file.size && actual[i]?.name === file.name,
    )
  );
}

function verifies(message: ProviderSaveInput['message'], actual: NativeMailSnapshot): boolean {
  return (
    hasMimeProof(actual) &&
    actual.message.semanticFingerprint === message.semanticFingerprint &&
    actual.revision.semanticFingerprint === message.semanticFingerprint &&
    (actual.comparisonHtml ?? actual.message.html) === message.html &&
    actual.message.from === message.from &&
    actual.message.subject === message.subject &&
    JSON.stringify(actual.message.to) === JSON.stringify(message.to) &&
    JSON.stringify(actual.message.cc) === JSON.stringify(message.cc) &&
    JSON.stringify(actual.message.bcc) === JSON.stringify(message.bcc) &&
    sameFiles(message.files, actual.message.files)
  );
}

export function hasMimeProof(snapshot: NativeMailSnapshot): boolean {
  return (
    /^[a-f0-9]{64}$/.test(snapshot.mimeProof.sourceSha256) &&
    snapshot.mimeProof.attachments.length === snapshot.message.files.length &&
    snapshot.mimeProof.attachments.every(
      (part, i) =>
        part.name === snapshot.message.files[i]?.name &&
        part.size === snapshot.message.files[i]?.size &&
        part.sha256 === snapshot.message.files[i]?.sha256,
    )
  );
}

export function createMailWriter(deps: MailWriterDeps) {
  return {
    async save(input: ProviderSaveInput, signal: AbortSignal): Promise<ProviderSaveResult> {
      if (input.provider !== 'apple-mail' || (input.binding && !isAppleBinding(input.binding)))
        return { kind: 'unavailable', code: 'provider-mismatch' };
      const previous = input.binding as AppleBinding | null;
      if (previous && (previous.accountId !== input.accountId || previous.generation !== input.generation))
        return { kind: 'unavailable', code: 'account-mismatch' };
      if (previous && !input.expectedRevision) return { kind: 'unavailable', code: 'missing-expected-revision' };
      if (!previous && input.expectedRevision) return { kind: 'unavailable', code: 'unexpected-revision' };
      let candidate: AppleBinding | null = null;
      try {
        const account = await deps.resolveAccount(input.accountId, input.generation, signal);
        if (
          !account ||
          (previous &&
            (account.nativeAccountId !== previous.nativeAccountId || account.storeEpoch !== previous.storeEpoch))
        )
          return { kind: 'unavailable', code: 'native-account-not-resolved' };
        const thread = input.message.thread;
        const parent =
          thread && deps.resolveParent
            ? await deps.resolveParent(thread.parentRecordId, thread.nativeParentId, account, signal)
            : null;
        if (thread && (!parent || parent.mailboxRole === 'drafts'))
          return { kind: 'unavailable', code: 'native-parent-unavailable' };

        let original: NativeMailSnapshot | null = null;
        if (previous) {
          original = await deps.read(previous, signal);
          if (!original) return { kind: 'gone' };
          if (
            !sameNativeBinding(original.binding, previous) ||
            !hasMimeProof(original) ||
            original.editorState !== 'closed' ||
            !sameRevision(original.revision, input.expectedRevision!)
          )
            return { kind: 'conflict', current: original, candidate: null };
        }
        // Parent content must be complete and already rendered by main. Draft parents are
        // rejected by the exact parent resolver before this writer is called.
        await deps.journal('prepared', input, null, previous);
        const created = await deps.command(
          {
            kind: 'create',
            account,
            operationId: input.operationId,
            from: input.message.from,
            to: input.message.to,
            cc: input.message.cc,
            bcc: input.message.bcc,
            subject: input.message.subject,
            html: input.message.html,
            attachments: input.message.files.map((file) => ({ path: file.path, name: file.name, sha256: file.sha256 })),
            parent:
              thread && parent
                ? {
                    messageId: thread.nativeParentId,
                    mailboxId: parent.mailboxId,
                    kind: thread.kind,
                  }
                : null,
          },
          signal,
        );
        if (created.kind === 'unavailable') return { kind: 'unavailable', code: created.code };
        if (created.kind !== 'created') return { kind: 'unknown', operationId: input.operationId, candidate: null };
        candidate = {
          provider: 'apple-mail',
          accountId: input.accountId,
          generation: input.generation,
          nativeAccountId: account.nativeAccountId,
          storeEpoch: account.storeEpoch,
          mailboxId: created.mailboxId,
          messageId: created.messageId,
        };
        await deps.journal('candidate-created', input, candidate, previous);
        const observed = await awaitStoredRead(deps.read, candidate, signal);
        if (!observed) return { kind: 'unknown', operationId: input.operationId, candidate };
        if (
          !sameNativeBinding(observed.binding, candidate) ||
          observed.editorState !== 'closed' ||
          !verifies(input.message, observed)
        )
          return { kind: 'conflict', current: original, candidate };
        await deps.journal('candidate-verified', input, candidate, previous);
        if (previous) {
          const rechecked = await deps.read(previous, signal);
          if (
            !rechecked ||
            !sameNativeBinding(rechecked.binding, previous) ||
            !hasMimeProof(rechecked) ||
            rechecked.editorState !== 'closed' ||
            !sameRevision(rechecked.revision, input.expectedRevision!)
          )
            return { kind: 'conflict', current: rechecked, candidate };
          await deps.journal('predecessor-rechecked', input, candidate, previous);
          const retired = await deps.command(
            {
              kind: 'retire',
              account,
              operationId: input.operationId,
              messageId: previous.messageId,
              mailboxId: previous.mailboxId,
            },
            signal,
          );
          if (retired.kind !== 'moved') return { kind: 'unknown', operationId: input.operationId, candidate };
          const retiredBinding: AppleBinding = {
            ...previous,
            mailboxId: retired.mailboxId,
            messageId: retired.messageId,
          };
          await deps.journal('predecessor-retired', input, candidate, previous, retiredBinding);
          const inTrash = await awaitStoredRead(deps.readRetired, retiredBinding, signal);
          if (!inTrash || !sameNativeBinding(inTrash.binding, retiredBinding) || !hasMimeProof(inTrash))
            return { kind: 'unknown', operationId: input.operationId, candidate };
          if (!sameRevision(inTrash.revision, input.expectedRevision!)) {
            const restored = await deps.command(
              {
                kind: 'restore',
                account,
                operationId: input.operationId,
                messageId: retiredBinding.messageId,
                mailboxId: retiredBinding.mailboxId,
              },
              signal,
            );
            if (restored.kind !== 'moved' || restored.mailboxId !== previous.mailboxId)
              return { kind: 'unknown', operationId: input.operationId, candidate };
            const restoredBinding: AppleBinding = { ...previous, messageId: restored.messageId };
            const current = await awaitStoredRead(deps.read, restoredBinding, signal);
            if (!current || !sameNativeBinding(current.binding, restoredBinding) || !hasMimeProof(current))
              return { kind: 'unknown', operationId: input.operationId, candidate };
            await deps.journal('predecessor-restored', input, candidate, previous, restoredBinding);
            return { kind: 'conflict', current, candidate };
          }
        }
        await deps.journal('committed', input, candidate, previous);
        return { kind: 'saved', snapshot: observed };
      } catch {
        // A failed read or journal is uncertain after any native side effect.
        // Keep the known candidate visible and never replay creation automatically.
        return { kind: 'unknown', operationId: input.operationId, candidate };
      }
    },
  };
}
