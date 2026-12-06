/**
 * Search addresses and the explicit Assistant send from the shared field.
 *
 *   /search?q=<query>[&chat=<chatId>][&in=<tab>]   results; `chat` is a saved link
 *
 * `in` is the Search page's source tab (add-search-source-filters,
 * shared/web/searchGroups.ts); absent or unknown reads as All, and Ask carries
 * it to preserve Search provenance in saved links.
 *
 * The URL preserves the query across reload and history navigation. Changing
 * the query drops `chat`. The top bar submits through askInSidebar and leaves
 * the results address unchanged.
 */
import { questionWithMention, type DraftContact } from './contactMention.js';
import type { AssistantSearchRequest } from './assistantDraft.js';
import { brief } from './brief.js';
import { isSearchable, searchQueryOf } from './searchTyping.js';
import { isSearchGroupId, type SearchGroupId } from '../../../shared/web/searchGroups.js';

const withScope = (
  params: URLSearchParams,
  group: SearchGroupId | undefined,
  contactId?: string,
  contactAt?: number,
): URLSearchParams => {
  if (group && group !== 'all') params.set('in', group);
  if (contactId) {
    params.set('contact', contactId);
    const length = params.get('q')?.length ?? 0;
    if (contactAt !== undefined && contactAt < length) params.set('contactAt', String(Math.max(0, contactAt)));
  }
  return params;
};

/** The full-window results route for a query, the chat it already asked when there is one, and its tab. */
export function searchHref(
  query: string,
  chatId?: string | null,
  group?: SearchGroupId,
  contactId?: string,
  contactAt?: number,
): string {
  const params = new URLSearchParams({ q: query });
  if (chatId) params.set('chat', chatId);
  return `/search?${withScope(params, group, contactId, contactAt).toString().replace(/\+/g, '%20')}`;
}

/** The query, chat and tab a Search or Ask address carries; an unknown tab reads as All. */
export function searchAskOf(search: string): {
  q: string | null;
  chatId: string | null;
  group: SearchGroupId;
  contactId?: string;
  contactAt?: number;
} {
  const params = new URLSearchParams(search);
  const group = params.get('in');
  const contactId = params.get('contact');
  const rawOffset = params.get('contactAt');
  const contactAt = rawOffset !== null && /^\d+$/u.test(rawOffset) ? Number(rawOffset) : undefined;
  const q = params.get('q');
  return {
    q,
    chatId: params.get('chat') || null,
    group: isSearchGroupId(group) ? group : 'all',
    ...(contactId ? { contactId } : {}),
    ...(contactId && contactAt !== undefined && contactAt <= (q?.length ?? 0) ? { contactAt } : {}),
  };
}

function sendSearchQuestion(question: string, contact?: DraftContact) {
  return brief().askSend({
    chatId: null,
    parentMessageId: null,
    ...questionWithMention(question, contact),
  });
}

export async function askInSidebar(query: string, contact?: DraftContact): Promise<AssistantSearchRequest> {
  if (!isSearchable(searchQueryOf(query).trim())) {
    return { chatId: null, question: contact ? query : '', contact };
  }
  const { chatId } = await sendSearchQuestion(query, contact);
  return { chatId };
}
