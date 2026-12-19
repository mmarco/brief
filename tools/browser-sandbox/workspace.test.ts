import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { createWorkspace, identityForContact } from './workspace';

describe('fictional PM workspace', () => {
  it('connects every shipped source kind to a stable account and meaningful records', () => {
    const workspace = createWorkspace();
    expect(new Set(workspace.accounts.map((account) => account.source))).toEqual(new Set(SOURCE_KINDS));
    expect(workspace.accounts.filter((account) => account.source === 'gmail')).toHaveLength(2);
    expect(workspace.accounts.filter((account) => account.source === 'slack')).toHaveLength(2);
    expect(
      workspace.records.every(
        (record) => record.accountId && workspace.accounts.some((account) => account.id === record.accountId),
      ),
    ).toBe(true);
    expect(workspace.records.every((record) => record.id.startsWith('sandbox-'))).toBe(true);
    expect(
      workspace.records.some((record) => record.source === 'outlook-mail' && record.preview.includes('refund window')),
    ).toBe(true);
  });

  it('gives Teams a direct chat, a group chat and a channel thread with own, incoming and mentioning messages', () => {
    const workspace = createWorkspace();
    const [account] = workspace.accounts.filter((item) => item.source === 'teams');
    expect(account).toMatchObject({ kind: 'work', address: 'alex@lumen.example' });
    const records = workspace.records.filter((record) => record.source === 'teams');
    expect(records.every((record) => record.accountId === account!.id)).toBe(true);
    const kinds = records.map((record) => workspace.conversationKinds[workspace.recordConversationKeys[record.id]!]);
    expect(new Set(kinds)).toEqual(new Set(['direct', 'group', 'channel']));
    expect(new Set(records.map((record) => record.direction ?? 'incoming'))).toEqual(new Set(['incoming', 'outgoing']));
    const reply = records.find((record) => record.thread === 'reply')!;
    const post = records.find((record) => record.id === workspace.threadParentIds[reply.id])!;
    expect(post).toMatchObject({ source: 'teams', thread: 'parent' });
    expect(workspace.recordConversationKeys[post.id]).toBe(workspace.recordConversationKeys[reply.id]);
    expect(workspace.mentionsSelf.filter((id) => id.includes('teams'))).toHaveLength(1);
    // Anna's Teams member is her Contact through her verified work email.
    const anna = records.find((record) => record.who?.contact?.id === 'sandbox-contact-anna')!;
    expect(anna.who).toMatchObject({ identity: 'anna@lumen.example', contact: { verified: true } });
    expect(identityForContact('sandbox-contact-anna', 'teams')).toBe('anna@lumen.example');
  });

  it('links Anna to Q3 pricing and the offsite across mail, chat, and calendar', () => {
    const workspace = createWorkspace();
    const anna = workspace.contacts.find((contact) => contact.displayName === 'Anna Lopez');
    expect(anna).toBeDefined();
    const records = workspace.records.filter((record) => record.who?.contact?.id === anna?.id);
    expect(records.map((record) => record.source)).toEqual(
      expect.arrayContaining(['gmail', 'slack', 'google-calendar']),
    );
    expect(records.some((record) => `${record.title} ${record.preview}`.includes('pricing tiers'))).toBe(true);
    expect(records.some((record) => `${record.title} ${record.preview}`.includes('offsite'))).toBe(true);
  });

  it('keeps exact message anchors in multi-message conversations', () => {
    const workspace = createWorkspace();
    const key = workspace.recordConversationKeys['sandbox-pricing-anna-email'];
    expect(key).toBeTruthy();
    expect(workspace.conversationMessages[key!]).toEqual(
      expect.arrayContaining(['sandbox-pricing-anna-email', 'sandbox-pricing-anna-reply']),
    );
    expect(workspace.conversations.find((row) => row.key === key)?.messageCount).toBeGreaterThan(1);
  });

  it('uses each actor’s source-native identity and gives Jordan the reviewed phone number', () => {
    const workspace = createWorkspace();
    const sam = workspace.records.find((record) => record.id === 'sandbox-weekend-imessage')!;
    const jordan = workspace.records.find((record) => record.id === 'sandbox-unknown-imessage')!;
    expect(sam.who?.identity).toBe(identityForContact('sandbox-contact-sam', 'imessage'));
    expect(jordan.who?.identity).toBe('+14155550142');
    expect(jordan.who?.identity).not.toBe(sam.who?.identity);
    const miaNew = workspace.records.find((record) => record.id === 'sandbox-mia-new-number-imessage')!;
    expect(miaNew.who?.contact?.id).toBe('sandbox-contact-mia-new');
    expect(miaNew.who?.identity).toBe('+14155550144');
    expect(workspace.bodies[miaNew.id]).toContain('Mia Park here on my new number');
    expect(miaNew.who?.identity).not.toBe(identityForContact('sandbox-contact-mia', 'imessage'));
    expect(identityForContact('sandbox-contact-anna', 'slack')).toBe('@anna');
    expect(identityForContact('sandbox-contact-anna', 'gmail')).toBe('anna@lumen.example');
  });
});
