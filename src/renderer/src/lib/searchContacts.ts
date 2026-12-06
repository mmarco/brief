/**
 * Contacts whose name contains the typed text, for pickers (the merge picker,
 * adding someone to a group). It walks People by name, 100 at a time, and
 * stops at nine matches; it is a search, not a paged list.
 */
import { brief } from './brief.js';
import type { ContactSummary } from '../../../shared/web/types.js';

const PAGE = 100;

export async function searchContactsByName(query: string, signal: AbortSignal): Promise<ContactSummary[]> {
  const needle = query.trim().toLocaleLowerCase();
  const found: ContactSummary[] = [];
  let cursor: string | null = null;
  do {
    if (signal.aborted) return [];
    const page = await brief().listContactsPage({ limit: PAGE, filter: 'all', ...(cursor ? { cursor } : {}) });
    if (signal.aborted) return [];
    for (const item of page.items) {
      if (item.displayName.toLocaleLowerCase().includes(needle)) found.push(item);
      if (found.length >= 9) break;
    }
    cursor = page.nextCursor;
  } while (cursor && found.length < 9);
  return found;
}
