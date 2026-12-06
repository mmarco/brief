/** Search addresses and the explicit Assistant send from the shared field. */
import { describe, expect, it, vi } from 'vitest';
import { askInSidebar, searchAskOf, searchHref } from './searchAskLink';
import { setBriefForTests } from './brief.js';

describe('addresses', () => {
  it('percent-encodes the query into ?q=', () => {
    expect(searchHref('anna@gmail.com "q3"&ai=1 #x')).toBe('/search?q=anna%40gmail.com%20%22q3%22%26ai%3D1%20%23x');
  });
  it('round-trips any query and saved chat link', () => {
    for (const q of ['offsite budget', 'a&b#c', 'São Paulo 東京 ', '100% +1']) {
      const s = searchHref(q, 'chat-1');
      expect(searchAskOf(s.slice(s.indexOf('?')))).toEqual({ q, chatId: 'chat-1', group: 'all' });
    }
  });
  it('carries no presentation mode', () => {
    expect(searchAskOf('?view=files')).toEqual({ q: null, chatId: null, group: 'all' });
  });
});

describe('source tab in the address (add-search-source-filters)', () => {
  it('writes &in= for a tab other than All and reads it back', () => {
    expect(searchHref('x', null, 'all')).toBe('/search?q=x');
    expect(searchHref('x', null, 'messages')).toBe('/search?q=x&in=messages');
    expect(searchAskOf('?q=x&chat=c&in=notes')).toEqual({ q: 'x', chatId: 'c', group: 'notes' });
  });
  it('reads an unknown tab as All', () => {
    expect(searchAskOf('?q=x&in=photos').group).toBe('all');
    expect(searchAskOf('?q=x&in=').group).toBe('all');
  });
  it('keeps the tab and Contact in a saved Search link', () => {
    const address = searchHref('What did  say?', 'c', 'mail', 'dan', 9);
    expect(searchAskOf(address.slice(address.indexOf('?')))).toEqual({
      q: 'What did  say?',
      chatId: 'c',
      group: 'mail',
      contactId: 'dan',
      contactAt: 9,
    });
  });
});

describe('askInSidebar', () => {
  it('sends a searchable question once and returns the chat for the Assistant dock', async () => {
    const askSend = vi.fn(async () => ({ chatId: 'new-chat', userMessageId: 'u', assistantMessageId: 'a' }));
    setBriefForTests({ askSend });
    await expect(askInSidebar(' budget ')).resolves.toEqual({ chatId: 'new-chat' });
    expect(askSend).toHaveBeenCalledWith({ chatId: null, parentMessageId: null, question: 'budget' });
  });

  it('keeps a Contact mention in the first question', async () => {
    const askSend = vi.fn(async () => ({ chatId: 'new-chat', userMessageId: 'u', assistantMessageId: 'a' }));
    setBriefForTests({ askSend });
    await askInSidebar('What did  say?', { contactId: 'dan', label: 'Dan Sopel', offset: 9 });
    expect(askSend).toHaveBeenCalledWith({
      chatId: null,
      parentMessageId: null,
      question: 'What did @Dan Sopel say?',
      mention: { contactId: 'dan', start: 9, end: 19 },
    });
  });

  it('keeps an empty Contact question as an unsent draft', async () => {
    const askSend = vi.fn();
    setBriefForTests({ askSend });
    const contact = { contactId: 'dan', label: 'Dan Sopel', offset: 0 };
    await expect(askInSidebar('', contact)).resolves.toEqual({ chatId: null, question: '', contact });
    expect(askSend).not.toHaveBeenCalled();
  });

  it('passes a send refusal to the field without changing its address', async () => {
    setBriefForTests({
      askSend: async () => {
        throw new Error('DB not open');
      },
    });
    await expect(askInSidebar('budget')).rejects.toThrow('DB not open');
  });
});
