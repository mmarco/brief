import type { ComposeFields, MailProvider } from '../../shared/web/emailCompose';
import type { ProviderDraftSnapshot, RenderedEmail, VerifiedComposeFile } from '../../shared/node/emailComposeProvider';

export type PrivateEmailDraft = {
  id: string;
  accountId: string;
  provider: MailProvider;
  generation: number;
  kind: 'new' | 'reply' | 'reply-all' | 'forward' | 'draft';
  parentRecordId: string | null;
  savePolicy: 'local' | 'provider';
  originRecordId: string | null;
  originBinding: ProviderDraftSnapshot['binding'] | null;
  originSnapshot: PrivateProviderSnapshot | null;
  replyParentRecordId: string | null;
  revision: number;
  fields: ComposeFields;
  state: 'active' | 'discarded' | 'sent';
  providerSavedRevision: number | null;
  providerRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
};
export type PrivateProviderSnapshot = Omit<ProviderDraftSnapshot, 'message'> & {
  message: Omit<RenderedEmail, 'files'> & { files: Omit<VerifiedComposeFile, 'path'>[] };
};
export type RevisionStage =
  | 'prepared'
  | 'candidate-created'
  | 'candidate-verified'
  | 'predecessor-rechecked'
  | 'predecessor-retired'
  | 'committed';
export type EmailRevision = {
  id: string;
  draftId: string;
  operationId: string;
  localRevision: number;
  stage: RevisionStage;
  snapshot: PrivateProviderSnapshot;
  predecessor: PrivateProviderSnapshot | null;
  createdAt: number;
  updatedAt: number;
};
export type EmailAttemptState =
  'prepared' | 'cancelled' | 'dispatching' | 'accepted' | 'sent-confirmed' | 'not-sent' | 'unknown';
/**
 * The attempt states that end a send. Startup repair (./recovery.ts) and the draft checks treat every other state as
 * unresolved. The live profile step of the personal test profiles reads this set.
 */
export const EMAIL_ATTEMPT_FINAL_STATES: readonly EmailAttemptState[] = ['cancelled', 'sent-confirmed', 'not-sent'];
export type EmailAttempt = {
  id: string;
  accountId: string;
  draftId: string;
  localRevision: number;
  snapshot: PrivateProviderSnapshot;
  authorizationId: string;
  state: EmailAttemptState;
  createdAt: number;
  updatedAt: number;
  dispatchedAt: number | null;
};

/** Paths are ephemeral main-owned verification results, never durable draft data. */
export function privateSnapshot(snapshot: ProviderDraftSnapshot | PrivateProviderSnapshot): PrivateProviderSnapshot {
  return {
    ...snapshot,
    message: {
      ...snapshot.message,
      files: snapshot.message.files.map((file) => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        sha256: file.sha256,
      })),
    },
  };
}
