/** Search: the typed text through the one engine Search and Ask share (src/db/search.ts). */
import type { Db } from '../../db/index.js';
import { resolveSearchContact, searchCurrentSources } from '../../db/search.js';
import { chatRecordTarget } from '../../db/chat/chatTargets.js';
import type { SearchHit, SearchResults } from '../../shared/web/types/search.js';
import { searchGoogleDriveOnline } from '../google/googleDriveOnlineSearch.js';
import type { GoogleDriveLiveClientFactory } from '../google/googleDriveLiveClient.js';
import type { DomainHandlers } from './registry.js';
import { countsByGroup, type SearchCounts } from '../../shared/web/searchGroups.js';
import type { RagSourceCounts } from '../../shared/web/ragSearch.js';

type Retrieval = NonNullable<Parameters<typeof searchCurrentSources>[2]> & {
  counts(query: string, signal?: AbortSignal, contactId?: string): Promise<RagSourceCounts>;
};

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SearchRequest = keyof ReturnType<typeof createSearchIpc>;

export function createSearchIpc(deps: {
  db: () => Db | null | undefined;
  retrieval: () => Retrieval | undefined;
  region: () => string;
  driveClient?: GoogleDriveLiveClientFactory;
}) {
  const active = new Map<number, AbortController>();
  return {
    search: (_e, query, opts) => {
      const db = deps.db();
      if (!db) throw new Error('DB not open');
      // Teams messages are ordinary records of the shared index (unify-teams-shared-surfaces): one hit each.
      return searchCurrentSources(db, query, deps.retrieval(), opts, { region: deps.region() }).then((results) =>
        withTeamsTargets(db, results),
      );
    },
    // Counted in the retrieval worker, never on main; an unavailable worker rejects (the tabs then show no counts).
    searchCounts: async (_e, query, requested): Promise<SearchCounts> => {
      const retrieval = deps.retrieval();
      if (!retrieval) throw new Error('retrieval-unavailable');
      if (!query.trim()) return { ...countsByGroup({}), indexing: false };
      const db = deps.db();
      const contactId = requested === undefined ? undefined : db ? resolveSearchContact(db, requested) : undefined;
      if (requested !== undefined && !contactId) throw Error('The selected Contact is unavailable');
      const reply = contactId ? await retrieval.counts(query, undefined, contactId) : await retrieval.counts(query);
      const groups = countsByGroup(reply.counts, reply.capped);
      return { ...groups, indexing: reply.indexing };
    },
    onlineDriveSearch: async (event, query) => {
      const db = deps.db();
      if (!db) throw new Error('DB not open');
      const key = event.sender.id;
      active.get(key)?.abort();
      const controller = new AbortController();
      active.set(key, controller);
      try {
        return await searchGoogleDriveOnline(
          db,
          query,
          (account, signal) => {
            if (!deps.driveClient) throw new Error('drive-unavailable');
            return deps.driveClient(account, signal);
          },
          controller.signal,
        );
      } finally {
        if (active.get(key) === controller) active.delete(key);
      }
    },
    cancelOnlineDriveSearch: (event) => {
      const key = event.sender.id;
      active.get(key)?.abort();
      active.delete(key);
    },
  } satisfies DomainHandlers;
}

/**
 * A Teams hit opens the exact message in its conversation, the thread for a reply (microsoft-teams "Inspect a search
 * result or citation"). Each hit names that target; a message that is no longer readable keeps none and opens as a
 * record.
 */
function withTeamsTargets(db: Db, results: SearchResults): SearchResults {
  if (!results.sourceHits?.some((hit) => hit.source === 'teams')) return results;
  return {
    ...results,
    sourceHits: results.sourceHits.map((hit): SearchHit => {
      if (hit.source !== 'teams') return hit;
      let target: ReturnType<typeof chatRecordTarget> = null;
      try {
        target = chatRecordTarget(db, hit.recordId);
      } catch {
        target = null;
      }
      return target
        ? {
            ...hit,
            chatTarget: { nativeConversationId: target.conversation.nativeConversationId, parentId: target.parentId },
          }
        : hit;
    }),
  };
}
