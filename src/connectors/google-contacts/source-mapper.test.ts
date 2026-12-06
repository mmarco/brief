import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../source/contract';
import { mapGoogleContact } from './source-mapper';

describe('Google saved contact mapping', () => {
  it('retains ordered duplicates and field metadata, partial dates, sanitized biography and provider provenance', () => {
    const card = mapGoogleContact(
      {
        resourceName: 'people/c123',
        etag: 'rev-2',
        metadata: { sources: [{ type: 'CONTACT', id: 'source-key', updateTime: '2026-09-18T10:00:00Z' }] },
        names: [{ displayName: 'Alex', metadata: { primary: true, source: { id: 'source-key' } } }],
        emailAddresses: [
          { value: 'Alex@Example.com', type: 'work' },
          { value: 'Alex@Example.com', type: 'home' },
        ],
        phoneNumbers: [{ value: '(415) 555-0100', type: 'mobile' }],
        birthdays: [{ date: { month: 4, day: 5 }, metadata: { source: { id: 'source-key' } } }],
        organizations: [{ name: 'Example', title: 'Designer' }],
        biographies: [{ value: '<p>Hello</p><script>steal()</script>', contentType: 'TEXT_HTML' }],
        userDefined: [{ key: 'alias', value: 'A' }],
        memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/friends' } }],
      },
      'US',
    );
    validatePayload(card, 'google-contacts');
    expect(card.nativeKey).toBe('people/c123');
    expect(card.identifiers.map((i) => [i.kind, i.label, i.normalizedValue])).toEqual([
      ['email', 'work', 'alex@example.com'],
      ['email', 'home', 'alex@example.com'],
      ['phone', 'mobile', '+14155550100'],
    ]);
    expect(card.fields.birthdays?.[0]).toMatchObject({ date: { month: 4, day: 5 } });
    expect(card.fields.memberships).toHaveLength(1);
    expect(card.metadata.sources).toHaveLength(1);
    expect(card.modifiedAt).toBe(Date.parse('2026-09-18T10:00:00Z'));
    expect(card.body).toContain('Hello');
    expect(card.body).not.toContain('steal()');
    expect(card.context).toBe('ambiguous');
    expect('canonicalContactId' in card).toBe(false);
  });

  it('does not invent a name, date or email when absent', () => {
    const card = mapGoogleContact({ resourceName: 'people/unnamed', metadata: {} }, 'US');
    expect(card.displayName).toBe('');
    expect(card.title).toBeNull();
    expect(card.modifiedAt).toBeNull();
    expect(card.identifiers).toEqual([]);
    expect(card.fields).toEqual({});
    expect(card.bodyStatus).toBe('source-empty');
  });

  it('rejects malformed identities, invalid fields and deleted contacts as upserts', () => {
    expect(() => mapGoogleContact({ resourceName: 'people/other/path' }, 'US')).toThrow();
    expect(() => mapGoogleContact({ resourceName: 'people/a', metadata: { deleted: true } }, 'US')).toThrow();
    expect(() => mapGoogleContact({ resourceName: 'people/a', emailAddresses: [{ type: 'work' }] }, 'US')).toThrow();
    const card = mapGoogleContact({ resourceName: 'people/a' }, 'US');
    expect(() => validatePayload({ ...card, canonicalContactId: 'person' }, 'google-contacts')).toThrow();
  });
});
