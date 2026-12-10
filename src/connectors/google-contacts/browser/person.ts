/**
 * The Contacts web app's person and label forms (seen 2026-12-06), and their People API form for the mapper.
 *
 * The app's list call (`batchexecute` rpc `YQqBqc`) answers persons as JSPB arrays: the value at index `i` is field
 * `i + 1`, and a plain object at the end of an array holds more fields by number. Each field entry starts with its
 * metadata array. The positions below were confirmed on a real account with 882 saved contacts, by type and by
 * relation (counts only):
 *
 * - person: `[0]` id `c<decimal>`, `[1]` metadata, `[2]` names, `[6]` urls, `[7]` birthdays, `[9]` emails,
 *   `[11]` phone numbers, `[12]` organizations, `[25]` etag.
 * - metadata: `[8]` the contact group ids, `[21][2]` the sources `[type, id, _, update time in µs, etag]`. Type 1 is
 *   a contact (hex id), type 0 a profile.
 * - field metadata: `[0]` primary, `[1]` source type, `[8]` source id.
 * - name: `[1]` display name, `[3]` given name, `[4]` family name, `[12]` last name first, `[15]` unstructured.
 * - email: `[1]` value, `[2]` type, `[3]` formatted type. Phone: `[1]` value, `[2]` type, `[3]` canonical form,
 *   `[4]` formatted type. URL: `[1]` value, `[2]` type, `[3]` formatted type. Organization: `[1]` name, `[3]` title.
 *   Birthday: `[4]` `[year, month, day]`.
 *
 * The labels are in the app page's initial data: a list of `[id, name, member count, system flag]`.
 *
 * Fields that the real answer did not show clearly (addresses, biographies, nicknames, events, relations) are left
 * out: a card keeps the fields that the app gave, and nothing is invented.
 */
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';

type Jspb = unknown[];
type Obj = Record<string, unknown>;

/** The JSPB array with the fields of a trailing object at their indexes; null for a value that is not an array. */
export function jspb(value: unknown): Jspb | null {
  if (!Array.isArray(value)) return null;
  const last: unknown = value[value.length - 1];
  if (last === null || typeof last !== 'object' || Array.isArray(last)) return value;
  const out: unknown[] = value.slice(0, -1);
  for (const [key, field] of Object.entries(last as Obj)) {
    const n = Number(key);
    if (Number.isSafeInteger(n) && n >= 1 && n <= 1_000) out[n - 1] = field;
  }
  return out;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;
const entries = (value: unknown): Jspb[] =>
  (Array.isArray(value) ? value : []).map(jspb).filter((entry): entry is Jspb => entry !== null);

/** The People API source type of the app's source type number. Other types are left out. */
const SOURCE_TYPES: Readonly<Record<number, string>> = Object.freeze({ 0: 'PROFILE', 1: 'CONTACT' });

function fieldMetadata(entry: Jspb): Obj {
  const meta = jspb(entry[0]);
  if (!meta) return {};
  const type = typeof meta[1] === 'number' ? SOURCE_TYPES[meta[1]] : undefined;
  const id = text(meta[8]);
  return {
    ...(meta[0] === true ? { primary: true } : {}),
    ...(type && id ? { source: { type, id } } : {}),
  };
}

/** One field entry: its metadata and the values at the given positions that are set. */
function field(entry: Jspb, names: Readonly<Record<string, number>>): Obj | null {
  const out: Obj = {};
  for (const [name, at] of Object.entries(names)) {
    const value = text(entry[at]);
    if (value !== undefined) out[name] = value;
  }
  if (Object.keys(out).length === 0) return null;
  return { metadata: fieldMetadata(entry), ...out };
}

function list(value: unknown, names: Readonly<Record<string, number>>): Obj[] | undefined {
  const out = entries(value)
    .map((entry) => field(entry, names))
    .filter((x): x is Obj => x !== null);
  return out.length ? out : undefined;
}

function birthdays(value: unknown): Obj[] | undefined {
  const out = entries(value).flatMap((entry) => {
    const date = Array.isArray(entry[4]) ? entry[4] : null;
    if (!date) return [];
    const [year, month, day] = date as unknown[];
    if (typeof month !== 'number' || typeof day !== 'number') return [];
    return [{ metadata: fieldMetadata(entry), date: { ...(typeof year === 'number' ? { year } : {}), month, day } }];
  });
  return out.length ? out : undefined;
}

/** The id form of a saved contact: `c<decimal>`. */
const PERSON_ID = /^c\d{1,24}$/;

/**
 * The set-aside key of 1 person entry of the list answer, also when the entry has another form
 * (make-source-imports-resilient 6.2): `people/<id>` when the entry's first value is a short id of plain characters,
 * else null. A person whose id has another form keeps that key until the app gives it again in its normal form.
 */
export function personKeyFromApp(value: unknown): string | null {
  const person = jspb(value);
  const id = person ? person[0] : undefined;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? `people/${id}` : null;
}

/**
 * The People API form of 1 person of the app's list answer. A value of another form throws `BrowserNeedsUpdateError`;
 * the client checks each person on its own (`parseItems`), so 1 such person is set aside and the others are read.
 */
export function personFromApp(value: unknown): Obj {
  const person = jspb(value);
  const id = person ? text(person[0]) : undefined;
  if (!person || !id || !PERSON_ID.test(id)) throw new BrowserNeedsUpdateError('gcontacts.people');
  const meta = jspb(person[1]) ?? [];
  const sourceRows = Array.isArray(meta[21]) ? (meta[21] as unknown[])[2] : undefined;
  const sources = entries(sourceRows).flatMap((source) => {
    const type = typeof source[0] === 'number' ? SOURCE_TYPES[source[0]] : undefined;
    const sourceId = typeof source[1] === 'string' || typeof source[1] === 'number' ? String(source[1]) : undefined;
    if (!type || !sourceId) return [];
    const micros = typeof source[3] === 'number' ? source[3] : null;
    return [
      {
        type,
        id: sourceId,
        ...(text(source[4]) ? { etag: source[4] } : {}),
        ...(micros !== null && micros > 0 ? { updateTime: new Date(Math.floor(micros / 1000)).toISOString() } : {}),
      },
    ];
  });
  const groups = (Array.isArray(meta[8]) ? meta[8] : []).filter((g): g is string => typeof g === 'string' && !!g);
  const fields: Obj = {
    names: list(person[2], {
      displayName: 1,
      givenName: 3,
      familyName: 4,
      displayNameLastFirst: 12,
      unstructuredName: 15,
    }),
    urls: list(person[6], { value: 1, type: 2, formattedType: 3 }),
    birthdays: birthdays(person[7]),
    emailAddresses: list(person[9], { value: 1, type: 2, formattedType: 3 }),
    phoneNumbers: list(person[11], { value: 1, type: 2, canonicalForm: 3, formattedType: 4 }),
    organizations: list(person[12], { name: 1, title: 3 }),
    memberships: groups.length
      ? groups.map((g) => ({
          contactGroupMembership: { contactGroupId: g, contactGroupResourceName: `contactGroups/${g}` },
        }))
      : undefined,
  };
  return {
    resourceName: `people/${id}`,
    ...(text(person[25]) ? { etag: person[25] } : {}),
    metadata: { sources, objectType: 'PERSON' },
    ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
  };
}

/**
 * The People API form of 1 label of the app's label list (`[id, name, member count, system flag]`), or null for a
 * label of another form: an id of another form, or an empty name.
 */
export function groupFromApp(raw: unknown): Obj | null {
  const entry = jspb(raw);
  const id = entry ? text(entry[0]) : undefined;
  const name = entry ? text(entry[1]) : undefined;
  if (!entry || !id || !/^[A-Za-z0-9_]{1,64}$/.test(id) || !name?.trim()) return null;
  return {
    resourceName: `contactGroups/${id}`,
    name,
    groupType: entry[3] === 1 ? 'SYSTEM_CONTACT_GROUP' : 'USER_CONTACT_GROUP',
    ...(typeof entry[2] === 'number' && Number.isSafeInteger(entry[2]) && entry[2] >= 0
      ? { memberCount: entry[2] }
      : {}),
  };
}

/**
 * Whether a value has the form of the label list: entries `[id, name, count, …]`. JSPB sends null (or nothing) for an
 * unset count, so 1 entry with a count is enough and the others may have none (second review pass 2026-12-07).
 */
export function isGroupList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const entries = value.map(jspb);
  return (
    entries.every(
      (entry) =>
        !!entry &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string' &&
        (typeof entry[2] === 'number' || entry[2] === null || entry[2] === undefined),
    ) && entries.some((entry) => typeof entry?.[2] === 'number')
  );
}
