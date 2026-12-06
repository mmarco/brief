/** Shared identity/name matching SQL before any page limit, for Search and Attention rules. */
import type { Db } from '../index';
import { looksLikeEmail, normalizeIdentifier } from '../../shared/node/identifiers';
import { toE164 } from '../../shared/node/phone';
import { escapeLike } from '../../shared/node/escapeSearch';
import { liveIdentitySql } from './contactIdentities';
import { foldTokens, searchKeyFor, type IdentityKey } from './contactIdentityNames';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import {
  CONTACT_STATUS_KNOWN_SQL,
  contactNameIdentifierSql,
  contactRecognitionVerificationBlocked,
} from './contactRecognition';
const PHONE_MIN_DIGITS = 4;
const PHONE_EXACT_DIGITS = 7;
const PHONE_TEXT = /^[+()\-.\s\d]+$/;
export const RESOLVER_MAX_WORDS = 6;
export interface Query {
  kind: 'phone' | 'email' | 'words';
  digits: string;
  exact: { kind: 'email' | 'phone'; value: string } | null;
  words: string[];
}

export function parse(text: string, region: string): Query | null {
  const raw = text.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (PHONE_TEXT.test(raw) && digits.length >= PHONE_MIN_DIGITS) {
    const e164 = digits.length >= PHONE_EXACT_DIGITS ? toE164(raw, region) : null;
    return { kind: 'phone', digits, exact: e164 ? { kind: 'phone', value: e164 } : null, words: [] };
  }
  if (looksLikeEmail(raw)) {
    const value = normalizeIdentifier('email', raw, region);
    // Also the address as one prefix word, for the moment mid-typing when a
    // well-formed address (`ana@work.co`) is nobody's yet.
    if (value) return { kind: 'email', digits: '', exact: { kind: 'email', value }, words: [raw.toLowerCase()] };
  }
  // A word with an `@` is part of an address and matches the whole-address
  // word; anything else folds like the names it is compared with.
  const words = [
    ...new Set(raw.split(/\s+/).flatMap((word) => (word.includes('@') ? [word.toLowerCase()] : foldTokens(word)))),
  ];
  return words.length && words.length <= RESOLVER_MAX_WORDS ? { kind: 'words', digits: '', exact: null, words } : null;
}

const LIVE = liveIdentitySql('i');
const HAS_LIVE_IDENTITY = `EXISTS(SELECT 1 FROM contact_identity_holders i WHERE i.contact_id=c.id AND ${LIVE})`;
const wordLike = (word: string) => `% ${escapeLike(word)}%`;
const identifierKeyRegistered = new WeakSet<Db>();
function identifierKeySql(db: Db): string {
  if (!identifierKeyRegistered.has(db)) {
    db.function('person_identifier_search_key', { deterministic: true }, (kind: string, value: string) =>
      searchKeyFor({ kind: kind as IdentityKey['kind'], value }, null),
    );
    identifierKeyRegistered.add(db);
  }
  return 'person_identifier_search_key(i.identity_kind,i.identity_value)';
}

/** A cached identity label is a name match only while its source still verifies it. Aliases are i and h. */
export function verifiedIdentityNameSql(db: Db): string {
  const currentCardName = contactRecognitionVerificationBlocked(db)
    ? '0'
    : `EXISTS(SELECT 1 FROM contact_source_cards a
      JOIN source_records r ON r.id=a.record_id
      JOIN source_connections sc ON sc.account_id=r.account_id
      WHERE a.contact_id=h.contact_id AND a.source_revision=r.revision
        AND trim(a.projected_name)=trim(i.display_name) AND ${sourceEligibleSql('r', 'sc', 'active', db)}
        AND NOT EXISTS(SELECT 1 FROM contact_card_identifiers ci
          WHERE ci.card_record_id=a.record_id AND ci.source_revision=a.source_revision
            AND ${contactNameIdentifierSql(db, 'a.projected_name', 'ci.normalized_value')}))`;
  const currentUserName = `EXISTS(SELECT 1 FROM contact_profiles lp
    WHERE i.identity_kind='local' AND lp.local_id=i.identity_value AND lp.name=i.display_name)`;
  return `((i.name_source='card' AND ${currentCardName}) OR (i.name_source='user' AND ${currentUserName}))`;
}

/**
 * Stage 1: `(contact_id, tier)` hits as one SQL body plus its parameters, and
 * whether they are the exact holders of a full address or number.
 */
export function hitsSql(db: Db, query: Query): { sql: string; params: unknown[]; exact: boolean } | null {
  if (query.exact) {
    // Every holder of an identity matches it: a shared landline finds each of the people on it (add-contact-management).
    const exact = {
      sql: `SELECT h.contact_id,0 tier FROM contact_identities i JOIN contact_identity_holders h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value WHERE i.identity_kind=? AND i.identity_value=? AND ${LIVE}`,
      params: [query.exact.kind, query.exact.value],
      exact: true,
    };
    // A full address or number matches only its holders; one nobody holds falls
    // back to a prefix (an address) or its digits (a number).
    if (db.prepare(`SELECT 1 FROM (${exact.sql}) LIMIT 1`).get(...exact.params)) return exact;
  }
  if (query.kind === 'phone') {
    return {
      sql: `SELECT h.contact_id,1 tier FROM contact_identities i JOIN contact_identity_holders h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value WHERE i.identity_kind='phone'
    AND (i.search_key LIKE ? ESCAPE '\\' OR (i.search_key IS NULL AND replace(i.identity_value,'+','') LIKE ?)) AND ${LIVE}`,
      params: [`%${query.digits}%`, `%${query.digits}%`],
      exact: false,
    };
  }
  if (!query.words.length) return null;
  // A message can keep the identity live without keeping its former card name verified.
  const verifiedName = verifiedIdentityNameSql(db);
  // Every word on the same Contact, possibly from different identities. A shared
  // identity's own name (a landline's card name) names none of its holders, so
  // words never match through it; its full value and its digits still do.
  const keyed = query.words
    .map(
      () =>
        `SELECT h.contact_id FROM contact_identities i JOIN contact_identity_holders h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value WHERE i.search_key LIKE ? ESCAPE '\\' AND (${verifiedName} OR ${identifierKeySql(db)} LIKE ? ESCAPE '\\') AND i.attached_rule<>'shared' AND ${LIVE}`,
    )
    .join(' INTERSECT ');
  const fallback = `SELECT c.id FROM contacts c WHERE ${query.words.map(() => `c.display_name LIKE ? ESCAPE '\\' COLLATE NOCASE`).join(' AND ')}
   AND EXISTS(SELECT 1 FROM contact_identity_holders nh JOIN contact_identities n ON n.identity_kind=nh.identity_kind AND n.identity_value=nh.identity_value
    WHERE nh.contact_id=c.id AND n.search_key IS NULL) AND ${HAS_LIVE_IDENTITY} AND ${CONTACT_STATUS_KNOWN_SQL(db, 'c')}
   AND EXISTS(SELECT 1 FROM contact_identity_holders h JOIN contact_identities i ON i.identity_kind=h.identity_kind AND i.identity_value=h.identity_value
    WHERE h.contact_id=c.id AND trim(i.display_name)=trim(c.display_name) AND ${verifiedName})`;
  const suggestions = `SELECT DISTINCT h.contact_id,3 tier FROM contact_name_suggestions s
    JOIN contact_identity_holders h ON h.identity_kind=s.identity_kind AND h.identity_value=s.identity_value
    JOIN contact_identities i ON i.identity_kind=h.identity_kind AND i.identity_value=h.identity_value
    WHERE ${query.words.map(() => `(' '||s.name_key) LIKE ? ESCAPE '\\'`).join(' AND ')}
      AND (SELECT count(*) FROM contact_identity_holders hh WHERE hh.identity_kind=s.identity_kind AND hh.identity_value=s.identity_value)=1
      AND NOT EXISTS(SELECT 1 FROM contact_name_dismissals d WHERE d.identity_kind=s.identity_kind AND d.identity_value=s.identity_value AND d.name_key=s.name_key)
      AND EXISTS(SELECT 1 FROM contact_name_suggestion_evidence e
        JOIN source_records r ON r.id=e.record_id AND r.revision=e.revision
        JOIN source_connections c ON c.account_id=e.account_id
        WHERE e.identity_kind=s.identity_kind AND e.identity_value=s.identity_value AND e.name_key=s.name_key
          AND ${sourceEligibleSql('r', 'c', 'active', db)}) AND ${LIVE}`;
  return {
    sql: `SELECT contact_id,1 tier FROM (${keyed}) UNION ALL SELECT id,2 tier FROM (${fallback}) UNION ALL ${suggestions}`,
    params: [
      ...query.words.flatMap((word) => [wordLike(word), wordLike(word)]),
      ...query.words.map((word) => `%${escapeLike(word)}%`),
      ...query.words.map(wordLike),
    ],
    exact: false,
  };
}

export function peopleMatchSql(db: Db, text: string, region: string): { sql: string; params: unknown[] } {
  const query = parse(text, region),
    hits = query ? hitsSql(db, query) : null;
  return hits ?? { sql: 'SELECT id contact_id FROM contacts WHERE 0', params: [] };
}
