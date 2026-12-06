/** Map one Contacts.framework card into the versioned SQLite source contract. */
import type { SourcePayloads, AppleContactsCardFields } from '../../source/contract.js';
import type { RawContact } from './native/index.js';
import { storedPhone } from '../../shared/node/phone.js';

export function mapAppleContactsCard(card: RawContact, phoneRegion: string): SourcePayloads['apple-contacts'] {
  const fullName = [card.givenName, card.middleName, card.familyName].filter(Boolean).join(' ').trim();
  const displayName = fullName || card.organizationName.trim() || '(No name)';
  const fields: AppleContactsCardFields = {
    givenName: card.givenName,
    middleName: card.middleName,
    familyName: card.familyName,
    namePrefix: card.namePrefix,
    nameSuffix: card.nameSuffix,
    nickname: card.nickname,
    organization: card.organizationName,
    jobTitle: card.jobTitle,
    department: card.departmentName,
    birthday: card.birthday,
    urls: [...card.urlAddresses],
    postalAddresses: [...card.postalAddresses],
    socialProfiles: card.socialProfiles.map(({ label, service, username, url }) => ({ label, service, username, url })),
    instantMessages: card.instantMessageAddresses.map(({ label, service, username }) => ({ label, service, username })),
    relations: card.contactRelations.map(({ label, name }) => ({ label, name })),
    dates: card.dates.map(({ label, date }) => ({ label, date })),
  };
  const identifiers: SourcePayloads['apple-contacts']['identifiers'] = [
    ...card.emailAddresses.map(({ label, value }) => ({
      kind: 'email' as const,
      label,
      value,
      normalizedValue: value.trim().toLowerCase(),
    })),
    ...card.phoneNumbers.map(({ label, value }) => ({
      kind: 'phone' as const,
      label,
      value,
      normalizedValue: storedPhone(value, phoneRegion),
    })),
  ];
  const body = [
    displayName,
    fields.organization,
    fields.jobTitle,
    fields.department,
    ...identifiers.map(({ value }) => value),
    ...fields.urls,
    ...fields.postalAddresses,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    source: 'apple-contacts',
    cardVersion: 1,
    nativeKey: card.identifier,
    context: 'personal',
    title: displayName,
    timestamp: null,
    body,
    bodyFormat: 'text',
    bodyStatus: body ? 'ok' : 'source-empty',
    displayName,
    modifiedAt: card.modifiedAtMs > 0 && Number.isSafeInteger(card.modifiedAtMs) ? card.modifiedAtMs : null,
    identifiers,
    fields,
  };
}
