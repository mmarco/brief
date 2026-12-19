/**
 * People › Review (restructure-people-three-tabs D8): the queue of decisions about who a sender is. Three sections
 * over existing facts, with no rule of their own for attention:
 *  - Possibly the same person: an Unknown Contact whose current name suggestion is the name of exactly one Known
 *    Contact. The user confirms through the existing name link.
 *  - New senders: an Unknown person, not hidden and with no personal attention choice, with a held incoming Direct
 *    message in the last 30 days, and not in the section above.
 *  - Suggested groups: the pending Group suggestions.
 * Reads only; nothing here starts a model run or a source read.
 */
import type { Db } from '../index';
import type { ContactIdentityKey } from '../../shared/web/contactIdentityKey';
import type { NameSuggestion } from '../../shared/web/contactRecognition';
import {
  REVIEW_WINDOW_MS,
  type PeopleReviewCounts,
  type PeopleReviewItem,
  type PeopleReviewPage,
  type ReviewIdentity,
  type ReviewSection,
} from '../../shared/web/peopleReview';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { attentionParams, attentionPolicy, attentionSql, messageFactsSql, senderLevels } from '../inbox/inboxAttention';
import { INBOX_TABLE, listWhere, visibleInboxAccounts } from '../inbox/inboxMembership';
import { readStateParams } from '../inbox/recordReadState';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { resolveContactId } from './contactClustering';
import { contactKindSql } from './contactEntityKind';
import { contactNameMatches } from './contactNameMatches';
import { listContactGroupSuggestions } from './contactGroupSuggestions';
import { foldTokens } from './contactIdentityNames';
import { contactNameReviewRevision } from './contactNameReviews';
import { contactNameSuggestions } from './contactNameSuggestions';
import { contactHiddenSql } from './contactProfiles';
import { CONTACT_STATUS_KNOWN_SQL, contactRecognitionIncomplete } from './contactRecognition';

const PERSONAL_CHOICE_SQL = (c: string): string =>
  `EXISTS(SELECT 1 FROM contact_identity_holders oh JOIN contact_profiles op ON op.local_id=oh.identity_value
 WHERE oh.contact_id=${c}.id AND oh.identity_kind='local' AND op.attention_override IS NOT NULL)`;

interface SenderFact {
  contactId: string;
  identity: ReviewIdentity;
  identifier: string;
  messageCount: number;
  latest: { recordId: string; source: InboxSource; accountId: string; at: number };
}

/**
 * Unknown people with a held incoming Direct message in the window, newest first. `only` narrows to one Contact and
 * then keeps a Contact that has a personal choice (Review again).
 */
function directSenders(db: Db, now: number, only?: string): SenderFact[] {
  const policy = attentionPolicy(db),
    params = attentionParams(db, now),
    out = new Map<string, SenderFact>(),
    seen = new Set<string>();
  for (const account of visibleInboxAccounts(db)) {
    const { id, source } = account,
      direct = messageFactsSql(source).direct;
    if (!direct) continue;
    const sender = senderLevels(db, [account]),
      sql = attentionSql(db, source, policy, sender.sql);
    const rows = db
      .prepare(
        `SELECT ac.id contactId,m.record_id recordId,m.timestamp at,p.identity_kind kind,p.identity_value value,p.value shown
   FROM ${INBOX_TABLE[source]} m
   JOIN source_participant_identifiers p ON p.record_id=m.record_id AND p.role='sender' AND p.self=0 AND p.resource=0
   JOIN source_records sr ON sr.id=p.record_id AND sr.revision=p.source_revision
   JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value
   JOIN contacts ac ON ac.id=h.contact_id
   WHERE ${listWhere(source, {
     unread: false,
     where: `${sql.candidate} AND ${sql.incoming} AND (${direct}) AND m.timestamp>=@reviewStart AND m.timestamp<=@reviewEnd`,
   })}
    AND p.identity_kind IN ('email','phone','handle')
    AND NOT ${CONTACT_STATUS_KNOWN_SQL(db, 'ac')} AND ${contactKindSql('ac', db)}='person' AND NOT ${contactHiddenSql('ac')}
    ${only ? 'AND ac.id=@reviewOnly' : `AND NOT ${PERSONAL_CHOICE_SQL('ac')}`}`,
      )
      .all({
        ...readStateParams(id),
        ...params,
        ...sender.params,
        reviewStart: now - REVIEW_WINDOW_MS,
        reviewEnd: now,
        ...(only ? { reviewOnly: only } : {}),
      }) as Array<{ contactId: string; recordId: string; at: number; kind: string; value: string; shown: string }>;
    for (const row of rows) {
      // One record counts once for a Contact, whichever of its identities sent it.
      const key = `${row.contactId}\u0000${row.recordId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const held = out.get(row.contactId);
      const latest = { recordId: row.recordId, source, accountId: id, at: row.at };
      if (!held)
        out.set(row.contactId, {
          contactId: row.contactId,
          identity: { kind: row.kind, value: row.value } as ReviewIdentity,
          identifier: row.shown,
          messageCount: 1,
          latest,
        });
      else {
        held.messageCount++;
        if (row.at > held.latest.at || (row.at === held.latest.at && row.recordId < held.latest.recordId)) {
          held.latest = latest;
          held.identity = { kind: row.kind, value: row.value } as ReviewIdentity;
          held.identifier = row.shown;
        }
      }
    }
  }
  return [...out.values()].sort(
    (a, b) => b.latest.at - a.latest.at || (a.contactId < b.contactId ? -1 : a.contactId > b.contactId ? 1 : 0),
  );
}

interface Duplicate {
  contactId: string;
  nameKey: string;
  target: { contactId: string; displayName: string };
}

/**
 * Unknown Contacts whose undismissed suggested name is the name of exactly one Known person. The candidates come from
 * one statement; a suggestion is checked against its current evidence only when the item is returned.
 */
function duplicates(db: Db, only?: string): Duplicate[] {
  const known = new Map<string, Array<{ contactId: string; displayName: string }>>();
  for (const row of db
    .prepare(
      `SELECT c.id,c.display_name FROM contacts c
   WHERE ${CONTACT_STATUS_KNOWN_SQL(db, 'c')} AND ${contactKindSql('c', db)}='person' AND NOT ${contactHiddenSql('c')}`,
    )
    .all() as Array<{ id: string; display_name: string }>) {
    const key = foldTokens(row.display_name).join(' ');
    if (key) known.set(key, [...(known.get(key) ?? []), { contactId: row.id, displayName: row.display_name }]);
  }
  if (!known.size) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT h.contact_id contactId,s.name_key nameKey
   FROM contact_name_suggestions s
   JOIN contact_identity_holders h ON h.identity_kind=s.identity_kind AND h.identity_value=s.identity_value
   JOIN contacts c ON c.id=h.contact_id
   WHERE (SELECT count(*) FROM contact_identity_holders hh
      WHERE hh.identity_kind=s.identity_kind AND hh.identity_value=s.identity_value)=1
    AND NOT EXISTS(SELECT 1 FROM contact_name_dismissals d WHERE d.identity_kind=s.identity_kind
      AND d.identity_value=s.identity_value AND d.name_key=s.name_key)
    AND NOT ${CONTACT_STATUS_KNOWN_SQL(db, 'c')} AND NOT ${contactHiddenSql('c')}
    ${only ? 'AND c.id=?' : ''}
   ORDER BY s.name_key,h.contact_id`,
    )
    .all(...(only ? [only] : [])) as Array<{ contactId: string; nameKey: string }>;
  const out: Duplicate[] = [],
    taken = new Set<string>();
  for (const row of rows) {
    const targets = known.get(row.nameKey);
    if (targets?.length !== 1 || taken.has(row.contactId)) continue;
    // The suggestion must still stand on eligible evidence, as the name review shows it.
    if (!currentSuggestion(db, row.contactId, row.nameKey)) continue;
    taken.add(row.contactId);
    out.push({ contactId: row.contactId, nameKey: row.nameKey, target: targets[0]! });
  }
  return out;
}

function currentSuggestion(db: Db, contactId: string, nameKey: string): NameSuggestion | null {
  return contactNameSuggestions(db, contactId).find((s) => foldTokens(s.name).join(' ') === nameKey) ?? null;
}

function revisionOf(db: Db, contactId: string, identity: ContactIdentityKey): string {
  try {
    return contactNameReviewRevision(db, contactId, identity);
  } catch {
    return '';
  }
}

function senderItem(db: Db, fact: SenderFact, snippet: string, decided: boolean): PeopleReviewItem {
  const suggestions = contactNameSuggestions(db, fact.contactId);
  return {
    kind: 'new-sender',
    contactId: fact.contactId,
    identity: fact.identity,
    identifier: fact.identifier,
    suggestion:
      suggestions.find((s) => s.identity.kind === fact.identity.kind && s.identity.value === fact.identity.value) ??
      suggestions[0] ??
      null,
    revision: revisionOf(db, fact.contactId, fact.identity),
    messageCount: fact.messageCount,
    latest: { ...fact.latest, snippet },
    decided,
  };
}

/** The one-line text of each fact's latest message, read per account for the returned rows only. */
function snippets(db: Db, facts: readonly SenderFact[], now: number): Map<string, string> {
  const byAccount = new Map<string, SenderFact[]>();
  for (const fact of facts)
    byAccount.set(fact.latest.accountId, [...(byAccount.get(fact.latest.accountId) ?? []), fact]);
  const out = new Map<string, string>();
  for (const [accountId, group] of byAccount)
    for (const item of inspectionRowsForIds(
      db,
      group[0]!.latest.source,
      accountId,
      group.map((fact) => fact.latest.recordId),
      now,
    ))
      out.set(item.id, item.title ?? item.preview);
  return out;
}

function duplicateItem(db: Db, duplicate: Duplicate): PeopleReviewItem | null {
  const suggestion = currentSuggestion(db, duplicate.contactId, duplicate.nameKey);
  if (!suggestion) return null;
  return {
    kind: 'same-person',
    contactId: duplicate.contactId,
    identity: suggestion.identity as ReviewIdentity,
    identifier: suggestion.identity.value,
    suggestion,
    revision: revisionOf(db, duplicate.contactId, suggestion.identity),
    target: duplicate.target,
  };
}

export function peopleReviewCounts(db: Db, now: number): PeopleReviewCounts {
  const same = duplicates(db),
    sameIds = new Set(same.map((d) => d.contactId));
  const samePerson = same.length + contactNameMatches(db, undefined, { withCounts: false }).length;
  const newSenders = directSenders(db, now).filter((fact) => !sameIds.has(fact.contactId)).length;
  let suggestedGroups = 0;
  for (let cursor: string | undefined; ;) {
    const page = listContactGroupSuggestions(db, { limit: 50, cursor });
    suggestedGroups += page.items.length;
    if (!page.nextCursor || suggestedGroups >= 500) break;
    cursor = page.nextCursor;
  }
  return {
    newSenders,
    samePerson,
    suggestedGroups,
    total: newSenders + samePerson + suggestedGroups,
    incomplete: contactRecognitionIncomplete(db),
  };
}

export function listPeopleReview(
  db: Db,
  opts: { section: ReviewSection; limit: number; cursor?: string; now: number },
): PeopleReviewPage {
  const limit = Number.isSafeInteger(opts.limit) ? Math.min(50, Math.max(1, opts.limit)) : 50;
  if (opts.section === 'suggested-groups') {
    const page = listContactGroupSuggestions(db, { limit, cursor: opts.cursor });
    return {
      items: page.items.map((s) => ({
        kind: 'suggested-group',
        suggestionId: s.id,
        name: s.name,
        memberCount: s.memberCount,
      })),
      nextCursor: page.nextCursor,
    };
  }
  let offset = 0;
  if (opts.cursor !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.cursor);
    } catch {
      throw Error('invalid-review-cursor');
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      parsed[0] !== opts.section ||
      !Number.isSafeInteger(parsed[1]) ||
      (parsed[1] as number) < 0
    )
      throw Error('invalid-review-cursor');
    offset = parsed[1] as number;
  }
  const same = duplicates(db);
  let items: PeopleReviewItem[], total: number;
  if (opts.section === 'same-person') {
    const matches = contactNameMatches(db);
    total = same.length + matches.length;
    items = same
      .slice(offset, offset + limit)
      .map((duplicate) => duplicateItem(db, duplicate))
      .filter((item): item is PeopleReviewItem => item !== null);
    if (offset + limit > same.length)
      items.push(...matches.slice(Math.max(0, offset - same.length), offset + limit - same.length));
  } else {
    const sameIds = new Set(same.map((d) => d.contactId));
    const facts = directSenders(db, opts.now).filter((fact) => !sameIds.has(fact.contactId));
    total = facts.length;
    const page = facts.slice(offset, offset + limit),
      text = snippets(db, page, opts.now);
    items = page.map((fact) => senderItem(db, fact, text.get(fact.latest.recordId) ?? '', false));
  }
  return { items, nextCursor: offset + limit < total ? JSON.stringify([opts.section, offset + limit]) : null };
}

/** One item by reference, for Review again and for reloading a card. Null when it is gone or was merged away. */
export function peopleReviewItem(
  db: Db,
  ref: { kind: 'contact' | 'suggestion' | 'name-match'; id: string },
  now: number,
): PeopleReviewItem | null {
  if (ref.kind === 'name-match') return contactNameMatches(db, ref.id)[0] ?? null;
  if (ref.kind === 'suggestion') {
    for (let cursor: string | undefined, read = 0; read < 500;) {
      const page = listContactGroupSuggestions(db, { limit: 50, cursor });
      const found = page.items.find((s) => s.id === ref.id);
      if (found)
        return { kind: 'suggested-group', suggestionId: found.id, name: found.name, memberCount: found.memberCount };
      read += page.items.length;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return null;
  }
  if (resolveContactId(db, ref.id) !== ref.id) return null;
  const row = db
    .prepare(
      `SELECT ${CONTACT_STATUS_KNOWN_SQL(db, 'c')} known,${PERSONAL_CHOICE_SQL('c')} decided FROM contacts c WHERE c.id=?`,
    )
    .get(ref.id) as { known: number; decided: number } | undefined;
  if (!row || row.known) return null;
  const duplicate = duplicates(db, ref.id)[0];
  if (duplicate) {
    const item = duplicateItem(db, duplicate);
    if (item) return item;
  }
  const fact = directSenders(db, now, ref.id)[0];
  if (fact) return senderItem(db, fact, snippets(db, [fact], now).get(fact.latest.recordId) ?? '', !!row.decided);
  // No Direct message in the window: the card still opens on the Contact's first address, number or handle.
  const identity = db
    .prepare(
      `SELECT identity_kind kind,identity_value value FROM contact_identity_holders
   WHERE contact_id=? AND identity_kind IN ('email','phone','handle') ORDER BY identity_kind,identity_value LIMIT 1`,
    )
    .get(ref.id) as ReviewIdentity | undefined;
  if (!identity) return null;
  const suggestions = contactNameSuggestions(db, ref.id);
  return {
    kind: 'new-sender',
    contactId: ref.id,
    identity,
    identifier: identity.value,
    suggestion: suggestions[0] ?? null,
    revision: revisionOf(db, ref.id, identity),
    messageCount: 0,
    latest: null,
    decided: !!row.decided,
  };
}
