import type { ComposeCapabilities, ComposeRevision, MailProvider } from '../web/emailCompose';

export interface ComposeAccountFence {
  readonly provider: MailProvider;
  readonly accountId: string;
  readonly generation: number;
}
export type ProviderDraftBinding = ComposeAccountFence &
  (
    | {
        readonly provider: 'gmail';
        readonly draftId: string;
        readonly messageId: string;
        /**
         * The draft message's RFC Message-ID as Gmail holds it, when it has one. drafts.send gives the sent message a
         * new API id, so this is the identity that matches a lost send to its acquired Sent message (BUG-016, D11).
         */
        readonly rfcMessageId?: string;
        /** Private native-command provenance, retained across message revision rotation. */
        readonly forwardOrigin?: {
          readonly draftId: string;
          readonly nativeParentId: string;
          readonly threadId: string;
        };
      }
    | { readonly provider: 'outlook-mail'; readonly messageId: string }
    | {
        readonly provider: 'apple-mail';
        readonly storeEpoch: string;
        readonly nativeAccountId: string;
        readonly mailboxId: string;
        readonly messageId: string;
      }
  );
export type BindingValidation =
  | { ok: true }
  | {
      ok: false;
      code: 'provider-mismatch' | 'account-mismatch' | 'generation-mismatch';
    };

/** Native IDs are authorized only within their exact provider/account generation. */
export function validateProviderBinding(owner: ComposeAccountFence, binding: ProviderDraftBinding): BindingValidation {
  if (owner.provider !== binding.provider) return { ok: false, code: 'provider-mismatch' };
  if (owner.accountId !== binding.accountId) return { ok: false, code: 'account-mismatch' };
  if (owner.generation !== binding.generation) return { ok: false, code: 'generation-mismatch' };
  return { ok: true };
}

export interface VerifiedComposeFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
  /** Main-owned verified copy, never a renderer-supplied path. */
  readonly path: string;
}
export interface RenderedEmail {
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly semanticFingerprint: string;
  readonly files: readonly VerifiedComposeFile[];
  readonly thread: {
    readonly kind: 'reply' | 'reply-all' | 'forward';
    readonly parentRecordId: string;
    readonly nativeParentId: string;
    readonly inReplyTo: string | null;
    readonly references: readonly string[];
  } | null;
  /**
   * Observed only: the provider message's own In-Reply-To header as read back. It is never proof of threading
   * (`thread` is); a lossy draft's separate copy uses it to look for exactly one held parent.
   */
  readonly inReplyTo?: string | null;
}
export interface ProviderRevision {
  readonly provider: MailProvider;
  readonly token: string;
  readonly semanticFingerprint: string;
}
export interface ProviderDraftSnapshot {
  readonly binding: ProviderDraftBinding;
  readonly revision: ProviderRevision;
  readonly message: RenderedEmail;
}
export type ProviderDraftRead =
  { kind: 'found'; snapshot: ProviderDraftSnapshot } | { kind: 'gone' } | { kind: 'unavailable'; code: string };
export interface ProviderOperation extends ComposeAccountFence {
  readonly logicalDraftId: string;
  readonly operationId: string;
  readonly localRevision: ComposeRevision;
}
export interface ProviderSaveInput extends ProviderOperation {
  /** Present only while an explicit local Send stages a separate provider draft. */
  readonly stageForAttempt?: string;
  readonly binding: ProviderDraftBinding | null;
  readonly expectedRevision: ProviderRevision | null;
  readonly message: RenderedEmail;
}
export type ProviderSaveResult =
  | { kind: 'saved'; snapshot: ProviderDraftSnapshot }
  | { kind: 'conflict'; current: ProviderDraftSnapshot | null; candidate: ProviderDraftBinding | null }
  | { kind: 'gone' }
  | { kind: 'unavailable'; code: string }
  | { kind: 'unknown'; operationId: string; candidate: ProviderDraftBinding | null };
export interface ProviderDiscardInput extends ProviderOperation {
  readonly binding: ProviderDraftBinding;
  readonly expectedRevision: ProviderRevision;
}
export type ProviderDiscardResult =
  | { kind: 'discarded' }
  | { kind: 'conflict'; current: ProviderDraftSnapshot | null }
  | { kind: 'unavailable'; code: string }
  | { kind: 'unknown'; operationId: string };
export interface ProviderAttemptRef extends ProviderOperation {
  readonly attemptId: string;
  readonly binding: ProviderDraftBinding;
  readonly expectedRevision: ProviderRevision;
  readonly messageFingerprint: string;
}
export interface ProviderDispatchInput extends ProviderAttemptRef {
  /** Durably consumed by main before invoking the one dispatch. */
  readonly authorizationId: string;
  /** Main staged a separate provider draft for this local attempt. */
  readonly locallyStaged?: true;
  readonly message: RenderedEmail;
}
export interface ProviderEvidence {
  readonly nativeMessageId: string;
  readonly observedAt: number;
}
export type ProviderOutcome =
  | { kind: 'not-sent'; code: string }
  | { kind: 'accepted'; evidence: ProviderEvidence | null }
  | { kind: 'sent-confirmed'; evidence: ProviderEvidence }
  | { kind: 'unknown' };
export type ProviderDispatchResult = ProviderOutcome | { kind: 'conflict'; current: ProviderDraftSnapshot | null };
export interface EmailComposeProvider {
  capabilities(): ComposeCapabilities;
  readDraft(binding: ProviderDraftBinding, signal: AbortSignal): Promise<ProviderDraftRead>;
  saveDraft(input: ProviderSaveInput, signal: AbortSignal): Promise<ProviderSaveResult>;
  discardDraft(input: ProviderDiscardInput, signal: AbortSignal): Promise<ProviderDiscardResult>;
  dispatch(input: ProviderDispatchInput, signal: AbortSignal): Promise<ProviderDispatchResult>;
  checkOutcome(attempt: ProviderAttemptRef, signal: AbortSignal): Promise<ProviderOutcome>;
}
