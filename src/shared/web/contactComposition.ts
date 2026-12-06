/**
 * What a Contact is made of, as the renderer and the IPC layer see it
 * (canonical-contact-dedup). Types only: the rules live in `src/db/`.
 */
import type { ContactKind, SharedIdentity } from './types/contacts';
import type { IdentityOrigin } from './contactManagement';
import type { ContactIdentityKey, IdentityKind } from './contactIdentityKey';
export { IDENTITY_KINDS } from './contactIdentityKey';
export type { ContactIdentityKey, IdentityKind } from './contactIdentityKey';

/** Why an identity is part of this Contact, in the user's terms. */
export type AttachRule =
  'root' | 'same-card' | 'shared-email' | 'shared-phone' | 'same-name' | 'user-merge' | 'user-attach' | 'shared';
export type EntityReason = 'card' | 'address-pattern' | 'one-way-bulk' | 'person' | 'user';

/**
 * One source account an identity appears in for this Contact: the records it
 * takes part in there, or the card of this Contact that lists it (or is it).
 */
export interface IdentitySighting {
  source: string;
  accountId: string;
  /** The account's own label, as Content names it. */
  account: string;
  /** Records in this account the identity takes part in; 0 for a card. */
  records: number;
  /** The card of this Contact that lists the identity, or is it. */
  cardRecordId: string | null;
}

export interface ContactIdentityView {
  kind: IdentityKind;
  value: string;
  /** What to show: a card's name, the name records carry, or the value itself. */
  label: string;
  displayName: string | null;
  entityKind: ContactKind;
  entityReason: EntityReason;
  attachedRule: AttachRule;
  attachedTo: ContactIdentityKey | null;
  /** The sources this identity appears in, for the badges on the row. */
  sources: string[];
  records: number;
  /** Where it appears, one entry per source account and card, for the panel's source groups. */
  seenIn: IdentitySighting[];
  /**
   * How it came to this Contact (add-contact-management): on one of its cards,
   * matched by Brief's rules, attached by the user, or shared with others.
   */
  origin: IdentityOrigin;
  /**
   * The user attached, moved or shared it onto this Contact (a placement it holds), so Reset or Delete gives it back.
   * False for one Brief's rules placed, a line two cards share included.
   */
  placedByUser: boolean;
  /** The other Contacts holding it and its label, when it is shared. */
  shared: SharedIdentity | null;
}

/** One stored decision row: two identities, in the table's canonical order. */
export interface ContactDecisionPair {
  a: ContactIdentityKey;
  b: ContactIdentityKey;
}

/**
 * One correction as a page showed it: its kind, when it was made, and every stored row it stands for (a merge
 * is one row; a split is one row per identity that left × identity that stayed, all stamped with one time).
 * Re-making a decision on a pair stamps it later, so this names one version. Undo carries it, and is refused
 * unless every one of those rows still stands with that kind and time.
 */
export interface ContactDecisionVersion {
  decision: 'merge' | 'split';
  decidedAt: number;
  pairs: ContactDecisionPair[];
}

export interface ContactDecision extends ContactDecisionVersion {
  /** The two sides: a merge's two identities; a split's identities on each side of the cut (this Contact's first). */
  a: ContactIdentityKey[];
  b: ContactIdentityKey[];
}

/** One labeled value from a card, as the Contact page lists it. */
export interface ContactCardFieldLine {
  label: string;
  value: string;
}

/** A card the Contact holds, with every field that has a value. */
export interface ContactCardView {
  recordId: string;
  source: 'apple-contacts' | 'google-contacts';
  name: string;
  account: string;
  accountId: string;
  nativeKey: string;
  /** Every field with a value: the card's identifiers first, then the rest. */
  fields: ContactCardFieldLine[];
  /** The card's identifiers, with the label the card gave each (mobile, work). */
  identifiers: Array<{ kind: 'email' | 'phone' | 'handle'; value: string; label: string | null }>;
  /** The fields that are not identifiers: name parts, organization, addresses, dates. */
  details: ContactCardFieldLine[];
}

export interface ContactComposition {
  contactId: string;
  kind: ContactKind;
  /** The user created this Contact (New contact), rather than Brief building it from records. */
  created: boolean;
  identities: ContactIdentityView[];
  cards: ContactCardView[];
  decisions: ContactDecision[];
}
