/**
 * The no-Contact card of a chat party (messaging-polish D1, final review I3). A Slack party shows its profile name,
 * never its stored `slack:<team>:<user>` identity, and Find in People searches that stored identity, which People
 * search matches through its handle words. Apps, bots, the user and Teams members get no person card.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { directPartner, unresolvedChatParty } from './unresolvedParty';

type ChatDetail = NonNullable<ChatMessage['detail']>;

const slackParty = (extra: Record<string, unknown> = {}) => ({
  role: 'sender' as const,
  self: false,
  name: 'Lena Park',
  address: 'slack:T01:U02',
  bot: false,
  contact: null,
  ...extra,
});
const slackDetail = (participants: unknown[], kind: 'im' | 'channel' = 'im'): ChatDetail =>
  ({
    source: 'slack',
    conversation: { name: kind === 'im' ? 'Lena Park' : 'design', kind, contact: null },
    participants,
  }) as never;
const teamsDetail = (participants: unknown[]): ChatDetail =>
  ({
    source: 'teams',
    conversation: { name: 'Ana', kind: 'direct' },
    participants,
  }) as never;
const message = (source: string, detail: ChatDetail | null, who: unknown = null): ChatMessage =>
  ({ conversation: { source, accountId: 'a', nativeConversationId: 'c' }, detail, who }) as never;

describe('unresolvedChatParty', () => {
  it('a Slack party shows its profile name and searches People by its stored identity', () => {
    const party = slackParty();
    const card = unresolvedChatParty(slackDetail([party], 'channel'), party as never);
    expect(card).toEqual({
      identifier: 'Lena Park',
      searchValue: 'slack:T01:U02',
      suggestedName: null,
      source: 'slack',
      conversationLabel: 'design',
    });
    expect(card?.identifier).not.toMatch(/^slack:/);
  });

  it('a Slack app or bot gets no person card', () => {
    const party = slackParty({ bot: true, name: 'Deploy Bot' });
    expect(unresolvedChatParty(slackDetail([party]), party as never)).toBeUndefined();
  });

  it('a Slack party without a profile name gets no card rather than its internal identity', () => {
    const party = slackParty({ name: null });
    expect(unresolvedChatParty(slackDetail([party]), party as never)).toBeUndefined();
  });

  it('the user and a Teams member get no card', () => {
    const self = slackParty({ self: true, name: null });
    expect(unresolvedChatParty(slackDetail([self]), self as never)).toBeUndefined();
    const member = { role: 'sender', self: false, name: 'Ana', address: 'teams-member-id', contact: null };
    expect(unresolvedChatParty(teamsDetail([member]), member as never)).toBeUndefined();
  });
});

describe('directPartner', () => {
  it('a Slack DM partner is the party that is not the user, shown by name', () => {
    const self = slackParty({ self: true, name: null, address: 'slack:T01:U01', role: 'to' });
    const partner = slackParty();
    const result = directPartner(message('slack', slackDetail([self, partner])));
    expect(result?.contact).toBeNull();
    expect(result?.unresolved).toMatchObject({ identifier: 'Lena Park', searchValue: 'slack:T01:U02' });
  });

  it('a Teams direct partner gets no no-Contact card, from detail or from the row', () => {
    const member = { role: 'sender', self: false, name: 'Ana', address: 'teams-member-id', contact: null };
    expect(directPartner(message('teams', teamsDetail([member])))?.unresolved).toBeUndefined();
    const who = { kind: 'person', name: 'Ana', contact: null, identity: 'teams-member-id' };
    expect(directPartner(message('teams', null, who))?.unresolved).toBeUndefined();
  });

  it('a message from the user names no partner when no other party is recorded', () => {
    const self = slackParty({ self: true, name: null });
    expect(directPartner(message('slack', slackDetail([self]), { kind: 'me', name: 'Me' }))).toBeNull();
  });

  it('a row without detail: WhatsApp shows its identity, Slack its name, never the internal identity', () => {
    const wa = { kind: 'person', name: '+1 415 555 0100', contact: null, identity: '+14155550100' };
    expect(directPartner(message('whatsapp', null, wa))?.unresolved).toMatchObject({ identifier: '+14155550100' });
    const named = { kind: 'person', name: 'Lena Park', contact: null, identity: 'slack:T01:U02' };
    expect(directPartner(message('slack', null, named))?.unresolved).toMatchObject({
      identifier: 'Lena Park',
      searchValue: 'slack:T01:U02',
    });
    const bare = { kind: 'person', name: 'slack:T01:U02', contact: null, identity: 'slack:T01:U02' };
    expect(directPartner(message('slack', null, bare))?.unresolved).toBeUndefined();
  });
});
