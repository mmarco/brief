/**
 * Where a search result lives (search-ask-together): the ONE owner of a
 * Content row's second line. Global Search attaches it to each hit in main
 * after the engine answers; Ask's saved copies take it when they freeze.
 *
 * Derived from the stored record (retrievalMetadata, the one metadata owner),
 * the Contact projection's party rows at the record's current revision (the
 * association rule: a party's name is its Contact's) and the user's own
 * addresses (ownAddresses.ts). The sender and chat kind come from
 * contactConversation.ts, the one owner of that rule. Nothing here reads the
 * search index, calls a model or makes a network request, so a Contact split
 * or merge renames rows on the next search with no re-index.
 *
 * gstack-shortcut(dec-search-place-main): global Search runs on main, so this
 * reads up to RAG_K_MAX (50) payloads and their party rows there per search.
 * The registry's slow-handler log (`[ipc] search held the main thread`) is the
 * alarm; moving it into the reader worker is in TODOS.md.
 */
import type { Db } from './index.js';
import type { RetrievalMetadata, RetrievalIdentifier, RetrievalRead } from '../shared/web/sourceRetrieval.js';
import type { ConversationParty, SearchHitPlace } from '../shared/web/types.js';
import { conversationSender, conversationThread } from './contacts/contactConversation.js';
import { RETRIEVAL_REPOSITORIES, retrievalMetadata } from './source/sourceRetrieval.js';
import { documentTitle, indexFields } from './rag/indexer.js';
import { snippet as collapseSnippet } from './rag/search.js';
import { readableMarkdown, type ReadableOptions } from '../shared/web/obsidianMarkdown.js';
import { obsidianVaultName } from './obsidian/obsidian.js';
import { ownAddresses } from './contacts/ownAddresses.js';
import { readAttachmentFacts } from './source/sourceAttachments.js';
import { stmt } from './statements.js';
import type { SourceRecord } from './source/sourceRecords.js';

/** The account a record was imported through, as Settings labels it. */
export interface PlaceAccount {
  accountKey: string;
  label: string | null;
}

/** How many people names a row carries; the rest are only counted. */
export const PLACE_MAX_NAMES = 5;
/** How many first names name an unnamed group. */
export const GROUP_FIRST_NAMES = 3;

/** A party row of the Contact projection, at the record's current revision. */
export interface PartyRow {
  ordinal: number;
  self: number;
  resource: number;
  normalized: string | null;
  contactName: string | null;
  holders?: string | null;
}

/** The first word of a person's name; an address, number or handle stays whole. */
export function firstName(name: string): string {
  const trimmed = name.trim();
  if (/[@+\d]/.test(trimmed.charAt(0)) || trimmed.includes('@')) return trimmed;
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

function identifiersOf(m: RetrievalMetadata): RetrievalIdentifier[] {
  return 'participants' in m ? m.participants : [];
}

/**
 * The record's parties with their best name: the Contact's name, else the
 * name the record observed, else null (callers show the identifier). A party
 * is the user when the source says so, the projection decided so, or its
 * address is one of the user's own.
 */
export function partiesOf(
  m: RetrievalMetadata,
  rows: ReadonlyMap<number, PartyRow>,
  own: ReadonlySet<string>,
): ConversationParty[] {
  return identifiersOf(m).map((party, ordinal) => {
    const row = rows.get(ordinal);
    const address = (row?.normalized ?? party.value).toLowerCase();
    const self = (party.self ?? false) || row?.self === 1 || (party.kind === 'email' && own.has(address));
    const resource = (party.resource ?? false) || row?.resource === 1;
    const holders = row?.holders ? (JSON.parse(row.holders) as Array<{ id: string; name: string }>) : [];
    return {
      role: party.role,
      kind: party.kind,
      value: party.value,
      self,
      resource,
      matchCount: 0,
      matchedHere: false,
      name: self || resource ? null : (row?.contactName ?? party.name),
      ...(self || resource || !holders.length
        ? {}
        : holders.length === 1
          ? { contactId: holders[0]!.id }
          : { shared: { label: null, holders } }),
    };
  });
}

/** The parties other than the user and resources, each once, in the record's order. */
function others(parties: readonly ConversationParty[], own: ReadonlySet<string>): ConversationParty[] {
  const seen = new Set<string>();
  const out: ConversationParty[] = [];
  for (const p of parties) {
    if (p.self || p.resource || seen.has(p.value) || (p.kind === 'email' && own.has(p.value.toLowerCase()))) continue;
    seen.add(p.value);
    out.push(p);
  }
  return out;
}

const nameOf = (p: ConversationParty): string => p.name?.trim() || p.value;

const partyContacts = (p: ConversationParty): Array<{ id: string; displayName: string }> =>
  p.shared?.holders.map((holder) => ({ id: holder.id, displayName: holder.name })) ??
  (p.contactId ? [{ id: p.contactId, displayName: p.name ?? p.value }] : []);

const senderLead = (
  sender: ReturnType<typeof conversationSender>,
  parties: readonly ConversationParty[],
): SearchHitPlace['sender'] => {
  if (sender.kind === 'self') return { self: true, name: '' };
  if (sender.kind === 'none') return null;
  const party = parties.find((candidate) => candidate.role === 'sender' && candidate.value === sender.identity);
  const contacts = party ? partyContacts(party) : [];
  return { self: false, name: sender.name ?? sender.identity ?? '', ...(contacts.length ? { contacts } : {}) };
};

function people(list: readonly string[]): SearchHitPlace['people'] {
  return list.length ? { names: list.slice(0, PLACE_MAX_NAMES), total: list.length } : null;
}
function partyPeople(list: readonly ConversationParty[]): SearchHitPlace['people'] {
  if (!list.length) return null;
  const shown = list.slice(0, PLACE_MAX_NAMES);
  const contacts = shown.map(partyContacts);
  return {
    names: shown.map(nameOf),
    total: list.length,
    ...(contacts.some((group) => group.length) ? { contacts } : {}),
  };
}

const label = (text: string | null | undefined): SearchHitPlace['where'] =>
  text && text.trim() ? { kind: 'label', label: text.trim() } : null;

/** Where one record lives, from its metadata and parties (see the basic-search spec). */
export function placeOf(
  m: RetrievalMetadata,
  parties: readonly ConversationParty[],
  own: ReadonlySet<string>,
  account: PlaceAccount,
  slack: { memberCount: number | null } = { memberCount: null },
): SearchHitPlace {
  switch (m.source) {
    case 'slack': {
      if (m.record === 'profile') return { sender: null, where: null, people: null };
      const sender = conversationSender({ metadata: m }, parties);
      const rest = others(parties, own);
      const lead = senderLead(sender, parties);
      let where: SearchHitPlace['where'];
      if (m.chatKind === 'im')
        where = {
          kind: 'dm',
          with: m.direction === 'outgoing' ? (rest[0] ? nameOf(rest[0]) : m.chatName.trim() || null) : null,
          ...(m.direction === 'outgoing' && rest[0] && partyContacts(rest[0]).length
            ? { contacts: partyContacts(rest[0]) }
            : {}),
        };
      else if (m.chatKind === 'mpim')
        where = {
          kind: 'group',
          name: null,
          firstNames: rest.slice(0, GROUP_FIRST_NAMES).map((p) => firstName(nameOf(p))),
          ...(rest.slice(0, GROUP_FIRST_NAMES).some((p) => partyContacts(p).length)
            ? { contacts: rest.slice(0, GROUP_FIRST_NAMES).map(partyContacts) }
            : {}),
          members: rest.length + 1,
        };
      else {
        // A channel: `#name`, then "› thread" for a reply; its member count when Slack reported it.
        const name = `${m.chatName}${m.threadRole === 'reply' ? ' › thread' : ''}`;
        where = slack.memberCount ? { kind: 'group', name, firstNames: [], members: slack.memberCount } : label(name);
      }
      return { sender: lead, where, people: null };
    }
    case 'imessage':
    case 'whatsapp': {
      const sender = conversationSender({ metadata: m }, parties);
      const thread = conversationThread({ metadata: m }, parties);
      const rest = others(parties, own);
      const where: SearchHitPlace['where'] =
        thread?.kind === 'group'
          ? {
              kind: 'group',
              name: thread.name.trim() || null,
              firstNames: rest.slice(0, GROUP_FIRST_NAMES).map((p) => firstName(nameOf(p))),
              ...(rest.slice(0, GROUP_FIRST_NAMES).some((p) => partyContacts(p).length)
                ? { contacts: rest.slice(0, GROUP_FIRST_NAMES).map(partyContacts) }
                : {}),
              members: thread.memberCount,
            }
          : {
              kind: 'dm',
              with: m.direction === 'outgoing' ? (rest[0] ? nameOf(rest[0]) : thread?.name.trim() || null) : null,
              ...(m.direction === 'outgoing' && rest[0] && partyContacts(rest[0]).length
                ? { contacts: partyContacts(rest[0]) }
                : {}),
            };
      return {
        sender: senderLead(sender, parties),
        where,
        people: null,
      };
    }
    // A Teams record names no parties: its place is its conversation's name.
    case 'teams':
      return {
        sender: m.direction === 'outgoing' ? senderLead(conversationSender({ metadata: m }, parties), parties) : null,
        where: label(m.chatName),
        people: null,
      };
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail': {
      const rest = others(parties, own);
      // Sender first, then the recipients in the record's order.
      const ordered = [...rest.filter((p) => p.role === 'sender'), ...rest.filter((p) => p.role !== 'sender')];
      return {
        sender: null,
        where: label(m.source === 'gmail' ? account.accountKey : (account.label ?? account.accountKey)),
        people: partyPeople(ordered),
      };
    }
    case 'apple-calendar':
    case 'google-calendar':
      return { sender: null, where: label(m.calendar), people: partyPeople(others(parties, own)) };
    case 'apple-notes':
      return { sender: null, where: label(m.folder), people: null };
    case 'obsidian':
      return { sender: null, where: label(m.vault), people: null };
    case 'google-drive': {
      const isOwn = (email: string | undefined): boolean =>
        !!email && (own.has(email.toLowerCase()) || email.toLowerCase() === account.accountKey.toLowerCase());
      const mine = m.ownerEmails.some(isOwn);
      // The mapper keeps names and emails as separate filtered lists, so they
      // pair up only when both are complete; otherwise the addresses name them.
      const others =
        m.ownerNames.length === m.ownerEmails.length
          ? m.ownerNames.filter((name, i) => !isOwn(m.ownerEmails[i]) && name)
          : m.ownerEmails.filter((email) => !isOwn(email));
      return {
        sender: null,
        where: label(m.parentNames[0] || (mine ? 'My Drive' : 'Shared with you')),
        people: people(others),
      };
    }
    case 'apple-contacts':
    case 'google-contacts':
      return { sender: null, where: null, people: null };
  }
}

/** Party rows of many records at their current revisions, keyed by record then ordinal. */
export function partyRows(
  db: Db,
  records: readonly Pick<SourceRecord, 'id' | 'revision'>[],
): Map<string, Map<number, PartyRow>> {
  const out = new Map<string, Map<number, PartyRow>>();
  const read = stmt(
    db,
    `SELECT p.ordinal,p.self,p.resource,p.normalized_value normalized,
      -- One holder names the party; a shared identity (add-contact-management) is named by its label, else its own value.
      (SELECT json_group_array(json_object('id', i.contact_id, 'name', c.display_name))
       FROM contact_identity_holders i JOIN contacts c ON c.id=i.contact_id
       WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value) holders,
      CASE WHEN (SELECT count(*) FROM contact_identity_holders n WHERE n.identity_kind=p.identity_kind AND n.identity_value=p.identity_value)>1
       THEN COALESCE((SELECT l.label FROM contact_share_labels l WHERE l.identity_kind=p.identity_kind AND l.identity_value=p.identity_value),p.value)
       ELSE (SELECT c.display_name FROM contact_identity_holders i JOIN contacts c ON c.id=i.contact_id
        WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value LIMIT 1) END contactName
    FROM source_participant_identifiers p WHERE p.record_id=? AND p.source_revision=? ORDER BY p.ordinal`,
  );
  for (const record of records) {
    const rows = read.all(record.id, record.revision) as PartyRow[];
    out.set(record.id, new Map(rows.map((row) => [row.ordinal, row])));
  }
  return out;
}

/** The user's own addresses, lowercased, for placeOf. */
export function ownAddressSet(db: Db): Set<string> {
  return new Set(ownAddresses(db).map((a) => a.toLowerCase()));
}

/** The account's key and Settings label, for placeOf. */
export function placeAccount(db: Db, accountId: string): PlaceAccount {
  const row = stmt(db, 'SELECT account_key,label FROM source_accounts WHERE id=?').get(accountId) as
    { account_key: string; label: string | null } | undefined;
  return { accountKey: row?.account_key ?? '', label: row?.label ?? null };
}

const collapse = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ');

/** Chat sources: a row leads with the sender, and a message without text shows its files. */
const MESSAGE_SOURCES: ReadonlySet<string> = new Set(['imessage', 'whatsapp', 'slack']);

/** How much of a body a row may fall back to; the rest is never read here. */
export const EXCERPT_BODY_CHARS = 2000;

/**
 * A snippet's Markdown as prose (tighten-manuscript-design): the one grammar's
 * readable form (`readableMarkdown`: a wikilink is its label, emphasis and
 * headings are their words), after the pieces a 300-character cut can leave
 * that no parser reads as syntax: heading marks the index flattened mid-line,
 * and a wikilink cut open at either end. Every pattern is anchored or a single
 * character class, so a long snippet costs one pass.
 */
function readableExcerpt(text: string, options: ReadableOptions): string {
  const uncut = text
    .replace(/(^|\s)#{1,6}(?=\s)/gu, '$1')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)$/u, '$1')
    .replace(/^[^[\]|]*\|([^[\]]*)\]\]/u, '$1')
    .replace(/^([^[\]]*)\]\]/u, '$1');
  // A pair the parser matched is already gone; what is left is a mark the cut
  // left open or closed: one at a word's edge. A mark inside a word
  // (bob__smith@example.com, 2**8) is the text itself and stays.
  return collapse(
    readableMarkdown(uncut, options)
      .replace(/(^|\s)(?:\*\*|__|~~)(?=\S)/gu, '$1')
      .replace(/(?<=\S)(?:\*\*|__|~~)(?=\s|$|[.,;:!?)])/gu, '')
      .replace(/\[\[|\]\]/gu, ''),
  );
}

function withoutTitle(text: string, title: string): string {
  return title && text.toLowerCase().startsWith(title.toLowerCase()) ? text.slice(title.length).trimStart() : text;
}

/**
 * What a row's first line shows after its lead: the engine's snippet is the
 * first 300 characters of the best chunk of the index document (title, body,
 * participants, metadata; src/db/rag/indexer.ts), so a short record's snippet
 * repeats its title and ends in its addresses and labels. This drops a leading
 * copy of the title and cuts at the participants or metadata, reads what is
 * left as prose (a note's `# Title` heading is a second copy of its title), and
 * falls back to the start of the body when nothing is left. Display only: the
 * index, the engine's snippet and Ask's `search` results are unchanged.
 */
export function rowExcerpt(engineSnippet: string, read: RetrievalRead, files: readonly string[] = []): string {
  // A message with no text (a photo, a file) reads as its files' names, never its participants and labels.
  if (MESSAGE_SOURCES.has(read.source) && !read.body.trim() && !read.preview.trim()) return collapse(files.join(', '));
  let text = collapse(engineSnippet).replace(/ …$/u, '');
  const title = collapse(documentTitle(read));
  text = withoutTitle(text, title);
  const fields = indexFields(read);
  for (const tail of [fields.participants, fields.metadata]) {
    const start = collapse(tail).slice(0, 24);
    const at = start ? text.indexOf(start) : -1;
    // Cut the addresses and labels only when something of the record's own text
    // remains; when they are all there is, they are where the words matched.
    if (at > 0) text = text.slice(0, at).trimEnd();
  }
  // Only an Obsidian note reads callouts and highlights; other sources keep those signs as typed.
  const options: ReadableOptions = { obsidian: read.source === 'obsidian' };
  text = withoutTitle(readableExcerpt(text, options), title);
  if (!text)
    text = collapseSnippet(readableMarkdown(read.preview || read.body.slice(0, EXCERPT_BODY_CHARS), options)).replace(
      / …$/u,
      '',
    );
  return text;
}

/**
 * Each hit with where its record lives and, when the hit carries the engine's
 * snippet, a cleaned excerpt for its first line (rowExcerpt). A record that is
 * no longer live or readable, or has moved past the `revision` a hit names,
 * gets `place: null` and keeps its snippet (its row shows source and date
 * only); no hit is dropped, since the engine already checked eligibility.
 */
export function attachPlaces<T extends { recordId: string; accountId: string; snippet?: string; revision?: number }>(
  db: Db,
  hits: readonly T[],
): Array<T & { place: SearchHitPlace | null; excerpt?: string }> {
  if (!hits.length) return [];
  const own = ownAddressSet(db);
  const accounts = new Map<string, PlaceAccount>();
  const records = new Map<string, SourceRecord>();
  const readRecord = stmt(db, 'SELECT * FROM source_records WHERE id=?');
  for (const hit of hits) {
    const record = readRecord.get(hit.recordId) as SourceRecord | undefined;
    if (record?.state === 'live') records.set(hit.recordId, record);
  }
  const rows = partyRows(db, [...records.values()]);
  return hits.map((hit) => {
    const record = records.get(hit.recordId);
    // A hit that names the revision it was read at gets a place only for that revision.
    if (!record || (hit.revision !== undefined && hit.revision !== record.revision)) return { ...hit, place: null };
    try {
      const stored = RETRIEVAL_REPOSITORIES[record.kind].readStored(db, record);
      if (!stored) return { ...hit, place: null };
      const m = retrievalMetadata(
        record,
        stored.payload,
        false,
        record.kind === 'obsidian' ? obsidianVaultName(db, record.account_id) : null,
      );
      // Only what a row needs: the title, metadata and a bounded start of the
      // body. Link trimming over whole bodies stays in the index and Ask tools.
      const read: RetrievalRead = {
        ...stored.normalized,
        body: stored.normalized.body.slice(0, EXCERPT_BODY_CHARS),
        bodyFormat: stored.payload.bodyFormat,
        recordId: record.id,
        accountId: record.account_id,
        source: record.kind,
        revision: record.revision,
        context: stored.payload.context,
        timestamp: stored.payload.timestamp,
        metadata: m,
      };
      let account = accounts.get(record.account_id);
      if (!account) {
        account = placeAccount(db, record.account_id);
        accounts.set(record.account_id, account);
      }
      const slack =
        m.source === 'slack' && m.record === 'message' && m.chatKind !== 'im' && m.chatKind !== 'mpim'
          ? {
              memberCount:
                (
                  stmt(
                    db,
                    'SELECT member_count n FROM slack_conversations c JOIN slack_messages s ON s.account_id=c.account_id AND s.conversation_id=c.conversation_id WHERE s.record_id=?',
                  ).get(record.id) as { n: number | null } | undefined
                )?.n ?? null,
            }
          : undefined;
      const place = placeOf(m, partiesOf(m, rows.get(record.id) ?? new Map(), own), own, account, slack);
      if (typeof hit.snippet !== 'string') return { ...hit, place };
      // File names only for a message with no text: the source-reported facts, never a path.
      const files =
        MESSAGE_SOURCES.has(record.kind) && !read.body.trim() && !read.preview.trim()
          ? readAttachmentFacts(db, record.kind, record.id).attachments.map((a) => a.filename ?? a.kind)
          : [];
      return { ...hit, place, excerpt: rowExcerpt(hit.snippet, read, files) };
    } catch (error) {
      // A record changing under the read (a deletion in progress) keeps its row without a place.
      // The error's name only: a parse error message can quote record text.
      console.warn(
        `[search] place unavailable for a ${record.kind} record (${error instanceof Error ? error.name : 'unknown'})`,
      );
      return { ...hit, place: null };
    }
  });
}

const isString = (v: unknown): v is string => typeof v === 'string';
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every(isString) ? v : undefined);
const profiles = (v: unknown): Array<{ id: string; displayName: string }> | undefined =>
  Array.isArray(v) &&
  v.every((contact) => contact && typeof contact === 'object' && isString(contact.id) && isString(contact.displayName))
    ? v
    : undefined;
const profileGroups = (v: unknown): Array<Array<{ id: string; displayName: string }>> | undefined =>
  Array.isArray(v) && v.every((group) => profiles(group)) ? v : undefined;

/**
 * A place read back from a saved copy's `entry_json`, or undefined when the
 * stored value is missing or malformed (the rail then shows source and date).
 */
export function parsePlace(raw: unknown): SearchHitPlace | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  let sender: SearchHitPlace['sender'] = null;
  if (o['sender'] !== null) {
    const s = o['sender'] as Record<string, unknown> | undefined;
    if (!s || typeof s !== 'object' || typeof s['self'] !== 'boolean' || !isString(s['name'])) return undefined;
    const contacts = s['contacts'] === undefined ? undefined : profiles(s['contacts']);
    if (s['contacts'] !== undefined && !contacts) return undefined;
    sender = { self: s['self'], name: s['name'], ...(contacts ? { contacts } : {}) };
  }
  let where: SearchHitPlace['where'] = null;
  if (o['where'] !== null) {
    const w = o['where'] as Record<string, unknown> | undefined;
    if (!w || typeof w !== 'object') return undefined;
    if (w['kind'] === 'dm' && (w['with'] === null || isString(w['with']))) {
      const contacts = w['contacts'] === undefined ? undefined : profiles(w['contacts']);
      if (w['contacts'] !== undefined && !contacts) return undefined;
      where = { kind: 'dm', with: w['with'] as string | null, ...(contacts ? { contacts } : {}) };
    } else if (
      w['kind'] === 'group' &&
      (w['name'] === null || isString(w['name'])) &&
      strings(w['firstNames']) &&
      Number.isInteger(w['members'])
    ) {
      const contacts = w['contacts'] === undefined ? undefined : profileGroups(w['contacts']);
      if (w['contacts'] !== undefined && (!contacts || contacts.length !== strings(w['firstNames'])?.length))
        return undefined;
      where = {
        kind: 'group',
        name: w['name'] as string | null,
        firstNames: strings(w['firstNames']) ?? [],
        members: w['members'] as number,
        ...(contacts ? { contacts } : {}),
      };
    } else if (w['kind'] === 'label' && isString(w['label'])) where = { kind: 'label', label: w['label'] };
    else return undefined;
  }
  let people: SearchHitPlace['people'] = null;
  if (o['people'] !== null) {
    const p = o['people'] as Record<string, unknown> | undefined;
    const names = p && typeof p === 'object' ? strings(p['names']) : undefined;
    if (!p || !names || !Number.isInteger(p['total'])) return undefined;
    const contacts = p['contacts'] === undefined ? undefined : profileGroups(p['contacts']);
    if (p['contacts'] !== undefined && (!contacts || contacts.length !== names.length)) return undefined;
    people = { names, total: p['total'] as number, ...(contacts ? { contacts } : {}) };
  }
  return { sender, where, people };
}
