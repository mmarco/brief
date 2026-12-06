import { describe, expect, it } from 'vitest';
import { validateRagRequest } from './ragSearch';

describe('scoped retrieval request validation', () => {
  it('accepts a complete scope and the unscoped request used by global Search', () => {
    expect(() => validateRagRequest({ query: 'photo' })).not.toThrow();
    expect(() =>
      validateRagRequest({
        query: 'photo',
        scope: {
          sources: ['whatsapp'],
          from: 1,
          allDayFrom: 0,
          to: 2,
          allDayTo: 3,
          contactId: 'contact',
          role: 'sender',
          mediaKind: 'image',
        },
      }),
    ).not.toThrow();
  });

  it('rejects malformed structured fields and unpaired all-day bounds before worker SQL', () => {
    for (const scope of [
      null,
      [],
      { sources: [] },
      { sources: [1] },
      { from: Infinity, allDayFrom: 0 },
      { from: 1 },
      { allDayTo: 2 },
      { contactId: '' },
      { contactId: 4 },
      { role: 'sender' },
      { contactId: 'c', role: 'owner' },
      { mediaKind: 'photo' },
    ]) {
      expect(() => validateRagRequest({ query: 'photo', scope })).toThrow(/invalid-search-/);
    }
  });
});
