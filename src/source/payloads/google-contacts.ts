/** google-contacts source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import {
  requireSource,
  object,
  text,
  key,
  optionalDate,
  nullableText,
  list,
  type PayloadFields,
  type JsonValue,
} from '../checks';
import type { BasePayload, LabeledValue } from './base';
export const GOOGLE_CONTACT_FIELDS = [
  'names',
  'nicknames',
  'emailAddresses',
  'phoneNumbers',
  'addresses',
  'organizations',
  'birthdays',
  'events',
  'biographies',
  'urls',
  'relations',
  'memberships',
  'userDefined',
  'externalIds',
] as const;
export type GoogleContactField = (typeof GOOGLE_CONTACT_FIELDS)[number];
/** Preserve returned People fields, including each field's metadata and order. */
export type GoogleContactsCardFields = Partial<Record<GoogleContactField, Array<Record<string, JsonValue>>>>;
export type GoogleContactsPayload = BasePayload & {
  source: 'google-contacts';
  cardVersion: 1;
  displayName: string;
  modifiedAt: number | null;
  etag: string | null;
  metadata: Record<string, JsonValue>;
  identifiers: Array<
    LabeledValue & {
      kind: 'email' | 'phone';
      normalizedValue: string;
    }
  >;
  fields: GoogleContactsCardFields;
};
/** The `google-contacts` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateGoogleContactsPayload(
  value: PayloadFields,
): asserts value is PayloadFields & GoogleContactsPayload {
  requireSource(value.cardVersion === 1, 'unsupported-card-version');
  requireSource(!('canonicalContactId' in value), 'canonical-identity-bypass');
  requireSource(/^people\/[^/]+$/.test(String(value.nativeKey)), 'invalid-google-contact-key');
  text(value.displayName);
  optionalDate(value.modifiedAt);
  nullableText(value.etag);
  object(value.metadata);
  object(value.fields);
  for (const [field, entries] of Object.entries(value.fields)) {
    requireSource((GOOGLE_CONTACT_FIELDS as readonly string[]).includes(field), 'unsupported-google-field');
    list(entries);
    for (const entry of entries) object(entry);
  }
  list(value.identifiers);
  for (const identifier of value.identifiers) {
    object(identifier);
    nullableText(identifier.label);
    key(identifier.value);
    requireSource(identifier.kind === 'email' || identifier.kind === 'phone', 'invalid-identifier');
    text(identifier.normalizedValue);
  }
}
