/** Derived card-name keys. The clustering pass owns their refresh. */
import type { Db } from '../index';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { foldTokens, nameKeyFor } from './contactIdentityNames';

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function matchKey(name: string, identifiers: readonly string[]): string | null {
  if (!nameKeyFor(name, identifiers)) return null;
  const tokens = foldTokens(name);
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (!first || !last || first === last) return null;
  return [first, last].sort(compare).join('\u0001');
}

export function refreshContactNameMatchKeys(db: Db): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_card_match_keys'").get()) return;
  const identifiers = new Map<string, string[]>();
  for (const row of db
    .prepare(
      `
    SELECT card_record_id,normalized_value FROM contact_card_identifiers
    ORDER BY card_record_id,ordinal
  `,
    )
    .all() as Array<{ card_record_id: string; normalized_value: string }>) {
    const values = identifiers.get(row.card_record_id) ?? [];
    values.push(row.normalized_value);
    identifiers.set(row.card_record_id, values);
  }
  const cards = db
    .prepare(
      `
    SELECT a.record_id,a.contact_id,a.projected_name FROM contact_source_cards a
    JOIN source_records r ON r.id=a.record_id
    JOIN source_connections sc ON sc.account_id=r.account_id
    JOIN contact_identities ci ON ci.identity_kind='card' AND ci.identity_value=a.record_id
    WHERE a.source_revision=r.revision AND ci.entity_kind='person'
      AND ${sourceEligibleSql('r', 'sc', 'active', db)}
  `,
    )
    .all() as Array<{ record_id: string; contact_id: string; projected_name: string }>;
  db.prepare('DELETE FROM contact_card_match_keys').run();
  const insert = db.prepare(
    'INSERT INTO contact_card_match_keys(record_id,contact_id,match_key,full_key,projected_name) VALUES(?,?,?,?,?)',
  );
  for (const card of cards) {
    const values = identifiers.get(card.record_id) ?? [];
    const full = nameKeyFor(card.projected_name, values);
    const match = matchKey(card.projected_name, values);
    if (full && match) insert.run(card.record_id, card.contact_id, match, full, card.projected_name);
  }
}
