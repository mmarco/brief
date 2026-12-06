import { expect, it } from 'vitest';
import { mapAppleContactsCard } from './source-mapper';
import { validatePayload } from '../../source/contract';
import type { RawContact } from './native/index';

const card: RawContact = {
  identifier: 'CN-1',
  givenName: 'Ada',
  middleName: 'M.',
  familyName: 'Lovelace',
  namePrefix: 'Countess',
  nameSuffix: 'Jr.',
  nickname: 'Ada',
  organizationName: 'Analytical Engines',
  jobTitle: 'Researcher',
  departmentName: 'Math',
  emailAddresses: [
    { label: 'work', value: 'Ada@Example.test' },
    { label: null, value: 'Ada@Example.test' },
  ],
  phoneNumbers: [{ label: 'mobile', value: '(415) 555-0100' }],
  urlAddresses: ['https://example.test/ada'],
  postalAddresses: ['1 Main St\nLondon'],
  birthday: '0000-12-10',
  socialProfiles: [{ label: null, service: 'Example', username: 'ada', url: 'https://example.test/ada' }],
  instantMessageAddresses: [{ label: 'work', service: 'Chat', username: 'ada' }],
  contactRelations: [{ label: 'sister', name: 'Anne' }],
  dates: [{ label: 'anniversary', date: '2010-01-01' }],
  imageData: null,
  modifiedAtMs: 0,
};

it('preserves available card fields, duplicate labeled values and unknown date truthfully', () => {
  const payload = mapAppleContactsCard(card, 'US');
  expect(() => validatePayload(payload, 'apple-contacts')).not.toThrow();
  expect(payload.nativeKey).toBe('CN-1');
  expect(payload.modifiedAt).toBeNull();
  expect(payload.identifiers).toEqual([
    { kind: 'email', label: 'work', value: 'Ada@Example.test', normalizedValue: 'ada@example.test' },
    { kind: 'email', label: null, value: 'Ada@Example.test', normalizedValue: 'ada@example.test' },
    { kind: 'phone', label: 'mobile', value: '(415) 555-0100', normalizedValue: '+14155550100' },
  ]);
  expect(payload.fields).toMatchObject({
    namePrefix: 'Countess',
    nameSuffix: 'Jr.',
    birthday: '0000-12-10',
    urls: ['https://example.test/ada'],
    socialProfiles: [{ label: null, service: 'Example', username: 'ada' }],
    instantMessages: [{ label: 'work', service: 'Chat', username: 'ada' }],
    relations: [{ label: 'sister', name: 'Anne' }],
    dates: [{ label: 'anniversary', date: '2010-01-01' }],
  });
  expect(payload).not.toHaveProperty('canonicalContactId');
});

it('rejects unsupported card versions, missing fields and connector-selected canonical identity', () => {
  const payload = mapAppleContactsCard(card, 'US');
  expect(() => validatePayload({ ...payload, cardVersion: 2 }, 'apple-contacts')).toThrow('unsupported-card-version');
  expect(() => validatePayload({ ...payload, canonicalContactId: 'person' }, 'apple-contacts')).toThrow(
    'canonical-identity-bypass',
  );
  expect(() => validatePayload({ ...payload, fields: { ...payload.fields, dates: null } }, 'apple-contacts')).toThrow(
    'invalid-list',
  );
  expect(() => validatePayload({ ...payload, modifiedAt: 8640000000000001 }, 'apple-contacts')).toThrow('invalid-date');
});
