/** Google People contact field mapping; the API's field mask is the sole input surface. */
import {
  assertJson,
  GOOGLE_CONTACT_FIELDS,
  requireSource,
  type GoogleContactsCardFields,
  type JsonValue,
  type SourcePayloads,
} from '../../source/contract';
import { storedPhone } from '../../shared/node/phone';
import { toMarkdown } from '../../shared/node/markdown';

type Obj = Record<string, unknown>;
function object(value: unknown): asserts value is Obj {
  requireSource(value !== null && typeof value === 'object' && !Array.isArray(value), 'invalid-google-contact');
}
function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
function entries(value: unknown): Obj[] {
  if (value === undefined) return [];
  requireSource(Array.isArray(value), 'invalid-google-field');
  for (const item of value) object(item);
  return value as Obj[];
}
function fieldValue(item: Obj, name: string): string {
  const value = item[name];
  requireSource(typeof value === 'string', 'invalid-google-field-value');
  return value;
}

export function mapGoogleContact(person: unknown, phoneRegion: string): SourcePayloads['google-contacts'] {
  assertJson(person);
  object(person);
  requireSource(
    typeof person.resourceName === 'string' && /^people\/[^/]+$/.test(person.resourceName),
    'invalid-google-contact-key',
  );
  const metadata = person.metadata ?? {};
  object(metadata);
  requireSource(metadata.deleted !== true, 'deleted-contact-upsert');
  const fields: GoogleContactsCardFields = {};
  for (const field of GOOGLE_CONTACT_FIELDS) {
    if (person[field] !== undefined) {
      const values = entries(person[field]);
      fields[field] = values as Array<Record<string, JsonValue>>;
    }
  }
  const names = entries(person.names);
  const primary =
    names.find((n) => {
      const meta = n.metadata;
      return meta !== null && typeof meta === 'object' && !Array.isArray(meta) && (meta as Obj).primary === true;
    }) ?? names[0];
  const displayName = primary ? (stringOrNull(primary.displayName) ?? stringOrNull(primary.givenName) ?? '') : '';
  const identifiers: SourcePayloads['google-contacts']['identifiers'] = [];
  for (const entry of entries(person.emailAddresses)) {
    const value = fieldValue(entry, 'value');
    identifiers.push({
      kind: 'email',
      value,
      label: stringOrNull(entry.type),
      normalizedValue: value.trim().toLowerCase(),
    });
  }
  for (const entry of entries(person.phoneNumbers)) {
    const value = fieldValue(entry, 'value');
    identifiers.push({
      kind: 'phone',
      value,
      label: stringOrNull(entry.type),
      normalizedValue: storedPhone(value, phoneRegion),
    });
  }
  const sources = entries(metadata.sources);
  const contactSource = sources.find((s) => s.type === 'CONTACT');
  const updated = stringOrNull(contactSource?.updateTime);
  const parsed = updated === null ? NaN : Date.parse(updated);
  const modifiedAt = Number.isSafeInteger(parsed) ? parsed : null;
  const biography = entries(person.biographies).map((b) => {
    const value = stringOrNull(b.value) ?? '';
    return toMarkdown(value, { format: b.contentType === 'TEXT_HTML' ? 'html' : 'text' });
  });
  const organization = entries(person.organizations).flatMap((o) => [stringOrNull(o.name), stringOrNull(o.title)]);
  const body = [displayName, ...organization, ...identifiers.map((i) => i.value), ...biography]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join('\n');
  return {
    source: 'google-contacts',
    cardVersion: 1,
    nativeKey: person.resourceName,
    context: 'ambiguous',
    title: displayName || null,
    displayName,
    timestamp: modifiedAt,
    modifiedAt,
    body,
    bodyFormat: 'text',
    bodyStatus: body ? 'ok' : 'source-empty',
    etag: stringOrNull(person.etag),
    ...(typeof person.etag === 'string' ? { providerRevision: person.etag } : {}),
    metadata: metadata as Record<string, JsonValue>,
    fields,
    identifiers,
  };
}
