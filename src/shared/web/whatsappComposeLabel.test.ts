import { describe, expect, it } from 'vitest';
import { serializeWhatsappDraft } from './whatsappCompose';
import type { WhatsappSendSnapshot } from './whatsappSend';

describe('WhatsApp selected mention labels', () => {
  it('accepts a long Unicode display label while retaining a bounded native identity', () => {
    const label = 'é'.repeat(101);
    const text = `Hello @${label}`;
    const snapshot: WhatsappSendSnapshot = {
      draftId: 'draft',
      revision: 1,
      accountId: 'account',
      accountJid: '14155550100@s.whatsapp.net',
      accountGeneration: 1,
      storeBinding: 'epoch-1',
      targetJid: '14155550101@s.whatsapp.net',
      text,
      mentions: [{ start: 6, end: text.length, label, jid: '14155550102@s.whatsapp.net' }],
      quote: null,
      files: [],
    };
    expect(serializeWhatsappDraft(snapshot)[0]).toMatchObject({
      kind: 'text',
      text,
      mentions: ['14155550102@s.whatsapp.net'],
    });
  });
});
