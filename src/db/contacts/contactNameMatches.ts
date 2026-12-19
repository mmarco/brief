/** Read-only card-name review candidates and durable group dismissals. */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type { ContactNameMatch } from '../../shared/web/peopleReview';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { foldTokens } from './contactIdentityNames';
import { currentSourceContactStats } from './contacts';
import { contactHiddenSql } from './contactProfiles';

interface CardRow {
  record_id: string;
  contact_id: string;
  projected_name: string;
  source: string;
  display_name: string;
  created_at: number;
  match_key: string;
  full_key: string;
}
interface IdentityRow {
  contact_id: string;
  identity_kind: string;
  identity_value: string;
  shared: number;
}
const key = (kind: string, value: string): string => `${kind}\u0001${value}`;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const canonicalName = (name: string): string => {
  const tokens = foldTokens(name);
  const forward = tokens.join(' ');
  const reversed = tokens.reverse().join(' ');
  return compare(forward, reversed) <= 0 ? forward : reversed;
};

// A two-token name can match either expanded name without treating two
// different middle names as evidence for each other.
function nameBuckets(cards: CardRow[]): Map<string, CardRow>[] {
  const short = new Map<string, CardRow>();
  const expanded = new Map<string, Map<string, CardRow>>();
  for (const card of cards) {
    if (foldTokens(card.projected_name).length === 2) {
      if (!short.has(card.contact_id)) short.set(card.contact_id, card);
      continue;
    }
    const name = canonicalName(card.projected_name);
    const bucket = expanded.get(name) ?? new Map<string, CardRow>();
    if (!bucket.has(card.contact_id)) bucket.set(card.contact_id, card);
    expanded.set(name, bucket);
  }
  if (!expanded.size) return [short];
  return [...expanded.values()].map((bucket) => new Map([...short, ...bucket]));
}

// A split forbids one pair, not every comparison with either member.
function compatibleGroups(ids: string[], separated: (a: string, b: string) => boolean): string[][] {
  const groups: string[][] = [];
  for (const [index, id] of ids.entries()) {
    const remaining = new Set(ids.slice(0, index).filter((other) => !separated(other, id)));
    const additions: string[][] = [];
    for (const group of groups) {
      if (!group.every((member) => remaining.has(member))) continue;
      for (const member of group) remaining.delete(member);
      group.push(id);
    }
    // Some earlier members may already belong to a group with a blocked pair.
    for (const member of remaining) {
      const group = additions.find((others) => others.every((other) => !separated(other, member)));
      if (group) group.push(member);
      else additions.push([member]);
    }
    for (const group of additions) groups.push([...group, id]);
    if (!groups.some((group) => group.at(-1) === id)) groups.push([id]);
  }
  return groups;
}

export function contactNameMatches(db: Db, only?: string, options: { withCounts?: boolean } = {}): ContactNameMatch[] {
  const cards = db
    .prepare(
      `
    SELECT k.record_id,k.contact_id,k.projected_name,k.match_key,k.full_key,a.source,c.display_name,c.created_at
    FROM contact_card_match_keys k
    JOIN contact_source_cards a ON a.record_id=k.record_id AND a.contact_id=k.contact_id
    JOIN source_records r ON r.id=a.record_id
    JOIN source_connections sc ON sc.account_id=r.account_id
    JOIN contacts c ON c.id=k.contact_id
    WHERE a.source_revision=r.revision AND ${sourceEligibleSql('r', 'sc', 'active', db)}
      AND NOT ${contactHiddenSql('c')}
      ${
        only
          ? 'AND k.match_key IN (SELECT match_key FROM contact_card_match_keys WHERE contact_id=?)'
          : 'AND k.match_key IN (SELECT match_key FROM contact_card_match_keys GROUP BY match_key HAVING COUNT(DISTINCT contact_id)>1)'
      }
    ORDER BY k.match_key,k.record_id
  `,
    )
    .all(...(only ? [only] : [])) as CardRow[];
  if (cards.length < 2) return [];

  const identifiers = new Map<string, string[]>();
  const cardIds = cards.map((card) => card.record_id);
  for (const row of db
    .prepare(
      `
    SELECT card_record_id,kind,normalized_value FROM contact_card_identifiers
    WHERE card_record_id IN (SELECT value FROM json_each(?))
    ORDER BY card_record_id,CASE kind WHEN 'email' THEN 0 ELSE 1 END,ordinal
  `,
    )
    .all(JSON.stringify(cardIds)) as Array<{ card_record_id: string; kind: string; normalized_value: string }>) {
    const list = identifiers.get(row.card_record_id) ?? [];
    list.push(row.normalized_value);
    identifiers.set(row.card_record_id, list);
  }

  const byName = new Map<string, CardRow[]>();
  for (const card of cards) {
    const match = card.match_key;
    const bucket = byName.get(match) ?? [];
    bucket.push(card);
    byName.set(match, bucket);
  }

  // Identity composition is the merge input and the split boundary. A shared
  // identity appears in several holders, but is omitted from the revision and
  // split test because it cannot justify a merge.
  const contactIds = [...new Set(cards.map((card) => card.contact_id))];
  const identityRows = db
    .prepare(
      `
    SELECT h.contact_id,h.identity_kind,h.identity_value,h.shared
    FROM contact_identity_holders h WHERE h.contact_id IN (SELECT value FROM json_each(?))
    ORDER BY h.contact_id,h.identity_kind,h.identity_value
  `,
    )
    .all(JSON.stringify(contactIds)) as IdentityRow[];
  const owned = new Map<string, string[]>();
  for (const row of identityRows) {
    if (row.shared) continue;
    const entries = owned.get(row.contact_id) ?? [];
    entries.push(key(row.identity_kind, row.identity_value));
    owned.set(row.contact_id, entries);
  }
  const decisions = db
    .prepare(
      `
    WITH relevant AS (
      SELECT identity_kind,identity_value FROM contact_identity_holders
      WHERE contact_id IN (SELECT value FROM json_each(?))
    )
    SELECT a_kind,a_value,b_kind,b_value,decision,created_at FROM contact_decisions
    WHERE (a_kind,a_value) IN (SELECT identity_kind,identity_value FROM relevant)
       OR (b_kind,b_value) IN (SELECT identity_kind,identity_value FROM relevant)
    ORDER BY a_kind,a_value,b_kind,b_value
  `,
    )
    .all(JSON.stringify(contactIds)) as Array<{
    a_kind: string;
    a_value: string;
    b_kind: string;
    b_value: string;
    decision: string;
    created_at: number;
  }>;
  const cuts = new Map<string, Set<string>>();
  for (const row of decisions) {
    if (row.decision !== 'split') continue;
    const a = key(row.a_kind, row.a_value);
    const b = key(row.b_kind, row.b_value);
    const aCuts = cuts.get(a) ?? new Set<string>();
    const bCuts = cuts.get(b) ?? new Set<string>();
    aCuts.add(b);
    bCuts.add(a);
    cuts.set(a, aCuts);
    cuts.set(b, bCuts);
  }
  const byContact = new Map<string, Set<string>>();
  for (const [id, nodes] of owned)
    for (const node of nodes) {
      const owners = byContact.get(node) ?? new Set<string>();
      owners.add(id);
      byContact.set(node, owners);
    }
  const separatedContacts = new Set<string>();
  for (const [a, blocked] of cuts)
    for (const b of blocked)
      for (const left of byContact.get(a) ?? [])
        for (const right of byContact.get(b) ?? []) separatedContacts.add([left, right].sort(compare).join('\u0001'));
  const separated = (a: string, b: string): boolean => separatedContacts.has([a, b].sort(compare).join('\u0001'));

  const relevantDecisions = (members: readonly string[]): unknown[] => {
    const nodes = new Set(members.flatMap((id) => owned.get(id) ?? []));
    return decisions.filter(
      (row) => nodes.has(key(row.a_kind, row.a_value)) || nodes.has(key(row.b_kind, row.b_value)),
    );
  };

  const age = new Map(cards.map((row) => [row.contact_id, row.created_at]));
  const best = new Map<string, string>();
  for (const [contactId, nodes] of owned)
    best.set(
      contactId,
      nodes
        .map((node) => `${node.startsWith('card\u0001') ? 0 : node.startsWith('local\u0001') ? 2 : 1}\u0001${node}`)
        .sort(compare)[0] ?? '',
    );
  const order = (a: string, b: string): number =>
    (age.get(a) ?? Number.MAX_SAFE_INTEGER) - (age.get(b) ?? Number.MAX_SAFE_INTEGER) ||
    compare(best.get(a) ?? '', best.get(b) ?? '') ||
    compare(a, b);

  const groups: ContactNameMatch[] = [];
  const seen = new Set<string>();
  const buckets = [...byName.values()].flatMap(nameBuckets);
  const countIds = new Set<string>();
  for (const bucket of buckets) if (bucket.size >= 2) for (const id of bucket.keys()) countIds.add(id);
  const itemCounts =
    options.withCounts === false ? new Map() : currentSourceContactStats(db, Date.now(), [...countIds]);
  for (const bucket of buckets) {
    const ids = [...bucket.keys()].sort(order);
    if (ids.length < 2 || (only && !ids.includes(only))) continue;
    const compatible = separatedContacts.size ? compatibleGroups(ids, separated) : [ids];
    const bounded = compatible.flatMap((members) => {
      if (members.length <= 50) return [members];
      const parts = Math.ceil(members.length / 50);
      const size = Math.ceil(members.length / parts);
      return Array.from({ length: parts }, (_, index) => members.slice(index * size, (index + 1) * size));
    });
    for (const members of bounded) {
      if (members.length < 2 || (only && !members.includes(only))) continue;
      members.sort(order);
      const membership = JSON.stringify(members);
      if (seen.has(membership)) continue;
      seen.add(membership);
      const evidence = members.map((id) => bucket.get(id)!);
      const revision = createHash('sha256')
        .update(
          JSON.stringify(
            members.map((id, index) => ({
              id,
              identities: owned.get(id) ?? [],
              card: evidence[index]!.record_id,
              name: evidence[index]!.projected_name,
            })),
          ) + JSON.stringify(relevantDecisions(members)),
        )
        .digest('hex');
      if (db.prepare('SELECT 1 FROM contact_name_match_dismissals WHERE revision=?').get(revision)) continue;
      const candidates = members.map((id, index) => {
        const card = evidence[index]!;
        const first = evidence[0]!;
        const cardTokens = foldTokens(card.projected_name);
        const firstTokens = foldTokens(first.projected_name);
        const reason =
          index === 0 || card.projected_name === first.projected_name
            ? 'Same card name'
            : cardTokens.length !== firstTokens.length
              ? 'Middle name omitted'
              : cardTokens.join(' ') === firstTokens.join(' ')
                ? 'Same name after case or accent folding'
                : 'Reversed name';
        return {
          contactId: id,
          displayName: card.display_name,
          identifier: identifiers.get(card.record_id)?.[0] ?? card.record_id,
          source:
            card.source === 'slack' ? 'Slack' : card.source === 'apple-contacts' ? 'Apple Contacts' : 'Google Contacts',
          reason,
          itemCount: itemCounts.get(id)?.contentCount ?? 0,
        };
      });
      groups.push({ kind: 'name-match', contactId: members[0]!, revision, candidates });
    }
  }
  return groups.sort((a, b) => order(a.contactId, b.contactId) || compare(a.revision, b.revision));
}

/** The caller owns the transaction and validates the current group first. */
export function dismissContactNameMatch(db: Db, group: ContactNameMatch): void {
  db.prepare('INSERT OR IGNORE INTO contact_name_match_dismissals(revision,dismissed_at) VALUES(?,?)').run(
    group.revision,
    Date.now(),
  );
}
