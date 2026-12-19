/**
 * add-personal-test-profiles design D12: the conversation that each chat owner gives the live test send guard. Only a
 * direct conversation names its other party; every group, and every conversation with unknown members, is `group`.
 */
import { describe, expect, it } from 'vitest';
import {
  GROUP_AUDIENCE,
  imessageTargetAudience,
  teamsDirectAudience,
  whatsappChatAudience,
} from './liveTestRecipients';

describe('the conversation of a chat send', () => {
  it('gives a WhatsApp user chat as direct, and a group, a broadcast, a channel or no chat as group', () => {
    expect(whatsappChatAudience('12025550143@s.whatsapp.net')).toEqual({
      conversation: 'direct',
      recipients: ['12025550143@s.whatsapp.net'],
    });
    expect(whatsappChatAudience('100000000000001@lid').conversation).toBe('direct');
    for (const jid of ['120363000000000143@g.us', 'status@broadcast', '120363000000000143@newsletter', null])
      expect(whatsappChatAudience(jid), String(jid)).toEqual(GROUP_AUDIENCE);
  });

  it('gives an iMessage typed address or a one-member conversation marked as not a group as direct', () => {
    expect(imessageTargetAudience({ kind: 'direct', address: '+12025550142' })).toEqual({
      conversation: 'direct',
      recipients: ['+12025550142'],
    });
    const member = { handle: '+12025550142', kind: 'phone' as const, value: '+12025550142' };
    expect(
      imessageTargetAudience({ kind: 'conversation', guid: 'g', rowId: 1, isGroup: false, members: [member] }),
    ).toEqual({ conversation: 'direct', recipients: ['+12025550142'] });
  });

  it('gives an iMessage group, or a conversation whose kind or members are unknown, as group', () => {
    const member = { handle: '+12025550142', kind: 'phone' as const, value: '+12025550142' };
    const base = { kind: 'conversation' as const, guid: 'g', rowId: 1 };
    for (const target of [
      { ...base, isGroup: true, members: [member] },
      { ...base, members: [member] },
      { ...base, isGroup: false },
      { ...base, isGroup: false, members: [] },
      { ...base, isGroup: false, members: [member, { ...member, handle: '+12025550143' }] },
      { ...base, isGroup: false, members: [{ ...member, handle: 7 as unknown as string }] },
    ])
      expect(imessageTargetAudience(target), JSON.stringify(target)).toEqual(GROUP_AUDIENCE);
  });

  it('gives a Teams direct chat as direct only with exactly two stored members', () => {
    expect(teamsDirectAudience(['8:orgid:me', '8:orgid:friend'])).toEqual({
      conversation: 'direct',
      recipients: ['8:orgid:me', '8:orgid:friend'],
    });
    for (const members of [[], ['8:orgid:me'], ['8:orgid:me', '8:orgid:friend', '8:orgid:extra'], ['8:orgid:me', '']])
      expect(teamsDirectAudience(members), members.join()).toEqual(GROUP_AUDIENCE);
  });
});
