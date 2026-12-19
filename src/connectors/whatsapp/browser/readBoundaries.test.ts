import { describe, expect, it } from 'vitest';
import { stableReadBoundaries } from './readBoundaries';
import type { WhatsappPageChat } from '../source-client';

const base: WhatsappPageChat = {
  jid: 'a@s.whatsapp.net',
  pageJid: 'a@c.us',
  name: 'A',
  mark: 'm1',
  kind: 'dm',
  unreadCount: 0,
  readBoundary: { msgId: 'A1234', at: 100 },
};
const { readBoundary: _boundary, ...withoutBoundary } = base;

describe('stable WhatsApp read boundaries', () => {
  it('accepts an exact unchanged zero boundary', () => {
    expect(stableReadBoundaries([base], [{ ...base }])).toEqual([base]);
  });

  it.each([
    { after: [{ ...base, unreadCount: 2 }] },
    { after: [{ ...base, unreadCount: -1 }] },
    { after: [{ ...base, unreadCount: null }] },
    { after: [withoutBoundary] },
    { after: [{ ...base, mark: 'm2' }] },
    { after: [{ ...base, readBoundary: { msgId: 'B1234', at: 101 } }] },
    { after: [{ ...base, coveredIncomingIds: ['A1234', 'B1234'] }] },
    { after: [] },
  ])('rejects uncertain or changed coverage', ({ after }) => {
    expect(stableReadBoundaries([base], after)).toEqual([]);
  });

  it('rejects an alias collision', () => {
    expect(stableReadBoundaries([base, { ...base, pageJid: 'a@lid' }], [base])).toEqual([]);
  });
});
