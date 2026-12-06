import type { AppleSourceCardDetail } from '../../../shared/web/appleSourceCards';
import type { GoogleSourceCardDetail } from '../../../shared/web/googleSourceCards';
import { NOW } from './cast';

const person = { displayName: 'Maya Chen', nativeKey: 'preview-maya' };
const identifiers = [
  { kind: 'email' as const, label: 'Work', value: 'maya@northwind.example', normalizedValue: 'maya@northwind.example' },
];
export const appleCard: AppleSourceCardDetail = {
  ...person,
  id: 'preview-apple-card',
  accountId: 'preview-apple-contacts',
  card: {
    source: 'apple-contacts',
    identifiers,
    fields: { organization: 'Design team', jobTitle: 'Design lead', birthday: null, postalAddresses: [], urls: [] },
  },
};
export const googleCard: GoogleSourceCardDetail = {
  ...person,
  id: 'preview-google-card',
  accountId: 'preview-google-contacts',
  modifiedAt: NOW,
  card: { source: 'google-contacts', identifiers, fields: {}, metadata: {} },
};
