import { createHash } from 'node:crypto';
import type { NativeJournalEntry } from '../../db/email-compose/nativeJournal';
import { sameNativeBinding, type AppleBinding } from '../../connectors/apple-mail/mail-writer';
import type { PrivateEmailDraft } from '../../db/email-compose/types';
import type { ProviderDraftSnapshot, RenderedEmail } from '../../shared/node/emailComposeProvider';

type Body = Pick<RenderedEmail, 'html' | 'text' | 'semanticFingerprint'>;
type CommittedBody = Pick<ProviderDraftSnapshot, 'revision'> & { message: Body };
const fingerprint = (html: string, text: string): string =>
  createHash('sha256')
    .update(JSON.stringify([html, text]))
    .digest('hex');

/** A predecessor alone does not prove Brief authored a native body. */
export function ownsNativeComparison(
  draft: Pick<PrivateEmailDraft, 'id' | 'accountId' | 'generation'>,
  binding: AppleBinding,
  entries: readonly NativeJournalEntry[],
): boolean {
  if (binding.accountId !== draft.accountId || binding.generation !== draft.generation) return false;
  return entries.some(
    (entry) =>
      entry.stage !== 'prepared' &&
      entry.draftId === draft.id &&
      entry.accountId === draft.accountId &&
      entry.generation === draft.generation &&
      [entry.candidate, entry.movedBinding].some((held) => held !== null && sameNativeBinding(held, binding)),
  );
}

/** Never borrow private text merely because a native draft has the same subject. */
export function verifiedNativeBodyText(proof: {
  owned: boolean;
  comparisonHtml: string;
  rawHtml: string;
  sourceSha256: string;
  prepared: Body | null;
  committed: CommittedBody | null;
}): string | null {
  if (!proof.owned) return null;
  const prepared = proof.prepared;
  if (
    prepared?.html === proof.comparisonHtml &&
    prepared.semanticFingerprint === fingerprint(prepared.html, prepared.text)
  )
    return prepared.text;
  const committed = proof.committed;
  if (
    committed?.revision.provider === 'apple-mail' &&
    committed.revision.token === proof.sourceSha256 &&
    committed.message.html === proof.rawHtml &&
    committed.message.semanticFingerprint === committed.revision.semanticFingerprint &&
    committed.revision.semanticFingerprint === fingerprint(proof.comparisonHtml, committed.message.text)
  )
    return committed.message.text;
  return null;
}
