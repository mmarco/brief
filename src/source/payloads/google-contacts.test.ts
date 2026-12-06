import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { GOOGLE_CONTACT_FIELDS, validateGoogleContactsPayload } from './google-contacts';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture (`people/c1`) with People fields as Google returns them, metadata included. */
const full = variant(fixturePayload('c1', 'google-contacts'), (d) => {
  d.etag = '%EgUBAgMEBQ==';
  d.modifiedAt = 100;
  d.metadata = { sources: [{ type: 'CONTACT', id: 'c1' }], deleted: false };
  d.fields = {
    names: [{ displayName: 'Anna Lopez', metadata: { primary: true } }],
    emailAddresses: [{ value: 'anna@example.test', type: 'work' }],
    phoneNumbers: [{ value: '(415) 555-1234', canonicalForm: '+14155551234' }],
    memberships: [],
  };
  d.identifiers = [
    { label: 'work', value: 'anna@example.test', kind: 'email', normalizedValue: 'anna@example.test' },
    { label: null, value: '(415) 555-1234', kind: 'phone', normalizedValue: '+14155551234' },
  ];
});
const check = (edit: Edit): string | null => refusal(() => validateGoogleContactsPayload(variant(full, edit)));

describe('validateGoogleContactsPayload', () => {
  it('accepts the acceptance fixture and a card with People fields', () => {
    expect(refusal(() => validateGoogleContactsPayload(variant(fixturePayload('c1', 'google-contacts'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts every People field it preserves', () => {
    const every = Object.fromEntries(GOOGLE_CONTACT_FIELDS.map((field) => [field, [{ value: field }]]));
    expect(check((d) => (d.fields = every))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a card of another version', (d) => (d.cardVersion = '1'), 'unsupported-card-version'],
    ['a card that names its Contact', (d) => (d.canonicalContactId = null), 'canonical-identity-bypass'],
    ['a native key that is not a People resource', (d) => (d.nativeKey = 'c1'), 'invalid-google-contact-key'],
    ['a native key of a nested resource', (d) => (d.nativeKey = 'people/c1/photos'), 'invalid-google-contact-key'],
    ['a display name that is not text', (d) => delete d.displayName, 'invalid-text'],
    ['a modification date that is not an integer', (d) => (d.modifiedAt = 1.5), 'invalid-date'],
    ['an etag that is not text', (d) => (d.etag = 1), 'invalid-text'],
    ['metadata that is not an object', (d) => (d.metadata = []), 'invalid-object'],
    ['fields that are not an object', (d) => (d.fields = null), 'invalid-object'],
    ['a field Brief does not preserve', (d) => (d.fields.photos = []), 'unsupported-google-field'],
    ['a field that is not a list', (d) => (d.fields.names = { displayName: 'Anna' }), 'invalid-list'],
    ['a field entry that is not an object', (d) => (d.fields.emailAddresses = ['anna@example.test']), 'invalid-object'],
    ['identifiers that are not a list', (d) => (d.identifiers = {}), 'invalid-list'],
    ['an identifier that is not an object', (d) => (d.identifiers = [1]), 'invalid-object'],
    ['an identifier label that is not text', (d) => (d.identifiers[0].label = true), 'invalid-text'],
    ['an empty identifier', (d) => (d.identifiers[1].value = ''), 'empty-key'],
    ['a handle, which a Google card never has', (d) => (d.identifiers[0].kind = 'handle'), 'invalid-identifier'],
    ['an identifier without a normalized value', (d) => (d.identifiers[0].normalizedValue = null), 'invalid-text'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
