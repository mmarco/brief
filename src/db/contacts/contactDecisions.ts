/**
 * The user's own decisions about who is who (canonical-contact-dedup).
 *
 * A split records "these two are not the same person" between the identity
 * being removed and every identity it was grouped with, so no later evidence —
 * a new shared phone, a new message carrying the same name — quietly puts them
 * back together. A manual merge records the opposite and needs no supporting
 * evidence at all. Both outrank every automatic rule and survive a rebuild,
 * because they are the only rows here that are not derived.
 *
 * Each decision is two steps (refactoring-roadmap-2026-10 D8): `record…`
 * commits the decision row and marks clustering owed, and
 * `settleContactDecision` runs the clustering pass it needs. The window's
 * handlers record on main and leave the pass to the backfill worker, which
 * owns Contact projection; `splitContactIdentity`, `mergeContacts` and
 * `undoContactDecision` do both in one call, for callers that want the result
 * at once.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { contactEvidenceEdges, mergeSurvivor, resolveContactId } from './contactClustering';
import { hasContactManagement, markClusterDirty } from './contactIdentities';
import { localIdsOfContact, reanchorProfiles } from './contactProfiles';
import { holderOf, ordered, settleContactDecision, type ContactDecisionWork } from './contactSettle';
import type { IdentityKey } from './contactIdentityNames';
import { digest } from './contactRevisions';
import { getContact } from './contacts';

import type {
  ContactDecision,
  ContactDecisionPair,
  ContactDecisionVersion,
  ContactIdentityKey,
} from '../../shared/web/contactComposition';
import type { ContactMergePreview, ContactMergeSide } from '../../shared/web/types/contacts';
export type { ContactDecision, ContactDecisionPair, ContactDecisionVersion, ContactDecisionWork };
export { settleContactDecision };

function writeDecision(db: Db, a: IdentityKey, b: IdentityKey, decision: 'merge' | 'split', now: number): void {
  const [first, second] = ordered(a, b);
  if (first.kind === second.kind && first.value === second.value) return;
  db.prepare(
    `INSERT INTO contact_decisions VALUES(?,?,?,?,?,?)
  ON CONFLICT(a_kind,a_value,b_kind,b_value) DO UPDATE SET decision=excluded.decision,created_at=excluded.created_at`,
  ).run(first.kind, first.value, second.kind, second.value, decision, now);
}
const samePair = (x: [IdentityKey, IdentityKey], y: [IdentityKey, IdentityKey]): boolean =>
  x[0].kind === y[0].kind && x[0].value === y[0].value && x[1].kind === y[1].kind && x[1].value === y[1].value;
/**
 * The time one decision is stamped with: `now`, or later than every row it replaces on these pairs, so a
 * decision made again on a pair, even within one millisecond, is always a new version (an Undo naming the
 * old one is refused). Every row one decision writes shares it: a split's cuts are one correction
 * (`listContactDecisions`).
 */
function decisionTime(db: Db, pairs: ReadonlyArray<[IdentityKey, IdentityKey]>, now: number): number {
  let time = now;
  for (const [a, b] of pairs) {
    const [first, second] = ordered(a, b);
    const row = stmt(
      db,
      'SELECT created_at FROM contact_decisions WHERE a_kind=? AND a_value=? AND b_kind=? AND b_value=?',
    ).get(first.kind, first.value, second.kind, second.value) as { created_at: number } | undefined;
    if (row && row.created_at >= time) time = row.created_at + 1;
  }
  return time;
}
function dropDecision(db: Db, a: IdentityKey, b: IdentityKey): void {
  const [first, second] = ordered(a, b);
  db.prepare('DELETE FROM contact_decisions WHERE a_kind=? AND a_value=? AND b_kind=? AND b_value=?').run(
    first.kind,
    first.value,
    second.kind,
    second.value,
  );
}
/**
 * The identities a decision about this Contact is made over: not Brief's own
 * local identity (the user's details follow the Contact, D123) and not a
 * shared identity (never evidence, so never on either side of a cut).
 */
function identitiesOf(db: Db, contactId: string): IdentityKey[] {
  return db
    .prepare<[string], { identity_kind: string; identity_value: string }>(
      `SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=? AND identity_kind<>'local' AND attached_rule<>'shared'
   ORDER BY identity_kind,identity_value`,
    )
    .all(contactId)
    .map((r) => ({ kind: r.identity_kind as IdentityKey['kind'], value: r.identity_value }));
}
/** The identity that stands for a Contact in a decision: its card, else its first, else (a Contact the user created) its local identity. */
function anchor(db: Db, contactId: string): IdentityKey | null {
  const row = db
    .prepare<[string], { identity_kind: string; identity_value: string }>(
      `SELECT identity_kind,identity_value FROM contact_identities
  WHERE contact_id=? AND attached_rule<>'shared'
   ${
     hasContactManagement(db)
       ? `AND NOT EXISTS(SELECT 1 FROM contact_shares s
     WHERE s.identity_kind=contact_identities.identity_kind AND s.identity_value=contact_identities.identity_value)`
       : ''
   }
  ORDER BY CASE identity_kind WHEN 'card' THEN 0 WHEN 'local' THEN 2 ELSE 1 END,identity_kind,identity_value LIMIT 1`,
    )
    .get(contactId);
  return row ? { kind: row.identity_kind as IdentityKey['kind'], value: row.identity_value } : null;
}

export class ContactDecisionError extends Error {}

/**
 * Which identities leave with `identity`.
 *
 * An identity that is only held here through the one being removed goes with
 * it — take a card out of a household and its own address goes too — while
 * everything still connected without it stays. The staying side is the piece
 * holding the Contact's anchor, or the largest piece when the anchor is the
 * identity being removed.
 */
function leavingWith(db: Db, contactId: string, identity: IdentityKey, members: readonly IdentityKey[]): IdentityKey[] {
  const id = (k: IdentityKey): string => `${k.kind} ${k.value}`;
  const removed = id(identity);
  const rest = members.filter((m) => id(m) !== removed);
  const adjacency = new Map<string, string[]>(rest.map((m) => [id(m), []]));
  for (const edge of contactEvidenceEdges(db, contactId)) {
    const a = id(edge.a),
      b = id(edge.b);
    if (a === removed || b === removed || !adjacency.has(a) || !adjacency.has(b)) continue;
    adjacency.get(a)!.push(b);
    adjacency.get(b)!.push(a);
  }
  const seen = new Set<string>(),
    pieces: string[][] = [];
  for (const member of rest.map(id)) {
    if (seen.has(member)) continue;
    const piece: string[] = [],
      queue = [member];
    seen.add(member);
    while (queue.length) {
      const node = queue.pop()!;
      piece.push(node);
      for (const next of adjacency.get(node) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    }
    pieces.push(piece.sort());
  }
  const anchorKey = anchor(db, contactId);
  const staying =
    (anchorKey && id(anchorKey) !== removed ? pieces.find((p) => p.includes(id(anchorKey))) : undefined) ??
    pieces.slice().sort((a, b) => b.length - a.length || (a[0]! < b[0]! ? -1 : 1))[0];
  const stays = new Set(staying ?? []);
  return [identity, ...rest.filter((m) => !stays.has(id(m)))];
}

/**
 * Record taking `identity` out of `contactId`: it and everything held here
 * only through it are cut from the rest, and stay out. Commits the decision
 * and marks clustering owed; the pass is `settleContactDecision`.
 *
 * `contactId` is resolved under the write lock, so a page opened before a merge
 * splits the Contact that holds its identities now (complete-uat-ws04-contacts-groups
 * 3.8). Refused, with nothing written, as `identity-not-in-contact` when that
 * Contact no longer holds `identity`, `contact-has-one-identity` when it is its
 * only one, and `nothing-would-remain` when everything would leave with it.
 */
export function recordContactSplit(
  db: Db,
  requestedId: string,
  identity: IdentityKey,
  now: number,
): ContactDecisionWork {
  let leftWith: IdentityKey[] = [identity];
  db.transaction(() => {
    const contactId = resolveContactId(db, requestedId);
    const members = identitiesOf(db, contactId);
    const holds = members.some((m) => m.kind === identity.kind && m.value === identity.value);
    if (!holds) throw new ContactDecisionError('identity-not-in-contact');
    if (members.length < 2) throw new ContactDecisionError('contact-has-one-identity');
    const leaving = leavingWith(db, contactId, identity, members);
    leftWith = leaving;
    const leavingKeys = new Set(leaving.map((m) => `${m.kind} ${m.value}`));
    const staying = members.filter((m) => !leavingKeys.has(`${m.kind} ${m.value}`));
    if (staying.length === 0) throw new ContactDecisionError('nothing-would-remain');
    // The user's details stay with the Contact that keeps its id (D123).
    if (hasContactManagement(db)) reanchorProfiles(db, contactId, leaving, staying);
    // Every pair across the cut, so no later evidence of any kind rejoins them. A split
    // contradicts an earlier manual merge between the same two, so the upsert replaces it:
    // the newer decision is the one the user means. All the cuts share one time.
    const cuts = leaving.flatMap((one) => staying.map((other): [IdentityKey, IdentityKey] => [one, other]));
    const time = decisionTime(db, cuts, now);
    for (const [one, other] of cuts) writeDecision(db, one, other, 'split', time);
    markClusterDirty(db);
  }).immediate();
  // The Contact the user is looking at keeps its id; what they took out is new.
  return { demote: leftWith };
}

/**
 * Take `identity` out of `contactId` and regroup at once. Returns the Contact
 * the identity now belongs to.
 */
export function splitContactIdentity(db: Db, contactId: string, identity: IdentityKey, now: number): string {
  settleContactDecision(db, now, recordContactSplit(db, contactId, identity, now));
  return holderOf(db, identity) ?? contactId;
}

/**
 * Record merging two Contacts by hand, as the merge confirmation showed them
 * (`expected`, the digest of `previewContactMerge`). Commits the decision and
 * marks clustering owed; the pass, and the fold of the user's details when both
 * had some, is `settleContactDecision`.
 *
 * Everything is read inside the write's transaction (D3): both IDs are
 * resolved, the same Contact is refused as `merge-same`, and a Contact merged
 * away, deleted, split, reset, or one that gained or lost an identity since the
 * preview is refused as `merge-changed`, with nothing written.
 */
export function recordContactMerge(
  db: Db,
  leftId: string,
  rightId: string,
  expected: string,
  now: number,
): ContactDecisionWork {
  return db
    .transaction((): ContactDecisionWork => {
      let state: ReturnType<typeof mergeState>;
      try {
        state = mergeState(db, leftId, rightId);
      } catch (err) {
        // A Contact gone since the preview is a change to what the confirmation showed.
        if (err instanceof ContactDecisionError && err.message === 'contact-not-found')
          throw new ContactDecisionError('merge-changed');
        throw err;
      }
      if (state.digest !== expected) throw new ContactDecisionError('merge-changed');
      const { left, right } = state;
      const a = anchor(db, left),
        b = anchor(db, right);
      if (!a || !b) throw new ContactDecisionError('contact-has-no-identity');
      // Both had the user's details: the survivor's win, its empty fields take the other's, groups combine.
      const details = hasContactManagement(db)
        ? { left: localIdsOfContact(db, left), right: localIdsOfContact(db, right) }
        : null;
      // Any split between these two sets contradicts the merge the user just asked
      // for, so it goes; otherwise the cut would silently block the merge.
      // The anchors' own pair is replaced by the upsert, stamped after what it replaces.
      const anchors = ordered(a, b);
      const time = decisionTime(db, [anchors], now);
      for (const one of identitiesOf(db, left))
        for (const other of identitiesOf(db, right))
          if (!samePair(ordered(one, other), anchors)) dropDecision(db, one, other);
      writeDecision(db, a, b, 'merge', time);
      markClusterDirty(db);
      return details && details.left.length && details.right.length
        ? { fold: { left, right, anchor: a, otherAnchor: b, leftDetails: details.left, rightDetails: details.right } }
        : {};
    })
    .immediate();
}

/** What a merge confirmation stands for: both resolved IDs, each identity set and the survivor (D3). */
function mergeState(
  db: Db,
  leftId: string,
  rightId: string,
): { left: string; right: string; leftRevision: string; rightRevision: string; survivorId: string; digest: string } {
  const left = resolveContactId(db, leftId),
    right = resolveContactId(db, rightId);
  if (left === right) throw new ContactDecisionError('merge-same');
  const exists = (id: string): boolean => stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(id) !== undefined;
  if (!exists(left) || !exists(right)) throw new ContactDecisionError('contact-not-found');
  // Every identity it holds, shared ones included; a profile older than Contact management (066) has no shares.
  const held = (id: string): unknown[] =>
    hasContactManagement(db)
      ? stmt(
          db,
          `SELECT identity_kind,identity_value,shared FROM contact_identity_holders WHERE contact_id=?
            ORDER BY identity_kind,identity_value,shared`,
        ).all(id)
      : stmt(
          db,
          'SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=? ORDER BY identity_kind,identity_value',
        ).all(id);
  // One side as the confirmation shows it: its resolved ID and its identities. The window names the side whose revision moved.
  const leftRevision = digest({ id: left, identities: held(left) }),
    rightRevision = digest({ id: right, identities: held(right) });
  const survivorId = mergeSurvivor(db, left, right);
  return {
    left,
    right,
    leftRevision,
    rightRevision,
    survivorId,
    digest: digest({ leftRevision, rightRevision, survivorId }),
  };
}

/**
 * Merge with…'s confirmation (complete-uat-ws04-contacts-groups D5): both Contacts with their counts,
 * the Contact that keeps its ID and details, each side's revision and the digest `recordContactMerge`
 * checks, all read in one snapshot. Refuses `merge-same` when both IDs are one Contact already,
 * `contact-not-found` when one is gone.
 */
export function previewContactMerge(db: Db, leftId: string, rightId: string): ContactMergePreview {
  return db.transaction((): ContactMergePreview => {
    const state = mergeState(db, leftId, rightId);
    const side = (id: string, revision: string): ContactMergeSide => {
      const contact = getContact(db, id);
      if (!contact) throw new ContactDecisionError('contact-not-found');
      return {
        id,
        displayName: contact.displayName,
        identityCount: contact.identityCount ?? 0,
        itemCount: contact.contentCount,
        revision,
      };
    };
    return {
      left: side(state.left, state.leftRevision),
      right: side(state.right, state.rightRevision),
      survivorId: state.survivorId,
      digest: state.digest,
    };
  })();
}

/** Merge two Contacts by hand and regroup at once. Returns the surviving Contact. */
export function mergeContacts(db: Db, leftId: string, rightId: string, now: number, expected?: string): string {
  const left = resolveContactId(db, leftId),
    right = resolveContactId(db, rightId);
  if (left === right) return left;
  const a = anchor(db, left);
  // Without a confirmation's digest (tests, callers that want the result at once) the current state is the one meant.
  const digestNow = expected ?? mergeState(db, left, right).digest;
  settleContactDecision(db, now, recordContactMerge(db, left, right, digestNow, now));
  return (a && holderOf(db, a)) ?? left;
}

/** A listed correction as Undo names it; its rows may name any identity kind (the page lists none of Brief's local ones). */
export type UndoVersion = Omit<ContactDecisionVersion, 'pairs'> & {
  pairs: ReadonlyArray<{ a: IdentityKey; b: IdentityKey }>;
};

/**
 * Record forgetting one correction, the version a page listed (`expected`: its kind, its time and every
 * row it stands for; a split is all of its cuts); the automatic rules apply to those identities again once
 * settled. The rule: every listed row must still stand with that kind and that time, and all of them go in
 * one statement. Otherwise (already undone, or any row replaced by a newer decision about the same two
 * identities: a split after the merge, a decision made again) it is refused as `decision-changed` with
 * nothing written, so a stale Undo never removes a newer decision (design D3).
 */
export function recordContactUndo(db: Db, expected: UndoVersion): ContactDecisionWork {
  const rows = new Map<string, [string, string, string, string]>();
  for (const pair of expected.pairs) {
    const [first, second] = ordered(pair.a, pair.b);
    const row: [string, string, string, string] = [first.kind, first.value, second.kind, second.value];
    rows.set(JSON.stringify(row), row);
  }
  db.transaction(() => {
    const dropped = stmt(
      db,
      `DELETE FROM contact_decisions WHERE decision=? AND created_at=? AND EXISTS(SELECT 1 FROM json_each(?) j
        WHERE json_extract(j.value,'$[0]')=a_kind AND json_extract(j.value,'$[1]')=a_value
          AND json_extract(j.value,'$[2]')=b_kind AND json_extract(j.value,'$[3]')=b_value)`,
    ).run(expected.decision, expected.decidedAt, JSON.stringify([...rows.values()]));
    // All or nothing: a row missing or changed throws, and the transaction puts back what was deleted.
    if (rows.size === 0 || dropped.changes !== rows.size) throw new ContactDecisionError('decision-changed');
    markClusterDirty(db);
  }).immediate();
  return {};
}

/** Forget one correction, the version listed, and regroup at once. */
export function undoContactDecision(db: Db, expected: UndoVersion, now: number): void {
  settleContactDecision(db, now, recordContactUndo(db, expected));
}

interface DecisionRow {
  a_kind: string;
  a_value: string;
  b_kind: string;
  b_value: string;
  decision: 'merge' | 'split';
  created_at: number;
}
const identityId = (kind: string, value: string): string => `${kind}\u0000${value}`;
const rowId = (r: DecisionRow): string => `${identityId(r.a_kind, r.a_value)}\u0001${identityId(r.b_kind, r.b_value)}`;

/**
 * The rows of the split `row` belongs to: every cut stamped with its time and connected to it through the
 * identities they name (recordContactSplit writes leaving × staying, all at one time).
 */
function splitEvent(db: Db, row: DecisionRow): DecisionRow[] {
  const sameTime = stmt(
    db,
    `SELECT * FROM contact_decisions WHERE decision='split' AND created_at=? AND a_kind<>'local' AND b_kind<>'local'
      ORDER BY a_kind,a_value,b_kind,b_value`,
  ).all(row.created_at) as DecisionRow[];
  const reached = new Set([identityId(row.a_kind, row.a_value), identityId(row.b_kind, row.b_value)]);
  const event = new Map<string, DecisionRow>([[rowId(row), row]]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of sameTime) {
      if (event.has(rowId(r))) continue;
      const a = identityId(r.a_kind, r.a_value),
        b = identityId(r.b_kind, r.b_value);
      if (!reached.has(a) && !reached.has(b)) continue;
      event.set(rowId(r), r);
      reached.add(a);
      reached.add(b);
      grew = true;
    }
  }
  return [...event.values()];
}

/** One correction from its rows: the two sides of the cut (or the merge), this Contact's side first. */
function correctionOf(rows: readonly DecisionRow[], held: ReadonlySet<string>): ContactDecision {
  const keyOf = (kind: string, value: string): ContactIdentityKey => ({
    kind: kind as ContactIdentityKey['kind'],
    value,
  });
  const side = new Map<string, 0 | 1>();
  const keys = new Map<string, ContactIdentityKey>();
  const first = rows[0]!;
  side.set(identityId(first.a_kind, first.a_value), 0);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows) {
      const a = identityId(r.a_kind, r.a_value),
        b = identityId(r.b_kind, r.b_value);
      keys.set(a, keyOf(r.a_kind, r.a_value));
      keys.set(b, keyOf(r.b_kind, r.b_value));
      const sa = side.get(a),
        sb = side.get(b);
      if (sa !== undefined && sb === undefined) side.set(b, sa === 0 ? 1 : 0);
      else if (sb !== undefined && sa === undefined) side.set(a, sb === 0 ? 1 : 0);
      else continue;
      grew = true;
    }
  }
  const sides: [ContactIdentityKey[], ContactIdentityKey[]] = [[], []];
  for (const [id, key] of [...keys].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
    sides[side.get(id) ?? 1].push(key);
  const mine = (keys: readonly ContactIdentityKey[]): boolean =>
    keys.some((k) => held.has(identityId(k.kind, k.value)));
  const [a, b] = !mine(sides[0]) && mine(sides[1]) ? [sides[1], sides[0]] : sides;
  const pairs: ContactDecisionPair[] = rows
    .slice()
    .sort((x, y) => (rowId(x) < rowId(y) ? -1 : rowId(x) > rowId(y) ? 1 : 0))
    .map((r) => ({ a: keyOf(r.a_kind, r.a_value), b: keyOf(r.b_kind, r.b_value) }));
  return { decision: first.decision, decidedAt: first.created_at, a, b, pairs };
}

/**
 * Every correction that touches one of this Contact's identities, newest first. A merge is one row; a
 * split is listed once, with every cut it wrote, so one Undo gives the identity back to the automatic rules.
 */
export function listContactDecisions(db: Db, contactId: string): ContactDecision[] {
  const touching = stmt(
    db,
    `
  SELECT d.* FROM contact_decisions d WHERE EXISTS(
   SELECT 1 FROM contact_identities i WHERE i.contact_id=?
    AND ((i.identity_kind=d.a_kind AND i.identity_value=d.a_value) OR (i.identity_kind=d.b_kind AND i.identity_value=d.b_value)))
   -- A decision naming a Brief-local identity is how the user's details and attachments are held (D123), not a correction to show.
   AND d.a_kind<>'local' AND d.b_kind<>'local'
  ORDER BY d.created_at DESC,d.a_kind,d.a_value`,
  ).all(contactId) as DecisionRow[];
  const held = new Set(
    (
      stmt(db, 'SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=?').all(
        contactId,
      ) as Array<{
        identity_kind: string;
        identity_value: string;
      }>
    ).map((i) => identityId(i.identity_kind, i.identity_value)),
  );
  const shown = new Set<string>();
  const out: ContactDecision[] = [];
  for (const row of touching) {
    if (shown.has(rowId(row))) continue;
    const rows = row.decision === 'split' ? splitEvent(db, row) : [row];
    for (const r of rows) shown.add(rowId(r));
    out.push(correctionOf(rows, held));
  }
  return out;
}
