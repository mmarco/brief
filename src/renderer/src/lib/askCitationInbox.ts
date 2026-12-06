import type { ContextItem } from '../../../shared/web/types.js';

export function savedCopyHref(item: ContextItem): string {
  return `/ask/${encodeURIComponent(item.chatId)}/sources/${encodeURIComponent(item.id)}`;
}

export function citationDestinationHref(item: ContextItem): string {
  return `/ask/${encodeURIComponent(item.chatId)}?thread=${encodeURIComponent(item.id)}`;
}

/**
 * A citation in the Assistant dock (assistant-dock "A dock citation opens the cited record beside the dock"): the cited
 * record's own view in the main area, outside the `/ask` routes, so the dock stays open. It keeps the `thread`
 * parameter of `citationDestinationHref`, which the citation card reads to name its action.
 */
export function dockCitationHref(item: ContextItem): string {
  return `/cited/${encodeURIComponent(item.chatId)}?thread=${encodeURIComponent(item.id)}`;
}

type AskCitationDestination = { kind: 'thread' | 'copy'; href: string };

/** Compatibility gateway: the Ask pane verifies live authority after navigation. */
export async function resolveAskCitationInbox(item: ContextItem): Promise<AskCitationDestination> {
  const href = citationDestinationHref(item);
  return { kind: href === savedCopyHref(item) ? 'copy' : 'thread', href };
}
