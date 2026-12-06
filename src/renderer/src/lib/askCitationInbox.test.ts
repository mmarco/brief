import { it, expect } from 'vitest';
import type { ContextItem } from '../../../shared/web/types';
import { citationDestinationHref, savedCopyHref, resolveAskCitationInbox } from './askCitationInbox';
function copy(source: string): ContextItem {
  return {
    id: 'copy / one',
    chatId: 'chat / one',
    messageId: 'answer',
    contentId: 'record',
    reference: { kind: 'source', source, accountId: 'A', recordId: 'record' },
    entry: {
      contentId: 'record',
      source,
      context: 'personal',
      timestamp: 1,
      title: 'Frozen title',
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: 'Frozen text',
    },
    origin: 'retrieval',
    attachedAt: 1,
    sourceRemoved: false,
    toolCallId: null,
    sentAs: 'snippet',
  } as ContextItem;
}
it.each(['slack', 'imessage', 'whatsapp', 'gmail', 'apple-mail', 'outlook-mail'])(
  'routes %s to Ask without inspecting live data',
  async (source) => {
    const item = copy(source),
      before = JSON.stringify(item);
    const href = '/ask/chat%20%2F%20one?thread=copy%20%2F%20one';
    expect(citationDestinationHref(item)).toBe(href);
    expect(await resolveAskCitationInbox(item)).toEqual({ kind: 'thread', href });
    expect(JSON.stringify(item)).toBe(before);
  },
);
it('opens Slack profile cards and non-message sources in the current-content pane with separate saved-copy routes', async () => {
  const card = copy('slack');
  card.entry.metadataLines = ['Slack profile: Ada'];
  for (const item of [card, copy('apple-notes'), copy('google-calendar')]) {
    expect(citationDestinationHref(item)).toBe('/ask/chat%20%2F%20one?thread=copy%20%2F%20one');
    expect(await resolveAskCitationInbox(item)).toEqual({
      kind: 'thread',
      href: '/ask/chat%20%2F%20one?thread=copy%20%2F%20one',
    });
    expect(savedCopyHref(item)).toBe('/ask/chat%20%2F%20one/sources/copy%20%2F%20one');
  }
});
it('lets the authorized pane resolve historical and removed message copies honestly', () => {
  const item = copy('slack');
  delete item.reference;
  item.sourceRemoved = true;
  expect(citationDestinationHref(item)).toContain('?thread=');
  expect(savedCopyHref(item)).toBe('/ask/chat%20%2F%20one/sources/copy%20%2F%20one');
});
