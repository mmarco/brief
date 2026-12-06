import { describe, expect, it } from 'vitest';
import { CHAT_SCHEMA } from './chatSchema';

const target = {
  source: 'whatsapp' as const,
  accountId: 'account-1',
  nativeConversationId: '14155551234@s.whatsapp.net',
  parentId: null,
  recipients: [],
};

describe('WhatsApp chat draft IPC', () => {
  it('accepts the exact preparation sent by the live existing-conversation composer', () => {
    const request = {
      revision: 0,
      target,
      body: 'Fixture outbound',
      whatsappPreparation: {
        version: 1,
        recipientProofs: [],
        conversationJid: target.nativeConversationId,
        group: null,
        quote: null,
        mentions: [],
      },
    };
    expect(CHAT_SCHEMA.save.safeParse(request).success).toBe(true);
    expect(
      CHAT_SCHEMA.save.safeParse({
        ...request,
        whatsappPreparation: { ...request.whatsappPreparation, unrelated: 'not a preparation field' },
      }).success,
    ).toBe(false);
  });
});
