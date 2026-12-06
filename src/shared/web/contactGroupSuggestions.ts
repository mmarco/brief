/**
 * AI-assisted Group suggestions (refresh-people-and-suggest-groups). Public types shared by main, the reader catalog
 * and the renderer. Suggestions are not Contact Groups: only acceptance creates an ordinary local Group.
 */

/**
 * The shipped grouping prompt (D3). It guides how code-selected conversations are interpreted. It is separate from
 * Ask's instructions, and the fixed envelope around it keeps conversations inert and IDs restricted.
 */
export const DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS = `Suggest useful groups of people the user regularly talks with: a family, a team, a project, a club or another lasting relationship or collaboration.
Prefer groups the conversations clearly support. Give each group a short, natural name and a one- or two-sentence reason that cites what the people have in common.
Skip one-off threads, newsletters and automated senders. Do not suggest a group that only repeats a single group chat unless it is clearly a lasting group.`;

/** Feature-specific settings, persisted in preferences (PREFS_VERSION 19). */
export interface GroupSuggestionSettings {
  /** Automatic analysis; never true without a consented route. */
  enabled: boolean;
  /** The saved, nonblank grouping prompt. */
  instructions: string;
  /** Increments on each saved prompt; 0 is the shipped prompt never saved. */
  instructionsRevision: number;
  /** The backend/model fingerprint the user enabled analysis for, e.g. `anthropic:claude-x`. */
  consentedRoute: string | null;
  /** Increments on every saved change; fences late completions. */
  generation: number;
}

export interface PeoplePreferences {
  groupSuggestions: GroupSuggestionSettings;
}

export const DEFAULT_GROUP_SUGGESTION_SETTINGS: GroupSuggestionSettings = {
  enabled: false,
  instructions: DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
  instructionsRevision: 0,
  consentedRoute: null,
  generation: 0,
};

export const DEFAULT_PEOPLE_PREFERENCES: PeoplePreferences = { groupSuggestions: DEFAULT_GROUP_SUGGESTION_SETTINGS };

/**
 * A Settings save. `enabled: true` must carry the current route fingerprint; `instructions` must be nonblank;
 * `resetInstructions` saves the shipped prompt.
 */
export interface GroupSuggestionSettingsPatch {
  enabled?: boolean | undefined;
  consentedRoute?: string | undefined;
  instructions?: string | undefined;
  resetInstructions?: boolean | undefined;
}

export type GroupSuggestionSettingsError = 'route-consent-required' | 'instructions-required';

/** The v1 analysis bounds (D4, D6). Analysis bounds only: Ask's whole-record tools are unchanged. */
export const GROUP_SUGGESTION_LIMITS = {
  windowDays: 90,
  records: 200,
  conversations: 50,
  candidates: 50,
  readPage: 50,
  recordCodePoints: 2_000,
  totalCodePoints: 64_000,
  suggestions: 10,
  membersMin: 2,
  membersMax: 50,
  evidenceMin: 1,
  evidenceMax: 5,
  reasonCodePoints: 1_000,
  outputCodePoints: 64_000,
  reviewMembersMax: 500,
  deadlineMs: 180_000,
} as const;

/** The 6 sources whose held conversations can be analyzed. */
export const GROUP_SUGGESTION_SOURCES = [
  'gmail',
  'apple-mail',
  'outlook-mail',
  'imessage',
  'whatsapp',
  'slack',
] as const;
export type GroupSuggestionSource = (typeof GROUP_SUGGESTION_SOURCES)[number];

/** What one run analyzed: counts and the window only, never text. */
export interface GroupSuggestionCoverage {
  windowDays: number;
  windowFrom: number;
  windowTo: number;
  eligibleConversations: number;
  selectedConversations: number;
  selectedRecords: number;
  /** Eligible records in the selected conversations that the run left out. */
  omittedRecords: number;
  truncatedRecords: number;
  textCodePoints: number;
  /** The total text bound stopped selection. */
  textLimited: boolean;
  candidateContacts: number;
  omittedCandidates: number;
  /** Accounts still importing: acquisition is incomplete. */
  importingAccounts: number;
  /** Anything eligible was left out: the run is a sample, never a complete inventory. */
  partial: boolean;
}

/** One candidate Contact the model may name, by its short reference. */
export interface GroupSuggestionCandidate {
  ref: string;
  id: string;
  name: string;
  status: 'known' | 'unknown';
  /** An Unknown Contact keeps the identifier it was seen with. */
  identifier?: string;
}

export interface GroupSuggestionRecordParty {
  /** The candidate reference, or null for an ambiguous or omitted party. */
  candidate: string | null;
  /** A shared identity with no single holder. */
  ambiguous: boolean;
}

export interface GroupSuggestionRecord {
  ref: string;
  recordId: string;
  revision: number;
  source: GroupSuggestionSource;
  accountLabel: string;
  conversation: string;
  date: number;
  /** Sanitized held text, inert data, bounded. */
  text: string;
  truncated: boolean;
  participants: GroupSuggestionRecordParty[];
}

export interface GroupSuggestionConversation {
  ref: string;
  source: GroupSuggestionSource;
  accountLabel: string;
  recordCount: number;
}

/** The bounded, code-selected evidence of one run (D4). */
export interface GroupSuggestionInput {
  window: { from: number; to: number; days: number };
  candidates: GroupSuggestionCandidate[];
  conversations: GroupSuggestionConversation[];
  records: GroupSuggestionRecord[];
  coverage: GroupSuggestionCoverage;
  /** Changes when the selected record versions or candidates change; suppresses unchanged work. */
  fingerprint: string;
}

// ─── Review and acceptance (D7, D8, D10) ──────────────────────────────────────────────────────────────────────────

/** The Group priority chosen before Create group: Always, By priority, Never. */
export type GroupSuggestionLevel = 'forward' | 'usual' | 'quiet';

export type GroupSuggestionState = 'pending' | 'dismissed' | 'accepted';

export interface GroupSuggestionSummary {
  id: string;
  name: string;
  /** The draft's current member count. */
  memberCount: number;
  state: GroupSuggestionState;
  /** The generated reason, or null once its evidence was removed. */
  reason: string | null;
  evidenceAvailable: boolean;
  /** Made under instructions the user has since changed. */
  previousInstructions: boolean;
  revision: number;
  createdAt: number;
}

export interface GroupSuggestionsPage {
  items: GroupSuggestionSummary[];
  nextCursor: string | null;
}

export interface GroupSuggestionEvidence {
  recordId: string;
  source: GroupSuggestionSource;
  accountLabel: string;
  date: number | null;
  title: string | null;
  available: boolean;
}

export interface GroupSuggestionDraftMember {
  contactId: string;
  displayName: string;
  status: 'known' | 'unknown';
  origin: 'suggested' | 'added';
  /** False when the Contact merged, disappeared or is hidden: creation is refused until reviewed. */
  available: boolean;
}

export interface GroupSuggestionDraft {
  name: string;
  level: GroupSuggestionLevel;
  members: GroupSuggestionDraftMember[];
  revision: number;
}

export interface GroupSuggestionDetail extends GroupSuggestionSummary {
  evidence: GroupSuggestionEvidence[];
  coverage: GroupSuggestionCoverage;
  draft: GroupSuggestionDraft;
  /** The current mapping of the draft's members; acceptance refuses a different one. */
  contactsRevision: string;
  acceptedGroupId: string | null;
}

/** A draft edit; every field optional. Added members are labelled Added by you. */
export interface GroupSuggestionDraftPatch {
  name?: string | undefined;
  level?: GroupSuggestionLevel | undefined;
  add?: string[] | undefined;
  remove?: string[] | undefined;
}

export interface GroupMemberCandidate {
  contactId: string;
  displayName: string;
  status: 'known' | 'unknown';
  kind: 'person' | 'service';
}

export interface GroupMemberCandidatesPage {
  items: GroupMemberCandidate[];
  nextCursor: string | null;
}

export interface AcceptGroupSuggestionRequest {
  suggestionId: string;
  expectedSuggestionRevision: number;
  expectedDraftRevision: number;
  expectedContactsRevision: string;
  requestId: string;
}

/** The success receipt: the saved Group, its final member count and the applied priority. */
export interface GroupSuggestionReceipt {
  requestId: string;
  suggestionId: string;
  groupId: string;
  groupName: string;
  memberCount: number;
  level: GroupSuggestionLevel;
}

export type GroupSuggestionError =
  | 'suggestion-not-found'
  | 'suggestion-changed'
  | 'draft-changed'
  | 'members-changed'
  | 'members-required'
  | 'too-many-members'
  | 'evidence-unavailable'
  | 'invalid-member'
  | 'invalid-suggestion-cursor';

// ─── Analysis status (D5) ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether analysis can run: off, ready, waiting for the user to enable it for the current backend/model, or refused
 * because the selected cloud backend has no key of its own.
 */
export type GroupSuggestionReadiness = 'off' | 'ready' | 'consent-required' | 'missing-key';

export type GroupSuggestionRunStatus =
  'idle' | 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'insufficient-evidence';

/** What Settings › People and the Groups view show. Never message text. */
export interface GroupSuggestionStatus {
  enabled: boolean;
  readiness: GroupSuggestionReadiness;
  run: GroupSuggestionRunStatus;
  /** A failure code (timeout, provider-error, invalid-output, ...), or null. */
  failure: string | null;
  /** Failed or interrupted automatic work waits for Retry or a saved configuration change. */
  paused: boolean;
  lastRunAt: number | null;
  nextRunAt: number | null;
  coverage: GroupSuggestionCoverage | null;
  backend: string;
  modelId: string | null;
}

/** Settings › People: the saved settings with the current Ask selection they would use (D3). */
export interface GroupSuggestionSettingsView extends GroupSuggestionSettings {
  defaultInstructions: string;
  backend: string;
  modelId: string | null;
  /** The current selection's fingerprint; analysis runs only while it equals `consentedRoute`. */
  routeFingerprint: string;
}

/** A Settings › People save. Enabling binds consent to the current Ask selection in main. */
export interface GroupSuggestionSettingsSave {
  enabled?: boolean | undefined;
  /** Required to enable: the route fingerprint the disclosure showed. */
  expectedRoute?: string | undefined;
  instructions?: string | undefined;
  resetInstructions?: boolean | undefined;
}
