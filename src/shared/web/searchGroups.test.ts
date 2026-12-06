/** The Search page's source tabs (add-search-source-filters): tab ids and their sources. */
import { describe, expect, it } from 'vitest';
import { countsByGroup, groupOfSource, groupSources, isSearchGroupId } from './searchGroups';

describe('search groups', () => {
  // Value: protects=basic-search "Outlook Mail under Mail" and "Counts on the tabs"; fails_when=the outlook-mail descriptor has no search group or position; why_new=new source kind; seam=none
  it('puts Outlook Mail under Mail, after Gmail and Apple Mail, and counts it there', () => {
    expect(groupSources('mail')).toEqual(['gmail', 'apple-mail', 'outlook-mail']);
    expect(groupOfSource('outlook-mail')).toBe('mail');
    const { counts } = countsByGroup({ gmail: 4, 'apple-mail': 2, 'outlook-mail': 3, imessage: 11 });
    expect(counts.mail).toBe(9);
    expect(counts.messages).toBe(11);
    expect(countsByGroup({ 'outlook-mail': 1 }, ['outlook-mail']).capped.mail).toBe(true);
  });
  it('maps sources to tabs and tabs to sources', () => {
    expect(groupOfSource('whatsapp')).toBe('messages');
    expect(groupOfSource('slack')).toBe('messages');
    expect(groupOfSource('apple-contacts')).toBeNull();
    expect(groupSources('all')).toBeNull();
    expect(groupSources('notes')).toEqual(['apple-notes', 'obsidian']);
  });
  it('recognises only known tab ids', () => {
    expect(isSearchGroupId('mail')).toBe(true);
    expect(isSearchGroupId('spam')).toBe(false);
    expect(isSearchGroupId(undefined)).toBe(false);
  });
});
