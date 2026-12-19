import { describe, expect, it } from 'vitest';
import { whatsappReadObservations } from './readObservations';
import type { WhatsappPageChat } from './source-client';

const chat: WhatsappPageChat = {
  jid: '15550002222@s.whatsapp.net',
  pageJid: '15550002222@c.us',
  name: '',
  kind: 'dm',
  mark: 'a',
  unreadCount: 0,
  readBoundary: { msgId: 'A1234', at: 100 },
  coveredIncomingIds: ['A1234', 'B1234'],
};
const { readBoundary: _boundary, ...withoutBoundary } = chat;
const { coveredIncomingIds: _covered, ...withoutCoverage } = chat;

describe('WhatsApp read observations', () => {
  it('reports only exact covered incoming keys', () => {
    expect(whatsappReadObservations(chat, 200)).toEqual([
      { nativeKey: '["15550002222@s.whatsapp.net","A1234"]', read: true, observedAt: 200 },
      { nativeKey: '["15550002222@s.whatsapp.net","B1234"]', read: true, observedAt: 200 },
    ]);
  });

  it('keeps positive, missing and partial counts uncertain', () => {
    expect(whatsappReadObservations({ ...chat, unreadCount: 2 }, 200)).toEqual([]);
    expect(whatsappReadObservations(withoutBoundary, 200)).toEqual([]);
    expect(whatsappReadObservations(withoutCoverage, 200)).toEqual([]);
  });
});
