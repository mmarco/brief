/**
 * Navigation to the Content detail screen (`/content/:id`).
 *
 * One module so the route shape — and its encoding — lives in exactly one
 * place. Content ids legitimately contain colons and slashes
 * (`gmail:CAH…@mail.gmail.com`, `apple-calendar:<ext>:<startMs>`), so the
 * id MUST be percent-encoded into the path segment; `useParams` decodes it
 * back on the other side.
 */

import { brief } from './brief.js';
import type { SourceKind } from '../../../shared/web/sourceDescriptors.js';
import { assertNever } from '../../../shared/web/assertNever.js';
export function contentHref(id: string): string {
  return `/content/${encodeURIComponent(id)}`;
}

/** The Content tab of each address-book source's cards; a source without one has no card page. */
const CARD_TABS = { 'apple-contacts': 'apple-cards', 'google-contacts': 'google-cards' } as const;

export function sourceCardHref(source: keyof typeof CARD_TABS, recordId: string, accountId?: string): string {
  const params = new URLSearchParams({ tab: CARD_TABS[source], record: recordId });
  if (source === 'google-contacts' && accountId) params.set('account', accountId);
  return `/content?${params.toString()}`;
}

/** Open an address-book card on its card tab; other source records use their Content detail. */
export function sourceRecordHref(source: SourceKind, recordId: string, accountId?: string): string {
  switch (source) {
    case 'apple-contacts':
      return sourceCardHref(source, recordId);
    case 'google-contacts':
      return sourceCardHref(source, recordId, accountId);
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'imessage':
    case 'apple-notes':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'whatsapp':
    case 'obsidian':
    case 'slack':
    case 'teams':
      return contentHref(recordId);
    default:
      return assertNever(source);
  }
}

/**
 * A Slack profile card (D117): Slack's records are messages and profiles of
 * one kind, so a card is told by the hit's `kind`. It has no card page and no
 * Content detail: like main's Search folding, it is reached only through its
 * Contact (`contactOfSlackCard`), never as a record row.
 */
export function isSlackCard(hit: { source: string; kind?: string | undefined }): boolean {
  return hit.source === 'slack' && hit.kind === 'card';
}

/** The Contact page of a Slack record that is a profile card, else null (a message, or a card no Contact holds). */
export async function contactOfSlackCard(recordId: string): Promise<string | null> {
  const contactId = await brief().getContactForSourceCard(recordId);
  return contactId ? `/contact/${encodeURIComponent(contactId)}` : null;
}
