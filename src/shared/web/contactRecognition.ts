/** Recognition and name-review values safe to carry through IPC and renderers. */
import type { AttentionLevel, ContactAttention } from './attention';
import type { ContactIdentityKey } from './contactIdentityKey';

export type ContactStatus = 'known' | 'unknown';

export interface ContactRecognition {
  status: ContactStatus;
  nameKnown: boolean;
  officialNameSource: 'user' | 'profile' | 'identifier';
  /** Recognition/consolidation projection has not reached a complete recipe pass. */
  incomplete: boolean;
}

export interface NameSuggestionEvidence {
  source: string;
  accountId: string;
  accountLabel?: string;
  recordId: string;
  revision: number;
  observedAt: number;
}

export interface NameSuggestion {
  id: string;
  name: string;
  identity: ContactIdentityKey;
  /** At most three provenance references in a suggestion row. */
  evidence: NameSuggestionEvidence[];
}

export interface NameReviewInput {
  contactId: string;
  identity: ContactIdentityKey;
  name: string;
  expectedRevision: string;
  /** Set only when the user chose a value; omission writes nothing, so the Contact keeps its explicit choice or its Known inheritance. */
  attention?: AttentionLevel;
}

export interface NameReviewResult {
  contactId: string;
  receiptId: string;
}

export interface NameLinkPreview {
  fromId: string;
  targetId: string;
  identity: ContactIdentityKey;
  expectedRevision: string;
  fromName: string;
  fromAttention: ContactAttention;
  targetName: string;
  targetAttention: ContactAttention;
  /** Current held evidence for this identity, bounded to twenty source accounts. */
  identityEvidence: Array<{ source: string; accountId: string; account: string; records: number; cards: number }>;
  identityEvidenceTruncated: boolean;
  explicitPolicyConflict: boolean;
}

export interface ImportedGroupFact {
  nativeGroupId: string;
  name: string;
  nativeMemberCardKeys: string[];
  memberTotal: number | null;
  membersComplete: boolean;
  /** The provider's starred system group is held as Contact favorite evidence. */
  isFavorite: boolean;
}

export interface ImportedGroupSnapshot {
  source: 'apple-contacts' | 'google-contacts';
  accountId: string;
  /** Verified stable source account key for dormant local attention settings. */
  accountKey: string;
  generation: string;
  complete: boolean;
  groups: ImportedGroupFact[];
}
