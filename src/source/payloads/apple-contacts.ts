/** apple-contacts source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, object, text, key, optionalDate, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload, LabeledValue } from './base';
export interface AppleContactsCardFields {
  givenName: string;
  middleName: string;
  familyName: string;
  namePrefix: string;
  nameSuffix: string;
  nickname: string;
  organization: string;
  jobTitle: string;
  department: string;
  birthday: string | null;
  urls: string[];
  postalAddresses: string[];
  socialProfiles: Array<{ label: string | null; service: string; username: string; url: string }>;
  instantMessages: Array<{ label: string | null; service: string; username: string }>;
  relations: Array<{ label: string | null; name: string }>;
  dates: Array<{ label: string | null; date: string }>;
}
export type AppleContactsPayload = BasePayload & {
  source: 'apple-contacts';
  cardVersion: 1;
  displayName: string;
  modifiedAt: number | null;
  identifiers: Array<
    LabeledValue & {
      kind: 'email' | 'phone' | 'handle';
      normalizedValue: string;
    }
  >;
  fields: AppleContactsCardFields;
};
/** The `apple-contacts` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateAppleContactsPayload(
  value: PayloadFields,
): asserts value is PayloadFields & AppleContactsPayload {
  requireSource(value.cardVersion === 1, 'unsupported-card-version');
  requireSource(!('canonicalContactId' in value), 'canonical-identity-bypass');
  text(value.displayName);
  optionalDate(value.modifiedAt);
  object(value.fields);
  for (const field of [
    'givenName',
    'middleName',
    'familyName',
    'namePrefix',
    'nameSuffix',
    'nickname',
    'organization',
    'jobTitle',
    'department',
  ])
    text(value.fields[field]);
  nullableText(value.fields.birthday);
  for (const field of ['urls', 'postalAddresses']) {
    list(value.fields[field]);
    value.fields[field].forEach(text);
  }
  const profiles = value.fields.socialProfiles;
  const instantMessages = value.fields.instantMessages;
  const relations = value.fields.relations;
  const dates = value.fields.dates;
  list(profiles);
  list(instantMessages);
  list(relations);
  list(dates);
  for (const profile of profiles) {
    object(profile);
    nullableText(profile.label);
    text(profile.service);
    text(profile.username);
    text(profile.url);
  }
  for (const item of instantMessages) {
    object(item);
    nullableText(item.label);
    text(item.service);
    text(item.username);
  }
  for (const item of relations) {
    object(item);
    nullableText(item.label);
    text(item.name);
  }
  for (const item of dates) {
    object(item);
    nullableText(item.label);
    text(item.date);
  }
  list(value.identifiers);
  for (const identifier of value.identifiers) {
    object(identifier);
    nullableText(identifier.label);
    key(identifier.value);
    requireSource(
      typeof identifier.kind === 'string' && ['email', 'phone', 'handle'].includes(identifier.kind),
      'invalid-identifier',
    );
    text(identifier.normalizedValue);
  }
}
