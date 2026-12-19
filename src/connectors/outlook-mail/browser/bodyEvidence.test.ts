import { it, expect } from 'vitest';
import { owaMessageShape } from './shapes';
import { owaToGraphMessage } from './client';
import { mapOutlookMessage } from '../mapper';
// Value: protects=complete Outlook body; fails_when=truncated imported; why_new=OWA evidence; seam=conversion
it('refuses truncated and missing responses, preserves explicit empty and complete HTML', () => {
  const read = (Body?: object) =>
    mapOutlookMessage(
      owaToGraphMessage(
        owaMessageShape.parse({
          ItemId: { Id: 'one' },
          ParentFolderId: { Id: 'in' },
          DateTimeReceived: '2026-12-03T00:00:00Z',
          IsRead: false,
          Body,
        }),
        'https://outlook.office365.com',
      ).message,
      { id: 'in', role: 'inbox', held: true, name: 'Inbox' },
      [],
      { selfEmail: 'me@example.org', ownAddresses: [], workDomains: [], personalAddresses: [] },
    );
  expect(() => read({ BodyType: 'HTML', Value: 'partial', IsTruncated: true })).toThrow();
  expect(() => read()).toThrow();
  expect(read({ BodyType: 'HTML', Value: '' }).bodyStatus).toBe('source-empty');
  expect(read({ BodyType: 'HTML', Value: '<p>Hello</p>' }).body).toBe('<p>Hello</p>');
});
