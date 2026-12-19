/**
 * The Contacts a record's parties belong to, for Content's readers
 * (canonical-contact-display): a list row or detail names a person by the
 * Contact that holds their identity instead of the raw address, number or
 * handle the source recorded.
 *
 * Read through the one association rule (contactRelations.ts,
 * `partyOfContactSql`) at the record's current revision, live: a merge or
 * split renames rows on the next read with nothing re-indexed. A party the
 * projection has not reached yet, the user and resources have no Contact, and
 * callers keep the source's own text for them. Nothing here writes.
 */
import type { Db } from '../index.js';
import { contactName, type PartyContact, type RowPerson } from '../../shared/web/sourceInspection.js';
import { HOLDERS, partyOfContactSql } from './contactRelations.js';
import { hasContactManagement } from './contactIdentities.js';
import type { SharedIdentity } from '../../shared/web/types.js';
import { NAME_KNOWN_SQL } from './contacts.js';
import { contactNameIdentifierSql, contactRecognitionVerificationBlocked } from './contactRecognition.js';
import { firstName, GROUP_FIRST_NAMES } from '../searchPlace.js';
import { cleanTextOrNull } from '../source/inspectionHelpers.js';
import { sourceEligibleSql } from '../source/sourceRetrieval.js';
import { fallbackTitle, NO_NAME, UNNAMED_CARD } from './contactIdentityNames.js';
import { storedPhone } from '../../shared/node/phone.js';

/** One party of a record, in the record's order, with its Contact when it has one. */
export interface RecordParty {
  ordinal: number;
  /** The party's role in the record: sender, to, cc, bcc, organizer, attendee, creator. */
  role: string;
  value: string;
  self: boolean;
  resource: boolean;
  /** The name the record itself observed for this party. */
  observedName: string | null;
  contact: PartyContact | null;
  /**
   * Set when several Contacts hold this party's identity (add-contact-management):
   * `contact` is then null, so no row credits one holder, and readers show the
   * label or the value.
   */
  shared?: SharedIdentity;
  /** The Contact's photo, when it has one; shown only for a verified Contact (rowPerson). */
  avatarUri?: string | null;
}

/** A record's parties and a lookup from any of its stored forms to its Contact. */
export interface RecordContacts {
  parties: RecordParty[];
  /** The Contact of the party whose value, normalized value or identity is `text` (case folded), else null. */
  contactOf(...texts: Array<string | null | undefined>): PartyContact | null;
  /** All holders when the party's stored identity is shared. */
  sharedOf(...texts: Array<string | null | undefined>): SharedIdentity | null;
}

interface Row {
  record_id: string;
  ordinal: number;
  role: string;
  value: string;
  normalized: string | null;
  identity: string | null;
  self: number;
  resource: number;
  observed: string | null;
  contact_id: string | null;
  contact_name: string | null;
  name_known: number | null;
  avatar_uri: string | null;
  on_card: number | null;
  attached_rule: string | null;
  card_named: number | null;
  user_named: number | null;
  identity_kind: string | null;
  holders: number | null;
}

/**
 * Evidence that ties an identity to the user's own cards or decisions
 * (contactClustering.ts AttachRule, recomputed by every clustering pass), or a
 * card that holds the address now: a stored card name outlives a card that
 * dropped the address, so it is not evidence. `same-name` and a record's own
 * name are what a sender wrote, so they never verify a name.
 *
 * The tie alone is not enough: the Contact's name must be one of the user's
 * cards' names too. A nameless card that holds an address, or a user merge of
 * Contacts no card names, leaves the Contact called by a name a sender wrote
 * (contactClustering.ts `nameContact`), and that name must not hide the address.
 */
const VERIFYING_RULES = new Set(['same-card', 'shared-email', 'shared-phone', 'user-merge', 'user-attach']);
/**
 * Verified: a card ties the identity and names the Contact, or the user named
 * the Contact themselves (add-contact-management): a name the user wrote is not
 * one a sender could have supplied.
 */
const verified = (
  onCard: number | null,
  rule: string | null,
  cardNamed: number | null,
  userNamed: number | null = 0,
): boolean => userNamed === 1 || (cardNamed === 1 && (onCard === 1 || (rule !== null && VERIFYING_RULES.has(rule))));
/** SQL: 1 when Contact `c` is called by the name the user gave it. */
const USER_NAMED_SQL = (db: Db, c: string): string =>
  hasContactManagement(db)
    ? `EXISTS(SELECT 1 FROM contact_identity_holders uh JOIN contact_profiles up ON up.local_id=uh.identity_value
  WHERE uh.contact_id=${c}.id AND uh.identity_kind='local' AND up.name IS NOT NULL AND trim(up.name)=trim(${c}.display_name))`
    : '0';
/**
 * A card counts only at its current revision and while its source is eligible,
 * as the clustering pass reads it: a card mid-update, or one whose account is
 * being deleted, still has rows in the card tables until the projection or the
 * deletion reaches it.
 */
const CURRENT_CARD_SQL = (db: Db, card: string): string =>
  `JOIN source_records kr ON kr.id=${card}.record_id JOIN source_connections kc ON kc.account_id=kr.account_id
  WHERE ${card}.source_revision=kr.revision AND ${sourceEligibleSql('kr', 'kc', 'active', db)}`;
/** SQL: 1 when a current, eligible contact card holds identity `i` now. */
const ON_CARD_SQL = (db: Db, i: string): string =>
  `EXISTS(SELECT 1 FROM contact_card_identifiers k JOIN contact_source_cards ka ON ka.record_id=k.card_record_id
  ${CURRENT_CARD_SQL(db, 'ka')} AND k.source_revision=kr.revision AND k.kind=${i}.identity_kind AND k.normalized_value=${i}.identity_value)`;
/** SQL: 1 when Contact `c` is called by the name of one of its current, eligible cards (a nameless card's placeholder is no name). */
const CARD_NAMED_SQL = (db: Db, c: string): string =>
  `EXISTS(SELECT 1 FROM contact_source_cards ka ${CURRENT_CARD_SQL(db, 'ka')} AND ka.contact_id=${c}.id
  AND trim(ka.projected_name)=trim(${c}.display_name) AND trim(ka.projected_name) NOT IN ('${NO_NAME}','${UNNAMED_CARD}')
  AND NOT EXISTS(SELECT 1 FROM contact_card_identifiers ki WHERE ki.card_record_id=ka.record_id
    AND ki.source_revision=ka.source_revision AND ${contactNameIdentifierSql(db, 'ka.projected_name', 'ki.normalized_value')}))`;

const fold = (text: string): string => text.trim().toLowerCase();
const EMPTY: RecordContacts = { parties: [], contactOf: () => null, sharedOf: () => null };

/** IN lists stay well under SQLite's variable limit; a Content page is at most MAX_LIMIT rows. */
const CHUNK = 200;

/** Every listed record's parties at its current revision, keyed by record id. */
export function recordContacts(
  db: Db,
  recordIds: readonly string[],
  options: { roles?: readonly string[] } = {},
): Map<string, RecordContacts> {
  // A list that needs only some parties (a calendar row's organizer) reads only
  // those: a meeting can have hundreds of attendees, each with its card checks.
  const roles = options.roles ?? [];
  const verificationBlocked = contactRecognitionVerificationBlocked(db);
  const ids = [...new Set(recordIds)];
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const page = db
      .prepare(
        `SELECT p.record_id,p.ordinal,p.role,p.value,p.normalized_value normalized,p.identity_value identity,
     p.self,p.resource,p.display_name observed,c.id contact_id,c.display_name contact_name,${NAME_KNOWN_SQL(db, 'c')} name_known,c.avatar_uri,
     ${ON_CARD_SQL(db, 'i')} on_card,i.attached_rule,${CARD_NAMED_SQL(db, 'c')} card_named,${USER_NAMED_SQL(db, 'c')} user_named,
     h.identity_kind,(SELECT count(*) FROM ${HOLDERS} n WHERE n.identity_kind=h.identity_kind AND n.identity_value=h.identity_value) holders
    FROM source_participant_identifiers p
    JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
    LEFT JOIN ${HOLDERS} h ON ${partyOfContactSql('p', 'h', null)}
    LEFT JOIN contact_identities i ON i.identity_kind=h.identity_kind AND i.identity_value=h.identity_value
    LEFT JOIN contacts c ON c.id=h.contact_id
    WHERE p.record_id IN (${chunk.map(() => '?').join(',')})${roles.length ? ` AND p.role IN (${roles.map(() => '?').join(',')})` : ''}
    ORDER BY p.record_id,p.ordinal,c.display_name COLLATE NOCASE,c.id`,
      )
      .all(...chunk, ...roles) as Row[];
    // Never spread a page into push: a large group's parties exceed the argument limit.
    for (const row of page) rows.push(row);
  }
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const list = grouped.get(row.record_id);
    if (list) list.push(row);
    else grouped.set(row.record_id, [row]);
  }
  const out = new Map<string, RecordContacts>();
  for (const [recordId, list] of grouped) {
    const byText = new Map<string, PartyContact>();
    const sharedByText = new Map<string, SharedIdentity>();
    // A shared identity's party comes once per holder: one party, held by several, credited to none.
    const byOrdinal = new Map<number, Row[]>();
    for (const row of list) {
      const same = byOrdinal.get(row.ordinal);
      if (same) same.push(row);
      else byOrdinal.set(row.ordinal, [row]);
    }
    const parties = [...byOrdinal.values()].map((rows): RecordParty => {
      const row = rows[0]!;
      const party = {
        ordinal: row.ordinal,
        role: row.role,
        value: row.value,
        self: row.self === 1,
        resource: row.resource === 1,
        observedName: cleanTextOrNull(row.observed),
      };
      if ((row.holders ?? 0) > 1 && row.identity_kind) {
        const label = labelOf(db, row.identity_kind, row.identity ?? row.normalized ?? row.value);
        const shared = {
          label,
          holders: rows.filter((r) => r.contact_id).map((r) => ({ id: r.contact_id!, name: r.contact_name ?? '' })),
        };
        for (const text of [row.value, row.normalized, row.identity]) if (text) sharedByText.set(fold(text), shared);
        return {
          ...party,
          contact: null,
          shared,
          avatarUri: null,
        };
      }
      const contact: PartyContact | null =
        row.contact_id === null
          ? null
          : {
              id: row.contact_id,
              name: !verificationBlocked && row.name_known === 1 ? cleanTextOrNull(row.contact_name) : null,
              verified:
                !verificationBlocked && verified(row.on_card, row.attached_rule, row.card_named, row.user_named),
            };
      if (contact)
        for (const text of [row.value, row.normalized, row.identity]) if (text) byText.set(fold(text), contact);
      return { ...party, contact, avatarUri: row.avatar_uri };
    });
    out.set(recordId, {
      parties,
      contactOf: (...texts) => {
        for (const text of texts) {
          const contact = text ? byText.get(fold(text)) : undefined;
          if (contact) return contact;
        }
        return null;
      },
      sharedOf: (...texts) => {
        for (const text of texts) {
          const shared = text ? sharedByText.get(fold(text)) : undefined;
          if (shared) return shared;
        }
        return null;
      },
    });
  }
  return out;
}

/**
 * The Contact holding an address or number directly, for a party the record
 * does not list (a reaction from someone who has since left the chat). Matches
 * a stored email or E.164 identity exactly; anything else has no Contact. A
 * stored E.164 is also read in the formatter's current form, so a value stored
 * before a formatter change (Brazil's ninth digit) still finds its Contact.
 */
export function contactByIdentity(db: Db, text: string | null | undefined): PartyContact | null {
  const value = text?.trim();
  if (!value) return null;
  const phone = value.startsWith('+') ? storedPhone(value, '') || value : value;
  // A shared identity names no one person (add-contact-management).
  const row = db
    .prepare(
      `SELECT c.id,c.display_name name,${NAME_KNOWN_SQL(db, 'c')} name_known,${ON_CARD_SQL(db, 'i')} on_card,i.attached_rule,${CARD_NAMED_SQL(db, 'c')} card_named,${USER_NAMED_SQL(db, 'c')} user_named
   FROM contact_identities i JOIN ${HOLDERS} h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value JOIN contacts c ON c.id=h.contact_id
   WHERE i.identity_kind IN ('email','phone') AND i.identity_value IN (?,?,?)
    AND (SELECT count(*) FROM ${HOLDERS} n WHERE n.identity_kind=i.identity_kind AND n.identity_value=i.identity_value)=1 LIMIT 1`,
    )
    .get(value, value.toLowerCase(), phone) as IdentityContactRow | undefined;
  return identityContact(row, contactRecognitionVerificationBlocked(db));
}

/** Catalog-only Slack naming, using the same current-card/user-decision verification owner. */
export function contactBySlackIdentity(db: Db, value: string): PartyContact | null {
  if (!/^slack:[A-Z0-9]+:[UWB][A-Z0-9]+$/i.test(value)) return null;
  const row = db
    .prepare(
      `SELECT c.id,c.display_name name,${NAME_KNOWN_SQL(db, 'c')} name_known,${ON_CARD_SQL(db, 'i')} on_card,i.attached_rule,${CARD_NAMED_SQL(db, 'c')} card_named,${USER_NAMED_SQL(db, 'c')} user_named
   FROM contact_identities i JOIN ${HOLDERS} h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value JOIN contacts c ON c.id=h.contact_id
   WHERE i.identity_kind='handle' AND i.identity_value=?
    AND (SELECT count(*) FROM ${HOLDERS} n WHERE n.identity_kind=i.identity_kind AND n.identity_value=i.identity_value)=1 LIMIT 1`,
    )
    .get(fold(value)) as IdentityContactRow | undefined;
  return identityContact(row, contactRecognitionVerificationBlocked(db));
}
interface IdentityContactRow {
  id: string;
  name: string | null;
  name_known: number;
  on_card: number;
  attached_rule: string;
  card_named: number;
  user_named: number;
}
function identityContact(row: IdentityContactRow | undefined, incomplete: boolean): PartyContact | null {
  return row
    ? {
        id: row.id,
        name: !incomplete && row.name_known === 1 ? cleanTextOrNull(row.name) : null,
        verified: !incomplete && verified(row.on_card, row.attached_rule, row.card_named, row.user_named),
      }
    : null;
}

/** A shared identity's label, when the user gave one. */
function labelOf(db: Db, kind: string, value: string): string | null {
  if (!hasContactManagement(db)) return null;
  const row = db
    .prepare('SELECT label FROM contact_share_labels WHERE identity_kind=? AND identity_value=?')
    .get(kind, value) as { label: string } | undefined;
  return row?.label ?? null;
}

/** One record's parties; no parties when the projection has not reached it. */
export function contactsOfRecord(db: Db, recordId: string): RecordContacts {
  return recordContacts(db, [recordId]).get(recordId) ?? EMPTY;
}

/** The people in a record other than the user and resources, each Contact (or value) once, in the record's order. */
function others(parties: readonly RecordParty[]): RecordParty[] {
  const seen = new Set<string>();
  return parties.filter((p) => {
    if (p.self || p.resource) return false;
    const key = p.contact ? `contact:${p.contact.id}` : `value:${fold(p.value)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A one-to-one chat's other person's Contact, when exactly one other person is in it and a Contact holds them. */
export function directCounterpart(parties: readonly RecordParty[]): PartyContact | null {
  const rest = others(parties);
  return rest.length === 1 ? (rest[0]?.contact ?? null) : null;
}

export interface DmHeadingData {
  participants?: import('../../shared/web/chat').DmHeadingParticipant[];
  tail?: string;
}

/**
 * What a messaging list row calls its chat. A direct chat is its other
 * person's verified Contact name (contactName); a group keeps the name its
 * members gave it, and an unnamed group is named by up to three members' first
 * names and a count, as Search names it (rowWhere). Otherwise the source's own
 * label stays.
 */
export function chatLabel(
  contacts: RecordContacts | undefined,
  chat: { kind: 'direct' | 'group'; name: string | null },
  fallback: string | null,
  heading?: DmHeadingData,
): string | null {
  if (!contacts || (chat.kind === 'group' && chat.name?.trim())) return fallback;
  const rest = others(contacts.parties);
  if (!rest.length) return fallback;
  if (chat.kind === 'direct') {
    const person = rest.length === 1 ? rest[0] : undefined;
    const text = contactName(person?.contact ?? null) ?? fallback;
    if (heading && person && text) heading.participants = [{ identity: person.value, text, contact: person.contact }];
    return text;
  }
  const shown = rest.slice(0, GROUP_FIRST_NAMES);
  const names = shown.map((p) => firstName(contactName(p.contact) ?? p.observedName ?? p.value));
  const more = rest.length - shown.length;
  const tail = more > 0 ? ` +${more}` : '';
  if (heading) {
    heading.participants = shown.map((p, i) => ({ identity: p.value, text: names[i]!, contact: p.contact }));
    if (tail) heading.tail = tail;
  }
  return names.join(', ') + tail;
}

/** Who sent each listed mail message, in the order the message recorded its senders: the first. */
export function mailSenders(
  db: Db,
  table: 'gmail_message_participants' | 'apple_mail_message_participants' | 'outlook_mail_message_participants',
  recordIds: readonly string[],
): Map<string, { name: string | null; address: string }> {
  const out = new Map<string, { name: string | null; address: string }>();
  const ids = [...new Set(recordIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const rows = db
      .prepare(
        `SELECT record_id id,name,value address FROM ${table} WHERE role='sender' AND record_id IN (${chunk.map(() => '?').join(',')}) ORDER BY record_id,ordinal`,
      )
      .all(...chunk) as Array<{ id: string; name: string | null; address: string }>;
    for (const row of rows) if (!out.has(row.id)) out.set(row.id, { name: row.name, address: row.address });
  }
  return out;
}

/**
 * How a mail list row names its sender: "Me" for the user, a verified
 * Contact's name (contactName), else the address. The name a message recorded
 * is what the sender wrote, so a row never shows it in place of the address
 * (a stranger could write a name the user knows); the reader shows it beside
 * the address.
 */
export function mailSenderLabel(
  contacts: RecordContacts | undefined,
  sender: { name: string | null; address: string } | undefined,
): string | null {
  if (!sender) return null;
  const party = contacts?.parties.find((p) => fold(p.value) === fold(sender.address));
  if (party?.self) return 'Me';
  return contactName(contacts?.contactOf(sender.address)) ?? (cleanTextOrNull(sender.address)?.trim() || null);
}

/**
 * A stored value as a person-first row shows it: a number formatted as People
 * shows a nameless Contact (fallbackTitle), and a WhatsApp linked id, which
 * stands in for a number WhatsApp did not share, as "Hidden number".
 */
export function shownValue(value: string): string {
  if (value.startsWith('lid:')) return 'Hidden number';
  return /^\+\d{6,15}$/.test(value) ? fallbackTitle({ kind: 'phone', value }) : value;
}

/** A party as an Inbox row names it: a verified Contact's name, else its own value. */
function personOf(party: RecordParty, to: boolean, more: number): RowPerson {
  // A shared address or number reads as its label, else itself, never as one holder.
  if (party.shared)
    return {
      kind: 'person',
      name: party.shared.label ?? shownValue(party.value),
      to,
      more,
      contact: null,
      identity: party.value,
      shared: party.shared,
    };
  const verified = party.contact?.verified === true;
  return {
    kind: 'person',
    name: contactName(party.contact) ?? shownValue(party.value),
    to,
    more,
    // A photo belongs to the card that verified this Contact; a stranger never wears it.
    contact: party.contact ? { ...party.contact, avatarUri: verified ? (party.avatarUri ?? null) : null } : null,
    identity: party.value,
  };
}

const ME: RowPerson = { kind: 'me', name: 'Me', to: false, more: 0, contact: null, identity: null };

/**
 * Who an Inbox row leads with (person-first rows, .impeccable/surfaces inbox).
 * - A calendar occurrence: its organizer.
 * - A group chat: the group, with who wrote this message and the writer's Contact.
 * - A direct chat: the other person, by a verified Contact's name or the
 *   number, never the chat's own name (a push name the sender set).
 * - Mail: the sender, or for the user's own mail the first recipient ("To"),
 *   with how many more; no one when the message records no sender.
 * Null when the Contact pass has not reached the record, so the row falls
 * back to its title.
 */
export function rowPerson(
  contacts: RecordContacts | undefined,
  record: { chat?: { kind: 'direct' | 'group'; name: string | null }; calendar?: boolean } = {},
): RowPerson | null {
  const parties = contacts?.parties ?? [];
  if (!parties.length) return null;
  const sender = parties.find((p) => p.role === 'sender');
  if (record.calendar) {
    const organizer = parties.find((p) => p.role === 'organizer') ?? parties.find((p) => p.role === 'creator');
    return !organizer ? null : organizer.self ? ME : personOf(organizer, false, 0);
  }
  if (record.chat?.kind === 'group') {
    const wrote = !sender ? null : sender.self ? 'Me' : (contactName(sender.contact) ?? shownValue(sender.value));
    return {
      kind: 'group',
      name: record.chat.name?.trim() || 'Group chat',
      to: false,
      more: 0,
      contact: null,
      identity: null,
      sender: wrote,
      // The writer's Contact comes with the row, so the sender card works without attention facts (Standard).
      ...(sender && !sender.self && sender.contact ? { senderContact: sender.contact } : {}),
      ...(sender && !sender.self && sender.shared ? { senderShared: sender.shared } : {}),
    };
  }
  if (record.chat?.kind === 'direct') {
    const other = others(parties)[0];
    // A verified Contact's name, else the number: a direct chat's own name can be
    // the push name the other person set (WhatsApp), which a sender controls.
    return other ? personOf(other, false, 0) : ME;
  }
  // Mail with no sender names no one: the recipients would read as "To" mail the user sent.
  if (!sender) return null;
  if (!sender.self) return personOf(sender, false, 0);
  const recipients = others(parties.filter((p) => p.role === 'to' || p.role === 'cc' || p.role === 'bcc'));
  return recipients[0] ? personOf(recipients[0], true, recipients.length - 1) : ME;
}

/**
 * A mail row's person: rowPerson once the Contact pass has reached the record,
 * else its raw sender by address, or "Me" when that address is one of the
 * user's own (ownAddressSet), the one fact Brief knows before that pass.
 */
export function mailRowPerson(
  contacts: RecordContacts | undefined,
  sender: { name: string | null; address: string } | undefined,
  own: ReadonlySet<string> = new Set(),
): RowPerson | null {
  const known = rowPerson(contacts);
  if (known) return known;
  const address = sender ? cleanTextOrNull(sender.address)?.trim() : null;
  if (!address) return null;
  return own.has(address.toLowerCase())
    ? ME
    : { kind: 'person', name: address, to: false, more: 0, contact: null, identity: address };
}
