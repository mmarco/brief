import { describe, expect, it } from 'vitest';
import { describeNavigationScreen } from './navigationScreen';

describe('describeNavigationScreen', () => {
  it('keeps Knowledge filters on one visit and gives each selected item its own return point', () => {
    expect(describeNavigationScreen('/knowledge?view=notes&source=obsidian')).toEqual({
      screenKey: 'knowledge',
      label: 'Knowledge',
    });
    expect(describeNavigationScreen('/knowledge?item=note%3Ar1')).toEqual({
      screenKey: 'knowledge-reader:note:r1',
      label: 'Knowledge item',
    });
    expect(describeNavigationScreen('/knowledge?item=note%3Ar1').screenKey).not.toBe(
      describeNavigationScreen('/knowledge?item=attachment%3Ar1%3Aa1').screenKey,
    );
  });
  // Value: protects=the trail names a visit to the home route Priorities (app-navigation-history "History label");
  // fails_when=the home route keeps the Today screen or label; why_new=add-inbox-priorities 5.1
  it.each(['/', '', '/?from=launch', '/today'])('names the home route %j Priorities', (href) => {
    expect(describeNavigationScreen(href)).toEqual({ screenKey: 'priorities', label: 'Priorities' });
  });

  it('matches Inbox draft authorization and record precedence', () => {
    expect(describeNavigationScreen('/inbox/drafts?draft=d1').screenKey).toBe('inbox-draft:d1');
    expect(describeNavigationScreen('/inbox/drafts?record=r1&draft=d1').screenKey).toBe('inbox-reader://r1');
    expect(describeNavigationScreen('/inbox/sent?draft=d1').screenKey).toBe('inbox');
    expect(describeNavigationScreen('/inbox/drafts?draft=').screenKey).toBe('inbox');
    expect(describeNavigationScreen(`/inbox/drafts?draft=${'d'.repeat(1025)}`).screenKey).toBe('inbox');
  });

  // Value: protects=New message and each Edit draft are screens of their own, so opening one from an Inbox list or
  // reader adds a visit Back returns from, and the screen names only the draft's record id; fails_when=compose
  // shares the list's screen (a drilldown would replace the list visit) or two drafts share one; why_new=6.4
  it('gives New message and each Edit draft their own screens', () => {
    expect(describeNavigationScreen('/inbox/compose')).toEqual({
      screenKey: 'inbox-compose:new',
      label: 'New message',
    });
    expect(describeNavigationScreen('/inbox/compose?source=gmail&account=G')).toEqual({
      screenKey: 'inbox-compose:new',
      label: 'New message',
    });
    expect(describeNavigationScreen('/inbox/compose?draft=r1')).toEqual({
      screenKey: 'inbox-compose:draft:r1',
      label: 'Edit draft',
    });
    expect(describeNavigationScreen('/inbox/compose?draft=r2').screenKey).toBe('inbox-compose:draft:r2');
    // A draft whose record id is `new` is still that draft, never New message.
    expect(describeNavigationScreen('/inbox/compose?draft=new').screenKey).toBe('inbox-compose:draft:new');
    expect(describeNavigationScreen(`/inbox/compose?draft=${'d'.repeat(1025)}`).screenKey).toBe('inbox-compose:new');
  });

  it.each([
    ['/inbox', 'Inbox'],
    ['/inbox/unread', 'Unread'],
    ['/inbox/threads', 'Threads'],
    ['/inbox/starred', 'Starred'],
    ['/inbox/drafts', 'Drafts'],
    ['/inbox/sent', 'Sent'],
  ])('names the addressed Inbox destination %s', (href, label) => {
    expect(describeNavigationScreen(`${href}?only=email`).label).toBe(label);
  });

  it('distinguishes Settings list and sections while keeping an honest label', () => {
    const list = describeNavigationScreen('/settings');
    const general = describeNavigationScreen('/settings/general');
    const google = describeNavigationScreen('/settings/google');
    expect(new Set([list.screenKey, general.screenKey, google.screenKey]).size).toBe(3);
    expect(google.label).toBe('Settings');
  });

  it('scopes native conversation identities by account', () => {
    expect(describeNavigationScreen('/chat/conversation/account-one/C123').screenKey).not.toBe(
      describeNavigationScreen('/chat/conversation/account-two/C123').screenKey,
    );
    expect(describeNavigationScreen('/chat/conversation/account-one/C123').label).toBe('Conversation');
  });

  it('keeps incidental query, selection and list page changes in one screen', () => {
    expect(describeNavigationScreen('/search?q=hello&page=3').screenKey).toBe(
      describeNavigationScreen('/search?q=other').screenKey,
    );
    expect(describeNavigationScreen('/ask/chat-one?thread=source-a&threadRecord=one').screenKey).toBe(
      describeNavigationScreen('/ask/chat-one?thread=source-a&threadRecord=two').screenKey,
    );
    expect(describeNavigationScreen('/content/id-one?selected=2').screenKey).toBe(
      describeNavigationScreen('/content/id-one').screenKey,
    );
  });

  it('distinguishes scoped saved sources and returns honest labels', () => {
    const first = describeNavigationScreen('/ask/chat-one/sources/source-a');
    const second = describeNavigationScreen('/ask/chat-two/sources/source-a');
    expect(first.screenKey).not.toBe(second.screenKey);
    expect(describeNavigationScreen('/ask/chat-one?thread=source-a').screenKey).not.toBe(
      describeNavigationScreen('/ask/chat-one?thread=source-b').screenKey,
    );
    expect(first.label).toBe('Saved source');
    expect(describeNavigationScreen('/contact/person-one').label).toBe('Contact');
    expect(describeNavigationScreen('/content/record-one').label).toBe('Record');
    expect(describeNavigationScreen('/ask/chat-one').label).toBe('Ask');
  });

  // Value: protects=each record cited in the Assistant dock is its own screen, so a second citation extends the trail
  // (assistant-dock "A dock citation opens the cited record beside the dock"); fails_when=two citations share a key.
  it('names each dock citation as its own screen', () => {
    expect(describeNavigationScreen('/cited/c1?thread=copy-0')).toEqual({
      screenKey: 'cited:c1/copy-0',
      label: 'Cited source',
    });
    expect(describeNavigationScreen('/cited/c1?thread=copy-1&threadRecord=m2').screenKey).toBe('cited:c1/copy-1');
  });
});
