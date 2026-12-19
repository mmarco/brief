/** Search payloads. Part of the shared types (src/shared/web/types.ts re-exports every file here). */
import type { ContactSummary } from './contacts.js';
import type { SearchGroupId } from '../searchGroups.js';

// ─── Increment 3: Search IPC payloads ─────────────────────────────────────

/**
 * The state of the search engine's leg (basic-rag-search). Contacts come back
 * in every state; only source hits can be missing or incomplete.
 *   ok           the engine answered (zero hits is still ok)
 *   indexing     records are still being indexed, so an empty page is not a complete no-match
 *   unavailable  the retrieval worker failed or exited
 */
export type SearchContentStatus = 'ok' | 'indexing' | 'unavailable';

/** A Contact a Search record came through (read-contacts-through-identities). */
export interface SearchHitVia {
  contactId: string;
  name: string;
}

/**
 * Where a record lives, for a result row's second line (search-ask-together):
 * derived in main from the stored record and the current Contacts grouping
 * (src/db/searchPlace.ts), never from the index or a model. The renderer
 * turns it into text (lib/searchRowText.ts).
 *   sender  messaging only: who sent it ("You" when `self`)
 *   where   dm: `with` names the other person only when the user sent it;
 *           group: its name, or null when unnamed (then `firstNames`), and
 *           its member count including the user;
 *           label: mailbox, account, calendar, folder, vault or Drive location
 *   people  the non-self parties shown after the place, `total` of them
 */
export interface SearchHitPlace {
  sender: { self: boolean; name: string; contacts?: Array<{ id: string; displayName: string }> } | null;
  where:
    | { kind: 'dm'; with: string | null; contacts?: Array<{ id: string; displayName: string }> }
    | {
        kind: 'group';
        name: string | null;
        firstNames: string[];
        members: number;
        contacts?: Array<Array<{ id: string; displayName: string }>>;
      }
    | { kind: 'label'; label: string }
    | null;
  people: { names: string[]; total: number; contacts?: Array<Array<{ id: string; displayName: string }>> } | null;
}

/**
 * A Content row of global Search: an engine hit, or a record reached through
 * a matched Contact (`matchedBy: 'person'`), or both. `via` names the matched
 * Contacts it came through. The engine's own `RagHit` is unchanged. `place`
 * and `excerpt` are attached by global Search only (`place` is null when the
 * record could not be read back); Ask's `search` tool never carries them.
 */
export type SearchHit = Omit<import('../ragSearch').RagHit, 'matchedBy'> & {
  matchedBy: import('../ragSearch').RagHit['matchedBy'] | 'person';
  via?: SearchHitVia[];
  place?: SearchHitPlace | null;
  /** The snippet cleaned for the row's first line: no repeated title, no trailing addresses (global Search only). */
  excerpt?: string;
  /** A Teams message's conversation and thread root: its row opens the message there (global Search only). */
  chatTarget?: { nativeConversationId: string; parentId: string | null };
};

export interface SearchResults {
  files?: import('../fileIndex').FileMatch[];
  /** Each matched Contact once; a card the engine found is listed here as its Contact. */
  contacts: ContactSummary[];
  contentStatus: SearchContentStatus;
  /** Current source records (never a contact card), the engine's order fused with the person leg. */
  sourceHits?: SearchHit[];
  /** Why the engine answered with keyword results only. */
  warning?: import('../ragSearch').RagWarning;
}

export interface SearchOptions {
  contactId?: string | undefined;
  /** Per-group cap. Default 8, hard cap MAX_LIMIT (1000). */
  perGroupLimit?: number;
  /** The Search page's source tab (add-search-source-filters); absent or `all` is the unscoped search. */
  group?: SearchGroupId;
}
