/**
 * Who an identity belongs to, when the user says so (add-contact-management,
 * D125): attached to one Contact, moved to it, or shared by several.
 *
 * One stored choice covers all three: `contact_shares` lists the Contacts an
 * identity belongs to, each anchored by an identity of that Contact (its
 * card, another address, or its Brief-local identity), as decisions are, so
 * the choice survives a rebuild. One holder means it belongs only to that
 * Contact; two or more make it shared. The clustering pass reads it: a placed
 * identity is never merge evidence. Detaching an identity Brief matched by its
 * own rules is a split (contactDecisions.ts), as it was before.
 *
 * Everything here ends in one clustering pass (through `settleContactDecision`,
 * so a merge it joins gets its fold), so the caller reads the result. Nothing writes a source table or leaves the device.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { upsertIdentity, markClusterDirty } from './contactIdentities';
import type { IdentityKey } from './contactIdentityNames';
import { looksLikeEmail } from '../../shared/node/identifiers';
import { resolveContactId } from './contactClustering';
import { RULES_PLACED, ensureProfile, insertCreatedContact } from './contactProfiles';
import { settleContactDecision, splitContactIdentity } from './contactDecisions';
import { addToGroup } from './contactGroups';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { toE164 } from '../../shared/node/phone';
import { normalizeIdentifier } from '../../shared/node/identifiers';
import {
  IDENTITY_FILTERS,
  SHARE_LABEL_MAX,
  type IdentityFilter,
  type IdentityListRow,
  type IdentityOrigin,
  type IdentityPlacement,
  type IdentityPreview,
  type NewContactInput,
} from '../../shared/web/contactManagement';
import { decodeIdentityCursor, encodeIdentityCursor } from '../_cursor';

export type PlaceableIdentity = IdentityKey & { kind: 'email' | 'phone' | 'handle' };

export class ContactShareError extends Error {
  constructor(
    readonly code:
      | 'invalid-identity'
      | 'no-holder'
      | 'label-too-long'
      | 'contact-not-found'
      | 'identity-not-held'
      | 'holders-changed',
  ) {
    super(code);
    this.name = 'ContactShareError';
  }
}

/**
 * The identity a typed value stands for, or why it is refused. A phone must be
 * a valid number in the Mac's region (no partial digits); an email must look
 * like one; a handle is kept as written, folded.
 */
export function parseIdentity(
  kind: 'email' | 'phone' | 'handle',
  text: string,
  region: string,
): { identity: PlaceableIdentity | null; error: IdentityPreview['error'] } {
  const raw = text.trim();
  if (!raw) return { identity: null, error: 'empty' };
  if (kind === 'email') {
    if (!looksLikeEmail(raw)) return { identity: null, error: 'invalid-email' };
    return { identity: { kind: 'email', value: normalizeIdentifier('email', raw, region) }, error: null };
  }
  if (kind === 'phone') {
    const e164 = toE164(raw, region);
    return e164
      ? { identity: { kind: 'phone', value: e164 }, error: null }
      : { identity: null, error: 'invalid-phone' };
  }
  const handle = normalizeIdentifier('handle', raw, region);
  return handle ? { identity: { kind: 'handle', value: handle }, error: null } : { identity: null, error: 'empty' };
}

/** The Contacts holding an identity now, by name, with whether each has a known name. */
/**
 * Refuse a choice made from a preview when a named Contact holds the identity
 * that was not named then (a card imported meanwhile names a new holder, or
 * the unnamed one): the user decided without seeing them. `known` is the named
 * holders the preview showed.
 */
function requireKnownHolders(db: Db, identity: IdentityKey, known: readonly string[] | undefined): void {
  if (!known) return;
  const seen = new Set(known.map((id) => resolveContactId(db, id)));
  if (holdersOf(db, identity).some((h) => h.nameKnown && !seen.has(h.id)))
    throw new ContactShareError('holders-changed');
}

/**
 * Refuse a choice made from a row whose holders differ from the identity's holders now (any added or removed).
 * Shown ids are resolved first, so a merge between two shown holders is deliberately not a change.
 */
function requireSameHolders(db: Db, identity: IdentityKey, expected: readonly string[]): void {
  const shown = new Set(expected.map((id) => resolveContactId(db, id)));
  const current = new Set(holdersOf(db, identity).map((h) => h.id));
  if (shown.size !== current.size || [...shown].some((id) => !current.has(id)))
    throw new ContactShareError('holders-changed');
}

export function holdersOf(db: Db, identity: IdentityKey): IdentityPreview['holders'] {
  return (
    stmt(
      db,
      `SELECT c.id,c.display_name name,
   (SELECT CASE WHEN count(*)=0 OR sum(i.display_name IS NOT NULL)>0 THEN 1 ELSE 0 END FROM contact_identities i
     WHERE i.contact_id=c.id AND i.attached_rule<>'shared') name_known
  FROM contact_identity_holders h JOIN contacts c ON c.id=h.contact_id
  WHERE h.identity_kind=? AND h.identity_value=? ORDER BY c.display_name COLLATE NOCASE,c.id`,
    ).all(identity.kind, identity.value) as Array<{ id: string; name: string; name_known: number }>
  ).map((r) => ({ id: r.id, name: r.name, nameKnown: r.name_known === 1 }));
}

/** What Brief holds for a typed identity, for New contact and Attach. A read: nothing is written. */
export function previewIdentity(
  db: Db,
  kind: 'email' | 'phone' | 'handle',
  text: string,
  region: string,
): IdentityPreview {
  const parsed = parseIdentity(kind, text, region);
  if (!parsed.identity) return { identity: null, error: parsed.error, holders: [], records: 0, sources: [] };
  const identity = parsed.identity;
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const stats = stmt(
    db,
    `SELECT count(DISTINCT p.record_id) records,group_concat(DISTINCT r.kind) sources FROM source_participant_identifiers p
  JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision JOIN source_connections c ON c.account_id=r.account_id
  WHERE p.identity_kind=? AND p.identity_value=? AND p.self=0 AND p.resource=0 AND ${eligible}`,
  ).get(identity.kind, identity.value) as { records: number; sources: string | null };
  return {
    identity,
    error: null,
    holders: holdersOf(db, identity),
    records: stats.records,
    sources: stats.sources ? stats.sources.split(',').sort() : [],
  };
}

/**
 * The identity that stands for a holder Contact in a placement: its card,
 * else another of its own identities, else its Brief-local identity (created
 * on the way). Never the identity being placed, nor one the user placed
 * anywhere: the `contact_shares` row is that signal (RULES_PLACED), not
 * `attached_rule`, whose 'user-attach' edge can name the Contact's own
 * address after an attach. The second share-row check is broader on purpose:
 * an identity placed on any Contact (even only another one) never anchors this one.
 */
function holderAnchor(db: Db, contactId: string, placed: IdentityKey, now: number): IdentityKey {
  const row = stmt(
    db,
    `SELECT i.identity_kind,i.identity_value FROM contact_identities i
  WHERE i.contact_id=? AND ${RULES_PLACED}
   AND NOT (i.identity_kind=? AND i.identity_value=?)
   AND NOT EXISTS(SELECT 1 FROM contact_shares s WHERE s.identity_kind=i.identity_kind AND s.identity_value=i.identity_value)
  ORDER BY CASE i.identity_kind WHEN 'card' THEN 0 ELSE 1 END,i.identity_kind,i.identity_value LIMIT 1`,
  ).get(contactId, placed.kind, placed.value) as
    { identity_kind: IdentityKey['kind']; identity_value: string } | undefined;
  return row
    ? { kind: row.identity_kind, value: row.identity_value }
    : { kind: 'local', value: ensureProfile(db, contactId, now) };
}

/** Brief keeps an identity the user typed even before any record carries it, so a later message lands on the right person. */
function ensureIdentity(db: Db, identity: PlaceableIdentity, now: number): void {
  if (
    !stmt(db, 'SELECT 1 FROM contact_identities WHERE identity_kind=? AND identity_value=?').get(
      identity.kind,
      identity.value,
    )
  )
    upsertIdentity(db, identity, { name: null, source: 'none' }, now);
}

function writeHolders(db: Db, identity: PlaceableIdentity, contactIds: readonly string[], now: number): void {
  const ids = [...new Set(contactIds.map((id) => resolveContactId(db, id)))];
  if (!ids.length) throw new ContactShareError('no-holder');
  for (const id of ids)
    if (!stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(id)) throw new ContactShareError('contact-not-found');
  ensureIdentity(db, identity, now);
  stmt(db, 'DELETE FROM contact_shares WHERE identity_kind=? AND identity_value=?').run(identity.kind, identity.value);
  const insert = stmt(db, 'INSERT OR IGNORE INTO contact_shares VALUES(?,?,?,?,?)');
  for (const id of ids) {
    const anchor = holderAnchor(db, id, identity, now);
    insert.run(identity.kind, identity.value, anchor.kind, anchor.value, now);
  }
  if (ids.length < 2)
    stmt(db, 'DELETE FROM contact_share_labels WHERE identity_kind=? AND identity_value=?').run(
      identity.kind,
      identity.value,
    );
  markClusterDirty(db);
}

/** Guarded name-review confirmation calls this inside its own immediate transaction.
 * The cluster owner applies the pending placement after the transaction commits. */
export function moveIdentityForNameReview(db: Db, identity: PlaceableIdentity, targetId: string, now: number): void {
  writeHolders(db, identity, [targetId], now);
}

function writeLabel(db: Db, identity: PlaceableIdentity, label: string | null, now: number): void {
  const text = label?.trim().replace(/\s+/g, ' ') ?? '';
  if (text.length > SHARE_LABEL_MAX) throw new ContactShareError('label-too-long');
  if (!text) {
    stmt(db, 'DELETE FROM contact_share_labels WHERE identity_kind=? AND identity_value=?').run(
      identity.kind,
      identity.value,
    );
    return;
  }
  stmt(
    db,
    `INSERT INTO contact_share_labels VALUES(?,?,?,?) ON CONFLICT(identity_kind,identity_value) DO UPDATE SET label=excluded.label,updated_at=excluded.updated_at`,
  ).run(identity.kind, identity.value, text, now);
}

/**
 * Set exactly which Contacts hold an identity (Change… on the Identities page),
 * and its label. One holder: it belongs only to that Contact. `label`
 * undefined leaves the label as it is; null or empty removes it.
 * `expectedHolders` is the holders the row showed when Change… opened: when
 * given, a holder added or removed since refuses the choice (`holders-changed`)
 * and nothing changes.
 */
export function setIdentityHolders(
  db: Db,
  identity: PlaceableIdentity,
  contactIds: readonly string[],
  label: string | null | undefined,
  now: number,
  expectedHolders?: readonly string[],
): void {
  db.transaction(() => {
    if (expectedHolders) requireSameHolders(db, identity, expectedHolders);
    writeHolders(db, identity, contactIds, now);
    if (label !== undefined && new Set(contactIds).size >= 2) writeLabel(db, identity, label, now);
  }).immediate();
  settleContactDecision(db, now);
}

/** Attach an identity to a Contact: moved there (only this Contact holds it), or shared with those that hold it now. */
export function attachIdentity(
  db: Db,
  requestedId: string,
  identity: PlaceableIdentity,
  placement: IdentityPlacement,
  now: number,
  knownHolders?: readonly string[],
): void {
  let holders: string[] = [];
  db.transaction(() => {
    const contactId = resolveContactId(db, requestedId);
    requireKnownHolders(db, identity, knownHolders);
    const others = holdersOf(db, identity)
      .map((h) => h.id)
      .filter((id) => id !== contactId);
    holders = placement === 'share' ? [contactId, ...others] : [contactId];
  }).immediate();
  setIdentityHolders(db, identity, holders, undefined, now);
}

/**
 * Detach an identity from a Contact.
 * - One the user placed: it leaves this Contact only; with no holder left it
 *   goes back to Brief's own rules.
 * - One shared by Brief (a phone on several cards): it stays with the others.
 * - One Brief matched by its rules: a split, as before.
 */
export function detachIdentity(db: Db, requestedId: string, identity: PlaceableIdentity, now: number): void {
  const contactId = resolveContactId(db, requestedId);
  const holders = holdersOf(db, identity).map((h) => h.id);
  if (!holders.includes(contactId)) throw new ContactShareError('identity-not-held');
  const placed = !!stmt(db, 'SELECT 1 FROM contact_shares WHERE identity_kind=? AND identity_value=?').get(
    identity.kind,
    identity.value,
  );
  const rest = holders.filter((id) => id !== contactId);
  if (placed || rest.length) {
    db.transaction(() => {
      if (rest.length) writeHolders(db, identity, rest, now);
      else {
        stmt(db, 'DELETE FROM contact_shares WHERE identity_kind=? AND identity_value=?').run(
          identity.kind,
          identity.value,
        );
        stmt(db, 'DELETE FROM contact_share_labels WHERE identity_kind=? AND identity_value=?').run(
          identity.kind,
          identity.value,
        );
        markClusterDirty(db);
      }
    }).immediate();
    settleContactDecision(db, now);
    return;
  }
  splitContactIdentity(db, contactId, identity, now);
}

/** Set or clear a shared identity's label. */
export function setShareLabel(db: Db, identity: PlaceableIdentity, label: string | null, now: number): void {
  db.transaction(() => writeLabel(db, identity, label, now)).immediate();
}

/**
 * New contact: the Contact, its relationship and groups, and each identity
 * moved or shared, in one transaction and one clustering pass. Returns the new
 * Contact's id.
 */
export function createContact(db: Db, input: NewContactInput, now: number): string {
  let contactId = '';
  db.transaction(() => {
    ({ contactId } = insertCreatedContact(db, { name: input.name, relationship: input.relationship ?? null }, now));
    for (const groupId of input.groupIds ?? []) addToGroup(db, groupId, contactId, now);
    for (const entry of input.identities ?? []) {
      const identity: PlaceableIdentity = { kind: entry.kind, value: entry.value };
      requireKnownHolders(db, identity, entry.knownHolders);
      const others = entry.placement === 'share' ? holdersOf(db, identity).map((h) => h.id) : [];
      writeHolders(db, identity, [contactId, ...others], now);
    }
  }).immediate();
  settleContactDecision(db, now);
  return resolveContactId(db, contactId);
}

export { IDENTITY_FILTERS };
export type { IdentityFilter, IdentityListRow };

const ROW_IDENTITIES = "i.identity_kind IN ('email','phone','handle')";
/** SQL per tab, over a contact_identities row `i`. */
const IDENTITY_FILTER_SQL: Record<IdentityFilter, string> = {
  all: '1=1',
  shared: "i.attached_rule='shared'",
  attached:
    "i.attached_rule<>'shared' AND EXISTS(SELECT 1 FROM contact_shares s WHERE s.identity_kind=i.identity_kind AND s.identity_value=i.identity_value)",
  // Its one holder has no known name: no identity of that Contact carries one.
  unnamed: `i.attached_rule<>'shared' AND NOT EXISTS(SELECT 1 FROM contact_identities n WHERE n.contact_id=i.contact_id AND n.display_name IS NOT NULL AND n.attached_rule<>'shared')`,
};

/**
 * The Identities page: every address, number and handle Brief holds with all
 * its holders, A–Z by kind then value, 50 rows a page by cursor. Counts per
 * tab come with a first page.
 */
export function listIdentitiesPage(
  db: Db,
  opts: { filter?: IdentityFilter; limit: number; cursor?: string | undefined; counts?: boolean },
): { items: IdentityListRow[]; nextCursor: string | null; counts?: Record<IdentityFilter, number>; updating: boolean } {
  const filter = opts.filter ?? 'all';
  const limit = Math.min(100, Math.max(1, Math.trunc(opts.limit) || 50));
  const after = opts.cursor ? decodeIdentityCursor(opts.cursor, filter) : null;
  const rows = db
    .prepare(
      `SELECT i.identity_kind kind,i.identity_value value FROM contact_identities i
  WHERE ${ROW_IDENTITIES} AND ${IDENTITY_FILTER_SQL[filter]}${after ? ' AND (i.identity_kind>? OR (i.identity_kind=? AND i.identity_value>?))' : ''}
  ORDER BY i.identity_kind,i.identity_value LIMIT ?`,
    )
    .all(...(after ? [after.kind, after.kind, after.value] : []), limit + 1) as Array<{
    kind: 'email' | 'phone' | 'handle';
    value: string;
  }>;
  const page = rows.slice(0, limit);
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const stats = stmt(
    db,
    `SELECT count(DISTINCT p.record_id) records,group_concat(DISTINCT r.kind) sources FROM source_participant_identifiers p
  JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision JOIN source_connections c ON c.account_id=r.account_id
  WHERE p.identity_kind=? AND p.identity_value=? AND p.self=0 AND p.resource=0 AND ${eligible}`,
  );
  const labelOf = stmt(db, 'SELECT label FROM contact_share_labels WHERE identity_kind=? AND identity_value=?');
  const placed = stmt(db, 'SELECT 1 FROM contact_shares WHERE identity_kind=? AND identity_value=?');
  const onCard = stmt(
    db,
    "SELECT 1 FROM contact_identities WHERE identity_kind=? AND identity_value=? AND attached_rule IN ('same-card','shared-email','shared-phone')",
  );
  const items = page.map((row): IdentityListRow => {
    const holders = holdersOf(db, row);
    const counted = stats.get(row.kind, row.value) as { records: number; sources: string | null };
    const origin: IdentityOrigin =
      holders.length > 1
        ? 'shared'
        : placed.get(row.kind, row.value)
          ? 'attached'
          : onCard.get(row.kind, row.value)
            ? 'card'
            : 'matched';
    return {
      ...row,
      label: (labelOf.get(row.kind, row.value) as { label: string } | undefined)?.label ?? null,
      origin,
      sources: counted.sources ? counted.sources.split(',').sort() : [],
      records: counted.records,
      holders,
    };
  });
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? encodeIdentityCursor(filter, last.kind, last.value) : null;
  const updating =
    (stmt(db, 'SELECT dirty FROM contact_cluster_state WHERE id=1').get() as { dirty: number } | undefined)?.dirty ===
    1;
  if (opts.cursor && opts.counts !== true) return { items, nextCursor, updating };
  const counts = Object.fromEntries(
    IDENTITY_FILTERS.map((f) => [
      f,
      (
        db
          .prepare(`SELECT count(*) n FROM contact_identities i WHERE ${ROW_IDENTITIES} AND ${IDENTITY_FILTER_SQL[f]}`)
          .get() as { n: number }
      ).n,
    ]),
  ) as Record<IdentityFilter, number>;
  return { items, nextCursor, counts, updating };
}
