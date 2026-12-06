/**
 * The user's own Contact details, groups and levels as the renderer, IPC and
 * Ask see them (add-contact-management). Constants and pure helpers only: the
 * rules that read and write them live in `src/db/contacts/contactProfiles.ts`,
 * `contactShares.ts` and `contactGroups.ts`.
 */

/** The longest name, relationship, group name and shared-identity label the user can type. */
export const CONTACT_NAME_MAX = 120;
export const RELATIONSHIP_MAX = 40;
export const GROUP_NAME_MAX = 60;
export const SHARE_LABEL_MAX = 60;

/** One identity can belong to several Contacts and have a label the user gave it. */
export interface SharedIdentity {
  label: string | null;
  holders: Array<{ id: string; name: string }>;
}

/**
 * Who a person is to the user, always "to you". The list a relationship is
 * picked from; anything else the user types is kept as written, as `other`.
 */
export const RELATIONSHIP_WORDS = [
  { kind: 'partner', label: 'Partner', group: 'family' },
  { kind: 'spouse', label: 'Spouse', group: 'family' },
  { kind: 'mother', label: 'Mother', group: 'family' },
  { kind: 'father', label: 'Father', group: 'family' },
  { kind: 'parent', label: 'Parent', group: 'family' },
  { kind: 'sister', label: 'Sister', group: 'family' },
  { kind: 'brother', label: 'Brother', group: 'family' },
  { kind: 'sibling', label: 'Sibling', group: 'family' },
  { kind: 'daughter', label: 'Daughter', group: 'family' },
  { kind: 'son', label: 'Son', group: 'family' },
  { kind: 'child', label: 'Child', group: 'family' },
  { kind: 'grandparent', label: 'Grandparent', group: 'family' },
  { kind: 'grandchild', label: 'Grandchild', group: 'family' },
  { kind: 'aunt', label: 'Aunt', group: 'family' },
  { kind: 'uncle', label: 'Uncle', group: 'family' },
  { kind: 'cousin', label: 'Cousin', group: 'family' },
  { kind: 'niece', label: 'Niece', group: 'family' },
  { kind: 'nephew', label: 'Nephew', group: 'family' },
  { kind: 'in-law', label: 'In-law', group: 'family' },
  { kind: 'manager', label: 'Manager', group: 'work' },
  { kind: 'skip-level', label: 'Skip-level', group: 'work' },
  { kind: 'direct-report', label: 'Direct report', group: 'work' },
  { kind: 'colleague', label: 'Colleague', group: 'work' },
  { kind: 'executive', label: 'Executive', group: 'work' },
  { kind: 'assistant', label: 'Assistant', group: 'work' },
  { kind: 'mentor', label: 'Mentor', group: 'work' },
  { kind: 'client', label: 'Client', group: 'work' },
  { kind: 'vendor', label: 'Vendor', group: 'work' },
  { kind: 'recruiter', label: 'Recruiter', group: 'work' },
  { kind: 'friend', label: 'Friend', group: 'personal' },
  { kind: 'neighbor', label: 'Neighbor', group: 'personal' },
  { kind: 'doctor', label: 'Doctor', group: 'personal' },
] as const;
export type RelationshipKind = (typeof RELATIONSHIP_WORDS)[number]['kind'] | 'other';
export const RELATIONSHIP_GROUPS = [
  { group: 'family', label: 'Family' },
  { group: 'work', label: 'Work' },
  { group: 'personal', label: 'Personal' },
] as const;

const fold = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');

/** The vocabulary word a relationship the user wrote matches, ignoring case and spacing, else `other`. */
export function relationshipKindOf(text: string): RelationshipKind {
  const folded = fold(text);
  return RELATIONSHIP_WORDS.find((word) => word.kind === folded || fold(word.label) === folded)?.kind ?? 'other';
}

/**
 * A group's level: what Brief does with its members' information once the
 * surfaces read it. Forward comes first; Usual is newest first, as Brief works
 * now; Quiet is kept out of the way but always findable.
 */
export const CONTACT_LEVELS = ['forward', 'usual', 'quiet'] as const;
export type ContactLevel = (typeof CONTACT_LEVELS)[number];
export const LEVEL_LABEL: Record<ContactLevel, string> = {
  forward: 'Always',
  usual: 'By priority',
  quiet: 'Never',
};
/** How many of the level mark's three squares are filled. */
export const LEVEL_MARKS: Record<ContactLevel, 1 | 2 | 3> = { forward: 3, usual: 2, quiet: 1 };

/** Where a Contact's effective level came from: a group, or one of the two built-in rows. */
export type LevelSource =
  | { kind: 'group'; groupId: string; name: string; rank: number; origin?: 'local' | 'imported'; scopeName?: string }
  | { kind: 'unknown' }
  | { kind: 'everyone' }
  | { kind: 'services' }
  | { kind: 'personal' }
  | { kind: 'favorites' };

export interface ContactGroup {
  id: string;
  name: string;
  rank: number;
  level: ContactLevel;
  memberCount: number;
  /** The relationships its members have, most common first, for the Groups page's line under each name. */
  relationships: string[];
  /** Local groups predate origin metadata; imported groups carry source-qualified fields below. */
  origin?: 'local' | 'imported';
  scopeName?: string;
  /** Pinned in Brief (refresh-people-and-suggest-groups D2): shown in Favorites. Never favorites the members. */
  favorite?: boolean;
  /** A local Group the user archived: shown under Imported & legacy groups. Presentation only. */
  archived?: boolean;
}

export interface ImportedContactGroup extends ContactGroup {
  origin: 'imported';
  source: 'apple-contacts' | 'google-contacts';
  accountId: string;
  accountKey: string;
  nativeGroupId: string;
  scopeName: string;
  readOnly: true;
  memberTotal: number | null;
  /** Acquired native membership keys without a held, eligible card. Shared Contact holders do not increase this count. */
  unresolvedCount: number;
  incomplete: boolean;
}

export interface PriorityDefaults {
  everyone: ContactLevel;
  services: ContactLevel;
  favorites: ContactLevel;
  /** Unknown is Never on upgrade until the user chooses another default. */
  unknown: ContactLevel;
}

export interface ContactGroupsView {
  groups: ContactGroup[];
  /** Continue from the last returned group; null means the catalog is complete. */
  nextCursor?: string | null;
  defaults: PriorityDefaults;
  /** Contacts in no group, people and services, for the built-in rows. */
  ungrouped: { people: number; services: number };
}

/** A group's membership on one Contact, as its rail and header show it. */
export interface ContactGroupRef {
  id: string;
  name: string;
  rank: number;
  level: ContactLevel;
  origin?: 'local' | 'imported';
  scopeName?: string;
}

/** How an identity came to the Contact the panel shows. */
export type IdentityOrigin = 'card' | 'matched' | 'attached' | 'shared';

/** What Brief already holds for an identity the user is typing (New contact, Attach). */
export interface IdentityPreview {
  /** The identity as Brief stores it, or null when the text is not a valid email, phone or handle. */
  identity: { kind: 'email' | 'phone' | 'handle'; value: string } | null;
  /** Why the text was refused. */
  error: 'invalid-email' | 'invalid-phone' | 'empty' | null;
  /** The Contacts holding it now; one with no known name becomes the Contact it is given to. */
  holders: Array<{ id: string; name: string; nameKnown: boolean }>;
  /** Its records, so the dialog can say what comes along. */
  records: number;
  sources: string[];
}

export type IdentityPlacement = 'move' | 'share';

/** The Identities page's tabs. */
export const IDENTITY_FILTERS = ['all', 'shared', 'attached', 'unnamed'] as const;
export type IdentityFilter = (typeof IDENTITY_FILTERS)[number];

/** One row of the Identities page: the identity and every Contact holding it. */
export interface IdentityListRow {
  kind: 'email' | 'phone' | 'handle';
  value: string;
  /** A shared identity's label, when the user gave one. */
  label: string | null;
  origin: IdentityOrigin;
  sources: string[];
  records: number;
  holders: Array<{ id: string; name: string; nameKnown: boolean }>;
}
export interface IdentitiesPage {
  items: IdentityListRow[];
  nextCursor: string | null;
  counts?: Record<IdentityFilter, number>;
  /** Contacts are being regrouped; the list may be incomplete. */
  updating: boolean;
}

export interface NewContactInput {
  name: string;
  relationship?: string | null | undefined;
  groupIds?: string[] | undefined;
  /** Each identity with the choice made for it and, from its preview, the named Contacts that held it then: a holder named since (a new one, or an unnamed one a card named) refuses the write. */
  identities?:
    | Array<{
        kind: 'email' | 'phone' | 'handle';
        value: string;
        placement: IdentityPlacement;
        knownHolders?: string[] | undefined;
      }>
    | undefined;
}

/** Where a Contact favorite comes from (refresh-people-and-suggest-groups D2). A source star is read-only in Brief. */
export type FavoriteOrigin =
  { kind: 'brief' } | { kind: 'google-contacts'; accountId: string; accountLabel: string; readOnly: true };

/** A pinned Group with a bounded preview of its members, A–Z. */
export type PinnedContactGroup = (ContactGroup | ImportedContactGroup) & {
  preview: Array<{ id: string; displayName: string }>;
};

export interface PinnedGroupsPage {
  groups: PinnedContactGroup[];
  total: number;
  nextCursor: string | null;
}

/** Brief-local Group presentation: pin into Favorites, archive (local Groups only). */
export interface ContactGroupPresentationPatch {
  groupId: string;
  favorite?: boolean | undefined;
  archived?: boolean | undefined;
}
