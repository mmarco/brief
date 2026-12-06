import { expect, it } from 'vitest';
import type { ChatMessage, ContextItem } from '../../../../shared/web/types.js';
import { citationDestinationHref, dockCitationHref } from '../../lib/askCitationInbox.js';
import { citationMapsByAnswer } from './citationMaps.js';

const messages = [
  { id: 'q', role: 'user' },
  { id: 'a', role: 'assistant' },
] as ChatMessage[];
const item = {
  id: 'copy 1',
  chatId: 'chat/1',
  messageId: 'a',
  contentId: 'gmail:one',
  entry: { source: 'gmail', title: 'Budget', participants: [], metadataLines: [] },
} as unknown as ContextItem;

// Value: protects=the Assistant page and the Contact pane keep the page's reader address, and the dock's citations
// open the cited-record view outside `/ask`, both with the `thread` parameter the citation card reads
// (assistant-dock "A dock citation opens the cited record beside the dock"); fails_when=the dock link is an `/ask`
// address (the shell hides the dock there), or the default changes; why_new=refine-dock-citations-and-inbox-controls 5.2
it('builds each citation link with the host’s destination', () => {
  const page = citationMapsByAnswer(messages, [item]).get('a')!;
  expect(page.hrefs.get('content:gmail:one')).toBe('/ask/chat%2F1?thread=copy%201');
  expect(page.hrefs.get('content:gmail:one')).toBe(citationDestinationHref(item));
  const dock = citationMapsByAnswer(messages, [item], dockCitationHref).get('a')!;
  expect(dock.hrefs.get('content:gmail:one')).toBe('/cited/chat%2F1?thread=copy%201');
  expect(new URL(dock.hrefs.get('content:gmail:one')!, 'http://brief.local').searchParams.get('thread')).toBe('copy 1');
  // Titles and copies do not depend on the destination.
  expect(dock.titles).toEqual(page.titles);
  expect(dock.copies.get('content:gmail:one')).toBe(item);
});
