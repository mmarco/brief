import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateAppleContactsPayload } from './apple-contacts';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture as a filled-in card with identifiers of every kind. */
const full = variant(fixturePayload('c1', 'apple-contacts'), (d) => {
  d.modifiedAt = 100;
  d.identifiers = [
    { label: 'work', value: 'Anna@Example.test', kind: 'email', normalizedValue: 'anna@example.test' },
    { label: null, value: '(415) 555-1234', kind: 'phone', normalizedValue: '+14155551234' },
    { label: 'Slack', value: 'anna', kind: 'handle', normalizedValue: '' },
  ];
  Object.assign(d.fields, {
    familyName: 'Lopez',
    organization: 'Example',
    birthday: '1990-01-02',
    urls: ['https://example.test/anna'],
    postalAddresses: ['1 Main St'],
    socialProfiles: [{ label: null, service: 'GitHub', username: 'anna', url: 'https://github.com/anna' }],
    instantMessages: [{ label: 'home', service: 'Skype', username: 'anna.l' }],
    relations: [{ label: 'sister', name: 'Maria' }],
    dates: [{ label: 'anniversary', date: '--06-01' }],
  });
});
const check = (edit: Edit): string | null => refusal(() => validateAppleContactsPayload(variant(full, edit)));

describe('validateAppleContactsPayload', () => {
  it('accepts the acceptance fixture and a filled-in card', () => {
    expect(refusal(() => validateAppleContactsPayload(variant(fixturePayload('c1', 'apple-contacts'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a card of another version', (d) => (d.cardVersion = 2), 'unsupported-card-version'],
    ['a card that names its Contact', (d) => (d.canonicalContactId = 'contact-1'), 'canonical-identity-bypass'],
    ['a display name that is not text', (d) => (d.displayName = null), 'invalid-text'],
    ['a modification date that is not an integer', (d) => (d.modifiedAt = '2026'), 'invalid-date'],
    ['fields that are not an object', (d) => (d.fields = []), 'invalid-object'],
    ['a given name that is not text', (d) => (d.fields.givenName = null), 'invalid-text'],
    ['a missing department', (d) => delete d.fields.department, 'invalid-text'],
    ['a birthday that is not text', (d) => (d.fields.birthday = 19900102), 'invalid-text'],
    ['addresses that are not a list', (d) => (d.fields.postalAddresses = '1 Main St'), 'invalid-list'],
    ['a URL that is not text', (d) => (d.fields.urls = [{}]), 'invalid-text'],
    ['social profiles that are not a list', (d) => (d.fields.socialProfiles = null), 'invalid-list'],
    ['instant messages that are not a list', (d) => (d.fields.instantMessages = {}), 'invalid-list'],
    ['relations that are not a list', (d) => delete d.fields.relations, 'invalid-list'],
    ['dates that are not a list', (d) => (d.fields.dates = '--06-01'), 'invalid-list'],
    ['a social profile that is not an object', (d) => (d.fields.socialProfiles = ['anna']), 'invalid-object'],
    ['a social profile label that is not text', (d) => (d.fields.socialProfiles[0].label = 1), 'invalid-text'],
    ['a social profile without a URL', (d) => delete d.fields.socialProfiles[0].url, 'invalid-text'],
    ['an instant message that is not an object', (d) => (d.fields.instantMessages = [null]), 'invalid-object'],
    ['an instant message without a user name', (d) => (d.fields.instantMessages[0].username = 1), 'invalid-text'],
    ['a relation that is not an object', (d) => (d.fields.relations = ['Maria']), 'invalid-object'],
    ['a relation without a name', (d) => (d.fields.relations[0].name = null), 'invalid-text'],
    ['a date that is not an object', (d) => (d.fields.dates = ['--06-01']), 'invalid-object'],
    ['a date without a value', (d) => (d.fields.dates[0].date = 601), 'invalid-text'],
    ['identifiers that are not a list', (d) => (d.identifiers = null), 'invalid-list'],
    ['an identifier that is not an object', (d) => (d.identifiers = ['anna@example.test']), 'invalid-object'],
    ['an identifier label that is not text', (d) => (d.identifiers[0].label = 0), 'invalid-text'],
    ['an empty identifier', (d) => (d.identifiers[0].value = ''), 'empty-key'],
    ['an identifier of an unknown kind', (d) => (d.identifiers[1].kind = 'fax'), 'invalid-identifier'],
    ['an identifier without a normalized value', (d) => delete d.identifiers[2].normalizedValue, 'invalid-text'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
