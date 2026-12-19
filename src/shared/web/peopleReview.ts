/** People › Review (restructure-people-three-tabs): the one queue of decisions about who a sender is. */
import type { NameSuggestion } from './contactRecognition';
import type { InboxSource } from './types/sourceInspection';

/** A sender is reviewed by an address, a number or a handle, never by a card. */
export type ReviewIdentity = { kind: 'email' | 'phone' | 'handle'; value: string };

export const REVIEW_SECTIONS = ['new-senders', 'same-person', 'suggested-groups'] as const;
export type ReviewSection = (typeof REVIEW_SECTIONS)[number];
/** A new sender is listed while its latest held incoming Direct message is at most this old. */
export const REVIEW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface PeopleReviewCounts {
  newSenders: number;
  samePerson: number;
  suggestedGroups: number;
  total: number;
  /** Contact recognition has not completed: more items can appear, and 0 is not a confirmed value. */
  incomplete: boolean;
}

/** A group is one decision. Candidates are in merge survivor order. */
export interface ContactNameMatch {
  kind: 'name-match';
  contactId: string;
  revision: string;
  candidates: Array<{
    contactId: string;
    displayName: string;
    identifier: string;
    source: string;
    reason: string;
    itemCount: number;
  }>;
}

export type PeopleReviewItem =
  | ContactNameMatch
  | {
      kind: 'new-sender';
      contactId: string;
      identity: ReviewIdentity;
      identifier: string;
      suggestion: NameSuggestion | null;
      /** The name review token for `identity`; a saved answer is refused when it changed. */
      revision: string;
      /** Held incoming Direct messages to the user in the window. */
      messageCount: number;
      /** The latest of them; null for a sender opened through Review again with no message in the window. */
      latest: { recordId: string; source: InboxSource; accountId: string; at: number; snippet: string } | null;
      /** The sender has a personal attention choice already (Review again). */
      decided: boolean;
    }
  | {
      kind: 'same-person';
      contactId: string;
      identity: ReviewIdentity;
      identifier: string;
      suggestion: NameSuggestion;
      revision: string;
      /** The one Known Contact with the suggested name. */
      target: { contactId: string; displayName: string };
    }
  | { kind: 'suggested-group'; suggestionId: string; name: string; memberCount: number };

export interface PeopleReviewPage {
  items: PeopleReviewItem[];
  nextCursor: string | null;
}
