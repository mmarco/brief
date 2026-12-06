/** `find_people` and `get_contact` over consolidated Contacts, card or not. */
import { findPeople, findPeopleDetail, FIND_PEOPLE_LIMIT } from '../../db/contacts/personResolution';
import { profileOfContact } from '../../db/contacts/contactProfiles';
import {
  contactIdsOfPeopleScope,
  effectiveLevelOf,
  contactAttentionOf,
  groupsOfContact,
  groupsOfContacts,
} from '../../db/contacts/contactGroups';
import { contactRecognitionOf, officialContactDisplayName } from '../../db/contacts/contactRecognition';
import { contactNameSuggestions } from '../../db/contacts/contactNameSuggestions';
import {
  cardOwnersOfIdentity,
  contactNameOwners,
  importedGroupCardOwners,
  matchedNameOwners,
  nameSuggestionOwners,
} from '../../db/contacts/contactEvidenceOwners';
import { attentionOfLevel, attentionSourceLabel } from '../../shared/web/attention';
import { contactKindSql } from '../../db/contacts/contactEntityKind';
import { dropPlaceholders, ignoredFields, toolGroupScope } from './scope';
import { currentSourceContactStats } from '../../db/contacts/contacts';
import { getContactComposition } from '../../db/contacts/contactComposition';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { readRetrievalSource, sourceEligibleSql } from '../../db/source/sourceRetrieval';
import { sourceEntryFromRead } from '../sources';
import { formatLocal } from './dates';
import { dateOfAllDayKey } from '../../shared/web/allDayDate';
import { citeToken } from './records';
import { fail, type SegmentOwners, type SentRecord, type ToolDeps, type ToolOutcome } from './types';

export const FIND_PEOPLE_DESCRIPTION =
  'Find Contacts by official name, identifier, or current observed name suggestion; a suggestion match is explicitly unapproved, leaves the official name identifier-first, and never verifies an alias or pulls records. Results report known/unknown status, nameKnown, officialNameSource, incomplete recognition and at most five marked suggestions with up to three provenance references each. A shared address or number matches every holder; similarly named Contacts remain separate. With group or relationship and no query, list its members; use a scopeName from brief_context for Brief or imported Contact Groups, since a bare name shared by sources is ambiguous. Use a Contact ID with get_contact or record filters. A topic, chat or count needs no Contact.';
export const GET_CONTACT_DESCRIPTION =
  'Read one Contact by ID: official name and identifiers, known/unknown status, nameKnown, officialNameSource, incomplete recognition, and up to five explicitly unapproved name suggestions with bounded provenance. Also returns available card fields, relationship, source-qualified Brief/imported Groups, last interaction, shared identities and canonical attention. Unknown Contacts default to Never unless the user chose a different rule; personal override, Favorites, Groups and Services/Everyone else apply to known Contacts. Preferences do not establish record urgency or hide unfiltered records. A card or suggestion alone does not establish message history; use scoped search or list_records for eligible records. Last interaction and card facts are current: a record or card deleted at source is not current activity.';

export async function findPeopleTool(
  deps: ToolDeps,
  given: { query?: string | undefined; group?: string | undefined; relationship?: string | undefined },
): Promise<ToolOutcome> {
  const { args, ignored } = dropPlaceholders(given);
  const query = args.query?.trim();
  if (!query && args.group === undefined && args.relationship === undefined)
    return fail('find_people needs a query, a group or a relationship.');
  const group = args.group === undefined ? undefined : toolGroupScope(deps.db, args.group);
  if (group && 'error' in group) return fail(group.error);
  const people =
    args.group !== undefined || args.relationship !== undefined
      ? contactIdsOfPeopleScope(deps.db, { ...args, ...(group ? { group: group.scopeName } : {}) })
      : null;
  // A group or relationship alone lists its people, A–Z; with a query, the query's matches among them.
  // With a query, the name is matched among those people only, before the resolver's candidate limit.
  const found = query
    ? findPeople(deps.db, query, deps.region, FIND_PEOPLE_LIMIT, people ?? undefined)
    : {
        candidates: peopleCandidates(deps, people ?? []),
        truncated: (people?.length ?? 0) > FIND_PEOPLE_LIMIT,
        contactsConnected: true,
      };
  const candidates = (people ? found.candidates.filter((c) => people.includes(c.contactId)) : found.candidates).slice(
    0,
    FIND_PEOPLE_LIMIT,
  );
  const details = contactDetailsForTools(
    deps.db,
    candidates.map((c) => c.contactId),
  );
  const recognition = contactRecognitionOf(
    deps.db,
    candidates.map((c) => c.contactId),
  );
  // Record-derived values and the records each came from (retain-deleted-source-records): Ask's evidence capture.
  const owners: SegmentOwners[] = [];
  return {
    ok: true,
    sent: [],
    owners,
    data: {
      people: candidates.map((c, i) => ({
        contactId: c.contactId,
        name: ownedName(deps.db, owners, ['people', i, 'name'], c.contactId, c.name, recognition.get(c.contactId)),
        kind: c.kind,
        ...recognitionFields(recognition.get(c.contactId)),
        nameSuggestions: ownedSuggestions(deps.db, owners, ['people', i, 'nameSuggestions'], c.contactId),
        ...ownedDetails(owners, ['people', i, 'groups'], details.get(c.contactId)),
        sources: c.sources,
        identifierCount: c.identifierCount,
        ...(c.matched
          ? {
              matched: ownedMatch(deps.db, owners, ['people', i, 'matched'], c.contactId, c.matched),
              ...(sharedMatch(deps.db, c.matched) ? { matchedShared: true } : {}),
            }
          : {}),
        ...(c.matchedUnapprovedName
          ? {
              matchedUnapprovedName: ownedMatchedName(
                deps.db,
                owners,
                ['people', i, 'matchedUnapprovedName'],
                c.contactId,
                c.matchedUnapprovedName,
              ),
            }
          : {}),
      })),
      ...(found.truncated || (people !== null && !query && people.length > FIND_PEOPLE_LIMIT)
        ? { truncated: true, note: 'More people match; refine the name.' }
        : {}),
      ...(people !== null && !people.length
        ? {
            note:
              args.group !== undefined
                ? `The group "${group && !('error' in group) ? group.name : args.group}" has no members${args.relationship !== undefined ? ` with the relationship "${args.relationship}"` : ''}.`
                : `No Contact has the relationship "${args.relationship}".`,
          }
        : {}),
      ...ignoredFields(ignored),
      ...(!found.contactsConnected
        ? {
            note: 'No Contacts source is connected (neither Apple nor Google Contacts); these people come from imported messages, calendar invites, notes and source profile cards.',
          }
        : {}),
    },
  };
}

export async function getContactTool(deps: ToolDeps, args: { contactId: string }): Promise<ToolOutcome> {
  const { db } = deps;
  const composition = getContactComposition(db, args.contactId);
  if (!composition) return fail('Contact not found: use an id from find_people.');
  const contactId = composition.contactId;
  const person = db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactId) as
    { display_name: string } | undefined;
  if (!person) return fail('Contact not found: use an id from find_people.');
  const cards = db
    .prepare(
      `SELECT card.record_id FROM contact_source_cards card
    JOIN source_records r ON r.id=card.record_id JOIN source_connections c ON c.account_id=r.account_id
    WHERE card.contact_id=? AND ${sourceEligibleSql('r', 'c', 'active')} ORDER BY card.source,card.record_id`,
    )
    .all(contactId) as { record_id: string }[];
  const emails = new Set<string>(),
    phones = new Set<string>(),
    handles = new Set<string>();
  // The Contact's own identities, so a person with no card still reports the addresses the imported records reached
  // them at. An address a card supplies is that card's fact (retain-deleted-source-records): see `owners` below.
  for (const identity of composition.identities) {
    if (identity.kind === 'email') emails.add(identity.value);
    else if (identity.kind === 'phone') phones.add(identity.value);
    else if (identity.kind === 'handle') handles.add(identity.value);
  }
  const sent: SentRecord[] = [];
  // Each address a card read here lists, and the cards listing it.
  const cardValues = new Map<string, string[]>();
  const cardViews = cards.flatMap(({ record_id }) => {
    const record = getSourceRecord(db, record_id);
    const read = record ? readRetrievalSource(db, record) : undefined;
    if (!read) return [];
    const entry = sourceEntryFromRead(read);
    sent.push({ entry, sentAs: 'whole' });
    if ('identifiers' in read.metadata)
      for (const id of read.metadata.identifiers) {
        (id.kind === 'phone' ? phones : emails).add(id.value);
        cardValues.set(id.value, [...(cardValues.get(id.value) ?? []), read.recordId]);
      }
    return [
      {
        id: read.recordId,
        cite: citeToken(read.recordId),
        source: read.source,
        name: read.title,
        fields: entry.metadataLines.filter((l) => !/^card: /.test(l)),
      },
    ];
  });
  const stats = currentSourceContactStats(db, deps.now(), [contactId], deps.zone).get(contactId);
  const profile = profileOfContact(db, contactId);
  const level = effectiveLevelOf(db, [contactId]).get(contactId);
  // Ask's shape stays level, explicit and source: `inherited` serves the Inbox Why panel, not the tool surface.
  const resolved = contactAttentionOf(db, [contactId]).get(contactId);
  const attention = resolved && { level: resolved.level, explicit: resolved.explicit, source: resolved.source };
  const recognition = contactRecognitionOf(db, [contactId]).get(contactId);
  const shared = composition.identities
    .filter((i) => i.shared)
    .map((i) => ({
      kind: i.kind,
      value: i.value,
      label: i.shared!.label,
      otherHolders: i.shared!.holders.map((h) => ({ contactId: h.id, name: h.name })),
    }));
  const holderRecognition = contactRecognitionOf(
    db,
    shared.flatMap((s) => s.otherHolders.map((h) => h.contactId)),
  );
  const groups = groupsOfContact(db, contactId);
  const name = officialContactDisplayName(db, contactId, person.display_name, recognition);
  const lists = { emails: [...emails], phones: [...phones], handles: [...handles] };
  // Record-derived values and the records each came from (retain-deleted-source-records): Ask's evidence capture.
  const owners: SegmentOwners[] = [];
  const nameOwners = contactNameOwners(db, contactId, person.display_name, recognition);
  if (nameOwners.length) owners.push({ path: ['name'], recordIds: nameOwners });
  for (const [key, values] of Object.entries(lists))
    values.forEach((value, i) => {
      const kind = key === 'emails' ? 'email' : key === 'phones' ? 'phone' : 'handle';
      const cards = [
        ...new Set([...(cardValues.get(value) ?? []), ...cardOwnersOfIdentity(db, contactId, kind, value)]),
      ];
      if (cards.length) owners.push({ path: [key, i], recordIds: cards });
    });
  // A shared address is the same card fact as in the lists above; another holder's name is that holder's own
  // official name, owned by the cards that supply it (a name the user gave stays the user's).
  shared.forEach((s, k) => {
    const cards = [
      ...new Set([...(cardValues.get(s.value) ?? []), ...cardOwnersOfIdentity(db, contactId, s.kind, s.value)]),
    ];
    if (cards.length) owners.push({ path: ['sharedIdentities', k, 'value'], recordIds: cards });
    s.otherHolders.forEach((h, j) => {
      const holderCards = contactNameOwners(db, h.contactId, h.name, holderRecognition.get(h.contactId));
      if (holderCards.length)
        owners.push({ path: ['sharedIdentities', k, 'otherHolders', j, 'name'], recordIds: holderCards });
    });
  });
  // An imported (Apple or Google) Group's name reaches this Contact through its member cards; a Brief Group is the
  // user's own.
  groups.forEach((g, i) => {
    if (g.origin !== 'imported') return;
    const cards = importedGroupCardOwners(db, contactId, g.id);
    if (cards.length) owners.push({ path: ['groups', i], recordIds: cards });
  });
  // The level's and attention's source can name that imported Group too.
  if (level?.source.kind === 'group') {
    const cards = importedGroupCardOwners(db, contactId, level.source.groupId);
    if (cards.length) owners.push({ path: ['levelFrom'], recordIds: cards });
  }
  if (attention?.source.kind === 'group') {
    const cards = importedGroupCardOwners(db, contactId, attention.source.groupId);
    if (cards.length) owners.push({ path: ['attention', 'source'], recordIds: cards });
  }
  return {
    ok: true,
    sent,
    owners,
    data: {
      contactId,
      name,
      kind: composition.kind,
      ...recognitionFields(recognition),
      nameSuggestions: ownedSuggestions(db, owners, ['nameSuggestions'], contactId),
      relationship: profile?.relationship ?? null,
      groups: groups.map((g) => ({
        name: g.name,
        scopeName: g.scopeName ?? `Brief / ${g.name} [local:${g.id}]`,
        origin: g.origin ?? 'local',
        readOnly: g.origin === 'imported',
        level: g.level,
        attention: attentionOfLevel(g.level),
        rank: g.rank + 1,
      })),
      ...(level
        ? {
            level: level.level,
            levelFrom:
              level.source.kind === 'group'
                ? `group "${level.source.name}"`
                : level.source.kind === 'services'
                  ? 'the Services level'
                  : level.source.kind === 'everyone'
                    ? 'the Everyone else level'
                    : attentionSourceLabel(level.source),
          }
        : {}),
      ...(attention ? { attention } : {}),
      ...(profile?.origin === 'created' ? { createdByUser: true } : {}),
      ...(shared.length ? { sharedIdentities: shared } : {}),
      emails: lists.emails,
      phones: lists.phones,
      ...(handles.size ? { handles: lists.handles } : {}),
      cards: cardViews,
      // An all-day occurrence's date key is a date, never a time (fix-all-day-calendar-dates).
      lastInteraction: stats?.lastInteractionAt
        ? stats.lastInteractionAllDay
          ? dateOfAllDayKey(stats.lastInteractionAt)
          : formatLocal(stats.lastInteractionAt, deps.zone)
        : null,
    },
  };
}

/**
 * A Contact's official name, with the cards it came from recorded under `path` (a name the user gave has none).
 */
export function ownedName(
  db: ToolDeps['db'],
  owners: SegmentOwners[],
  path: Array<string | number>,
  contactId: string,
  stored: string,
  recognition: Parameters<typeof officialContactDisplayName>[3],
): string {
  const recordIds = contactNameOwners(db, contactId, stored, recognition);
  if (recordIds.length) owners.push({ path, recordIds });
  return officialContactDisplayName(db, contactId, stored, recognition);
}

/** A Contact's name suggestions as tools send them, each recorded under `path` with the records it was observed in. */
export function ownedSuggestions(
  db: ToolDeps['db'],
  owners: SegmentOwners[],
  path: Array<string | number>,
  contactId: string,
): Array<ReturnType<typeof contactNameSuggestions>[number] & { unapproved: true }> {
  return contactNameSuggestions(db, contactId).map((suggestion, i) => {
    owners.push({ path: [...path, i], recordIds: nameSuggestionOwners(db, suggestion) });
    return { ...suggestion, unapproved: true as const };
  });
}

function recognitionFields(
  recognition: ReturnType<typeof contactRecognitionOf> extends Map<string, infer R> ? R | undefined : never,
) {
  return {
    contactStatus: recognition?.status ?? 'unknown',
    nameKnown: recognition?.nameKnown ?? false,
    officialNameSource: recognition?.officialNameSource ?? 'identifier',
    incomplete: recognition?.incomplete ?? true,
  };
}

/** A Contact's details for find_people, and the source cards behind each imported Group name it lists. */
interface ToolDetails {
  details: { relationship?: string; groups?: string[] };
  groupOwners: string[][];
}

/** Each Contact's relationship and groups for find_people (add-contact-management). */
function contactDetailsForTools(db: ToolDeps['db'], ids: readonly string[]): Map<string, ToolDetails> {
  const out = new Map<string, ToolDetails>();
  const groups = groupsOfContacts(db, ids);
  for (const id of ids) {
    const relationship = profileOfContact(db, id)?.relationship;
    const refs = groups.get(id) ?? [];
    const names = refs.map((g) => g.name);
    out.set(id, {
      details: { ...(relationship ? { relationship } : {}), ...(names.length ? { groups: names } : {}) },
      groupOwners: refs.map((g) => (g.origin === 'imported' ? importedGroupCardOwners(db, id, g.id) : [])),
    });
  }
  return out;
}

/** The details as sent, with each imported Group name recorded under `path` with its member cards. */
function ownedDetails(
  owners: SegmentOwners[],
  path: Array<string | number>,
  details: ToolDetails | undefined,
): ToolDetails['details'] {
  details?.groupOwners.forEach((recordIds, j) => {
    if (recordIds.length) owners.push({ path: [...path, j], recordIds });
  });
  return details?.details ?? {};
}

/** The identity a query matched, owned by the cards that list it (a non-card identity stays the Contact's). */
export function ownedMatch<M extends { kind: string; value: string }>(
  db: ToolDeps['db'],
  owners: SegmentOwners[],
  path: Array<string | number>,
  contactId: string,
  matched: M,
): M {
  const cards = cardOwnersOfIdentity(db, contactId, matched.kind, matched.value);
  if (cards.length) owners.push({ path, recordIds: cards });
  return matched;
}

/** An unapproved name a query matched, owned by the records it was observed in. */
export function ownedMatchedName(
  db: ToolDeps['db'],
  owners: SegmentOwners[],
  path: Array<string | number>,
  contactId: string,
  name: string,
): string {
  const records = matchedNameOwners(db, contactNameSuggestions(db, contactId), name);
  if (records.length) owners.push({ path, recordIds: records });
  return name;
}

/** People of a group or relationship listed without a query: A–Z, shaped as the resolver's candidates. */
function peopleCandidates(deps: ToolDeps, ids: readonly string[]): ReturnType<typeof findPeople>['candidates'] {
  if (!ids.length) return [];
  const rows = deps.db
    .prepare(
      `SELECT c.id,c.display_name name,${contactKindSql('c', deps.db)} kind FROM contacts c WHERE c.id IN (${ids.map(() => '?').join(',')})
    ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?`,
    )
    .all(...ids, FIND_PEOPLE_LIMIT) as Array<{ id: string; name: string; kind: 'person' | 'service' }>;
  return rows.map((r) => {
    const detail = findPeopleDetail(deps.db, r.id);
    return {
      contactId: r.id,
      name: r.name,
      kind: r.kind,
      sources: detail.sources,
      identifierCount: detail.identifierCount,
      matched: null,
    };
  });
}

/** Whether the identity a Contact matched through is shared by several Contacts. */
function sharedMatch(db: ToolDeps['db'], matched: { kind: string; value: string }): boolean {
  return (
    (
      db
        .prepare('SELECT count(*) n FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?')
        .get(matched.kind, matched.value) as { n: number }
    ).n > 1
  );
}
