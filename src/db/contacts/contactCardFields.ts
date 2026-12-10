/**
 * Every populated field of every card a Contact holds, labeled for reading.
 *
 * The Contact page showed addresses, numbers and the reason each identity was
 * attached, but none of the card's own fields — so a consolidated Contact
 * could not be checked field by field against the cards it came from. This
 * reader renders each card's stored payload as labeled lines, skipping what is
 * empty, so what you see is exactly what Brief holds.
 *
 * Both providers keep the whole verified payload (`apple_contacts_cards` and
 * `google_contacts_cards`), so nothing is re-derived here and no field is
 * invented: an empty string, an empty array and a null are simply not shown.
 * Apple's fields are a fixed shape; Google's are the People API keys as
 * returned, so those are rendered generically and stay correct when Google
 * adds one.
 */
import type { Db } from '../index';
import type { AppleContactsCardFields, JsonValue } from '../../source/contract';
import type { ContactCardFieldLine, ContactCardView } from '../../shared/web/contactComposition';
import { sourceEligibleSql } from '../source/sourceRetrieval';

const APPLE_LABELS: Array<[keyof AppleContactsCardFields, string]> = [
  ['namePrefix', 'Prefix'],
  ['givenName', 'First name'],
  ['middleName', 'Middle name'],
  ['familyName', 'Last name'],
  ['nameSuffix', 'Suffix'],
  ['nickname', 'Nickname'],
  ['organization', 'Organization'],
  ['jobTitle', 'Job title'],
  ['department', 'Department'],
  ['birthday', 'Birthday'],
];

/** One line per value, never per field: a card with three addresses shows three. */
function appleLines(fields: AppleContactsCardFields): ContactCardFieldLine[] {
  const lines: ContactCardFieldLine[] = [];
  const push = (label: string, value: string | null | undefined): void => {
    const text = value?.trim();
    if (text) lines.push({ label, value: text });
  };
  for (const [key, label] of APPLE_LABELS) push(label, fields[key] as string | null);
  for (const address of fields.postalAddresses ?? []) push('Address', address);
  for (const url of fields.urls ?? []) push('URL', url);
  for (const profile of fields.socialProfiles ?? [])
    push(
      profile.label ? `Social (${profile.label})` : `Social (${profile.service})`,
      [profile.username, profile.url].filter(Boolean).join(' · '),
    );
  for (const im of fields.instantMessages ?? [])
    push(im.label ? `Messaging (${im.label})` : `Messaging (${im.service})`, im.username);
  for (const relation of fields.relations ?? [])
    push(relation.label ? `Related (${relation.label})` : 'Related', relation.name);
  for (const date of fields.dates ?? []) push(date.label ? `Date (${date.label})` : 'Date', date.date);
  return lines;
}

/** Google returns People API objects; show every scalar they carry, in order. */
function googleLines(fields: Record<string, Array<Record<string, JsonValue>> | undefined>): ContactCardFieldLine[] {
  const lines: ContactCardFieldLine[] = [];
  // Per-entry bookkeeping the People API attaches to every value.
  const skip = new Set(['metadata', 'formattedType', 'type', 'canonicalForm', 'displayNameLastFirst']);
  const singular = (key: string): string => key.replace(/s$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  for (const [key, entries] of Object.entries(fields)) {
    for (const entry of entries ?? []) {
      const type = typeof entry.type === 'string' ? entry.type : null;
      const label = `${singular(key).charAt(0).toUpperCase()}${singular(key).slice(1)}${type ? ` (${type})` : ''}`;
      // Prefer the display value the API already formatted, else every scalar.
      const preferred = ['formattedValue', 'displayName', 'value', 'name', 'text']
        .map((field) => entry[field])
        .find((value) => typeof value === 'string' && value.trim());
      if (typeof preferred === 'string') {
        lines.push({ label, value: preferred.trim() });
        continue;
      }
      for (const [field, value] of Object.entries(entry)) {
        if (skip.has(field) || typeof value !== 'string' || !value.trim()) continue;
        lines.push({ label: `${label} · ${singular(field)}`, value: value.trim() });
      }
    }
  }
  return lines;
}

interface CardRow {
  record_id: string;
  source: 'apple-contacts' | 'google-contacts';
  display_name: string;
  native_key: string;
  payload_json: string;
  account_key: string;
  label: string | null;
  account_id: string;
}

/** Every live card the Contact holds, Apple's before Google's. */
function heldCardRows(db: Db, contactId: string): CardRow[] {
  return db
    .prepare<[string], CardRow>(
      `
    SELECT card.record_id, card.source, card.projected_name AS display_name, r.native_key,
      COALESCE(apple.payload_json, google.payload_json) AS payload_json,
      a.account_key, a.label, a.id AS account_id
    FROM contact_source_cards card
    JOIN source_records r ON r.id=card.record_id AND r.revision=card.source_revision
    JOIN source_connections c ON c.account_id=r.account_id
    JOIN source_accounts a ON a.id=card.account_id
    LEFT JOIN apple_contacts_cards apple ON apple.record_id=card.record_id
    LEFT JOIN google_contacts_cards google ON google.record_id=card.record_id
    WHERE card.contact_id=? AND ${sourceEligibleSql('r', 'c', 'active', db)}
    ORDER BY card.source, card.record_id`,
    )
    .all(contactId);
}

/** Keep the title and organization from the same held card. Preserve the header's first organization. */
export function contactWorkDetails(
  db: Db,
  contactId: string,
): { organization: string | null; jobTitle: string | null } {
  let fallbackTitle: string | null = null;
  for (const row of heldCardRows(db, contactId)) {
    if (!row.payload_json) continue;
    const payload = JSON.parse(row.payload_json) as { source?: string; fields?: Record<string, unknown> };
    const google = payload.source === 'google-contacts';
    const entry = (payload.fields?.organizations as Array<Record<string, JsonValue>> | undefined)?.[0];
    const organization = google ? entry?.name : payload.fields?.organization;
    const title = google ? entry?.title : payload.fields?.jobTitle;
    const jobTitle = typeof title === 'string' ? title.trim() || null : null;
    if (typeof organization === 'string' && organization.trim()) return { organization: organization.trim(), jobTitle };
    fallbackTitle ??= jobTitle;
  }
  return { organization: null, jobTitle: fallbackTitle };
}

/** Every live card the Contact holds, each with its own fields and provenance. */
export function contactCardViews(db: Db, contactId: string): ContactCardView[] {
  return heldCardRows(db, contactId).flatMap((row) => {
    if (!row.payload_json) return [];
    const payload = JSON.parse(row.payload_json) as {
      source?: string;
      displayName?: string;
      fields?: AppleContactsCardFields | Record<string, Array<Record<string, JsonValue>> | undefined>;
      identifiers?: Array<{ kind: string; label: string | null; value: string; normalizedValue: string }>;
    };
    const fields =
      payload.source === 'google-contacts'
        ? googleLines((payload.fields ?? {}) as Record<string, Array<Record<string, JsonValue>> | undefined>)
        : appleLines((payload.fields ?? {}) as AppleContactsCardFields);
    // The identifiers with the label the card gave them, which the identity
    // rows above cannot show: an identity is shared, a label belongs to a card.
    const identifiers = (payload.identifiers ?? []).map((identifier) => ({
      label: `${identifier.kind === 'phone' ? 'Phone' : identifier.kind === 'email' ? 'Email' : 'Handle'}${identifier.label ? ` (${identifier.label})` : ''}`,
      value:
        identifier.value.trim() === identifier.normalizedValue
          ? identifier.value.trim()
          : `${identifier.value.trim()} · ${identifier.normalizedValue}`,
    }));
    return [
      {
        recordId: row.record_id,
        source: row.source,
        name: payload.displayName?.trim() || row.display_name,
        account: row.label ?? row.account_key,
        accountId: row.account_id,
        nativeKey: row.native_key,
        fields: [...identifiers, ...fields],
        identifiers: (payload.identifiers ?? []).flatMap((identifier) =>
          identifier.kind === 'email' || identifier.kind === 'phone' || identifier.kind === 'handle'
            ? [{ kind: identifier.kind, value: identifier.normalizedValue, label: identifier.label?.trim() || null }]
            : [],
        ),
        details: fields,
      },
    ];
  });
}
