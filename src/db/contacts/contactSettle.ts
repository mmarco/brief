/**
 * The clustering pass a Contact decision owes, and a merge's fold of the
 * user's details (refactoring-roadmap-2026-10 D8; complete-uat-ws04-contacts-groups
 * D6). Kept apart from `contactDecisions.ts`, which records the decisions, so
 * the Contact projection (`stepContactProjection`) can run it at every pass
 * without an import cycle through `contacts.ts`.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { renameContact, runContactClustering, type ClusterResult } from './contactClustering';
import { hasContactManagement, localIdsOfContact, markClusterDirty, writeLocalIdentity } from './contactIdentities';
import type { IdentityKey } from './contactIdentityNames';
import type { RelationshipKind } from '../../shared/web/contactManagement';
import type { AttentionLevel } from '../../shared/web/attention';

/** The fields of a profile a fold reads and writes. */
interface FoldedProfile {
  name: string | null;
  relationship: string | null;
  relationship_kind: RelationshipKind | null;
  attention_override: AttentionLevel | null;
  hidden: 0 | 1;
  known_by_user: 0 | 1;
}

/** Decisions are stored once, in a canonical order, whichever way they are made. */
export function ordered(a: IdentityKey, b: IdentityKey): [IdentityKey, IdentityKey] {
  // Matches the table's CHECK: kind first, then value.
  const first = a.kind < b.kind || (a.kind === b.kind && a.value < b.value);
  return first ? [a, b] : [b, a];
}

/**
 * What a recorded decision still owes the clustering pass. Plain data: it
 * crosses to the backfill worker in a `contact-cluster` request.
 */
export interface ContactDecisionWork {
  /** A split's leaving identities: they must not keep the Contact's id (ClusterOptions.demote). */
  demote?: IdentityKey[];
  /** A merge of two Contacts that both had the user's details: fold them into the survivor's after the pass. */
  fold?: {
    left: string;
    right: string;
    /** The merge decision's two identities: the fold runs only while that decision stands. */
    anchor: IdentityKey;
    otherAnchor: IdentityKey;
    leftDetails: string[];
    rightDetails: string[];
  };
}

/** Whether the user's merge of these two identities is still recorded. */
function mergeStands(db: Db, a: IdentityKey, b: IdentityKey): boolean {
  const [first, second] = ordered(a, b);
  const row = stmt(
    db,
    'SELECT decision FROM contact_decisions WHERE a_kind=? AND a_value=? AND b_kind=? AND b_value=?',
  ).get(first.kind, first.value, second.kind, second.value) as { decision: string } | undefined;
  return row?.decision === 'merge';
}

/** The Contact that holds `identity` now, if any. */
export function holderOf(db: Db, identity: IdentityKey): string | undefined {
  const row = stmt(db, 'SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?').get(
    identity.kind,
    identity.value,
  ) as { contact_id: string } | undefined;
  return row?.contact_id;
}

type Fold = NonNullable<ContactDecisionWork['fold']>;

/**
 * The folds the user's standing merges still owe, read from durable state
 * (complete-uat-ws04-contacts-groups D6): a `merge` row whose two identities
 * are held by two different Contacts that both carry the user's details. That
 * is the fold `recordContactMerge` hands the worker in memory, so a pass that
 * never got that work (Brief quit after main committed the merge) still folds.
 * Read before the pass, while each side's details are still its own Contact's.
 */
function owedFolds(db: Db): Fold[] {
  if (!hasContactManagement(db)) return [];
  const rows = stmt(
    db,
    `SELECT d.a_kind,d.a_value,d.b_kind,d.b_value,ha.contact_id left_id,hb.contact_id right_id FROM contact_decisions d
  JOIN contact_identities ha ON ha.identity_kind=d.a_kind AND ha.identity_value=d.a_value
  JOIN contact_identities hb ON hb.identity_kind=d.b_kind AND hb.identity_value=d.b_value
  WHERE d.decision='merge' AND ha.contact_id<>hb.contact_id`,
  ).all() as Array<{
    a_kind: IdentityKey['kind'];
    a_value: string;
    b_kind: IdentityKey['kind'];
    b_value: string;
    left_id: string;
    right_id: string;
  }>;
  const folds: Fold[] = [];
  for (const row of rows) {
    const leftDetails = localIdsOfContact(db, row.left_id),
      rightDetails = localIdsOfContact(db, row.right_id);
    if (!leftDetails.length || !rightDetails.length) continue;
    folds.push({
      left: row.left_id,
      right: row.right_id,
      anchor: { kind: row.a_kind, value: row.a_value },
      otherAnchor: { kind: row.b_kind, value: row.b_value },
      leftDetails,
      rightDetails,
    });
  }
  return folds;
}

/** Whether `fold`'s merge still stands and its pass joined both sides. */
function foldJoined(db: Db, fold: Fold): boolean {
  if (!mergeStands(db, fold.anchor, fold.otherAnchor)) return false;
  const joined = holderOf(db, fold.anchor);
  return !!joined && joined === holderOf(db, fold.otherAnchor);
}

/**
 * One merge's fold after the pass, if the merge still stands and joined both sides; whether it folded.
 * Checked first without the write lock, so a merge the pass did not join takes no write transaction.
 */
function applyFold(db: Db, fold: Fold, now: number): boolean {
  if (!foldJoined(db, fold)) return false;
  let folded = false;
  db.transaction(() => {
    if (!foldJoined(db, fold)) return;
    const withAnchor = (anchor: IdentityKey, ids: readonly string[]): string[] => {
      const holder = holderOf(db, anchor);
      return holder ? ids.filter((id) => holderOf(db, { kind: 'local', value: id }) === holder) : [];
    };
    const left = withAnchor(fold.anchor, fold.leftDetails),
      right = withAnchor(fold.otherAnchor, fold.rightDetails);
    if (!left.length || !right.length) return;
    const survivor = holderOf(db, fold.anchor) ?? fold.left;
    const [kept, others] = survivor === fold.right ? [right, left] : [left, right];
    foldProfiles(db, kept[0]!, [...kept.slice(1), ...others], now);
    folded = true;
  }).immediate();
  return folded;
}

/**
 * The clustering pass a recorded decision owes, then a merge's fold of the
 * user's details into the survivor's. Run by the backfill worker for the
 * window's decisions and by its Contact projection (`stepContactProjection`);
 * idempotent, so a pass the worker's projection already ran in between only
 * leaves the fold to do.
 *
 * Main may have committed more decisions before this pass ran. The fold
 * therefore checks, in one transaction with the fold itself, that the merge
 * row still stands as `merge` (an Undo, or a split across the pair, rewrites
 * it) and keeps only the profiles that still go with their side's merge
 * anchor (a split of a side's anchor re-anchors that side's details to what
 * stays, refactoring-roadmap-2026-10 D8). The fold runs after the pass because
 * a merge of Contacts the user created takes effect only through it. Besides
 * `work`'s fold, every fold a standing merge still owes is read from the
 * profile before the pass (`owedFolds`), so a quit between main's commit and
 * this pass loses no fold (D6). Every production pass runs through here (the
 * projection, the worker's decision pass, and main's Reset, Delete, Attach,
 * Detach, Change… and New contact), so a pending merge is never joined without
 * its owed fold; a Contact a pass joined without one anyway is folded by
 * `foldJoinedMerges`.
 */
export function settleContactDecision(db: Db, now: number, work: ContactDecisionWork = {}): ClusterResult {
  const folds = [...(work.fold ? [work.fold] : []), ...owedFolds(db)];
  const result = runContactClustering(db, now, work.demote ? { demote: work.demote } : undefined);
  let folded = false;
  for (const fold of folds) if (applyFold(db, fold, now)) folded = true;
  if (foldJoinedMerges(db, now)) folded = true;
  if (folded) runContactClustering(db, now);
  return result;
}

/**
 * D6's post-pass rule: one Contact holding two profiles whose anchors a
 * standing merge names. A pass that did not settle joined them (an older
 * build's, or one whose owed folds were not read before it), so which side each
 * came from is no longer known: they fold into the oldest profile, whose fields
 * the page already shows first (`profileOfContact`), and the Contact stays
 * hidden or known when either profile was (`foldProfiles`), so nothing the user
 * sees changes. Profiles joined by anything but a standing merge never fold, and a
 * pass with nothing to fold writes nothing. Whether it folded.
 */
function foldJoinedMerges(db: Db, now: number): boolean {
  if (!hasContactManagement(db)) return false;
  // A profile's anchor as a merge row names it: its anchor identity, or its own local identity when it has none.
  const pairSql = `SELECT p.local_id p_id,q.local_id q_id FROM contact_decisions d
  JOIN contact_profiles p ON COALESCE(p.anchor_kind,'local')=d.a_kind AND COALESCE(p.anchor_value,p.local_id)=d.a_value
  JOIN contact_profiles q ON COALESCE(q.anchor_kind,'local')=d.b_kind AND COALESCE(q.anchor_value,q.local_id)=d.b_value
  JOIN contact_identities hp ON hp.identity_kind='local' AND hp.identity_value=p.local_id
  JOIN contact_identities hq ON hq.identity_kind='local' AND hq.identity_value=q.local_id
  WHERE d.decision='merge' AND p.local_id<>q.local_id AND hp.contact_id=hq.contact_id
  ORDER BY d.created_at,p.local_id,q.local_id LIMIT 1`;
  type Pair = { p_id: string; q_id: string };
  let folded = false;
  // Each fold removes a profile, so this ends; the bound only guards a profile that will not go.
  for (let guard = 0; guard < 1000 && stmt(db, pairSql).get(); guard++) {
    db.transaction(() => {
      const pair = stmt(db, pairSql).get() as Pair | undefined;
      if (!pair) return;
      const [keep, drop] = oldestFirst(db, pair.p_id, pair.q_id);
      foldProfiles(db, keep, [drop], now);
      folded = true;
    }).immediate();
  }
  return folded;
}

/** Two profiles, the oldest first (`localIdsOfContact`'s order). */
function oldestFirst(db: Db, a: string, b: string): [string, string] {
  const row = stmt(
    db,
    'SELECT local_id FROM contact_profiles WHERE local_id IN (?,?) ORDER BY created_at,local_id LIMIT 1',
  ).get(a, b) as { local_id: string } | undefined;
  return row?.local_id === b ? [b, a] : [a, b];
}

/**
 * Fold other profiles into `keep` when the user merges two Contacts that both
 * had details: `keep`'s fields win, its empty ones take the others', group
 * memberships and placements move to it, and the others go. Hidden and known
 * by the user carry over when any profile had them: every reader treats a
 * Contact as hidden or known when any of its profiles is, and not hidden is the
 * empty value a merge fills (complete-uat-ws04-contacts-groups, final review I1).
 */
export function foldProfiles(db: Db, keep: string, drop: readonly string[], now: number): void {
  if (!drop.length) return;
  db.transaction(() => {
    const kept = stmt(db, 'SELECT * FROM contact_profiles WHERE local_id=?').get(keep) as FoldedProfile | undefined;
    if (!kept) return;
    for (const id of drop) {
      const other = stmt(db, 'SELECT * FROM contact_profiles WHERE local_id=?').get(id) as FoldedProfile | undefined;
      if (!other || id === keep) continue;
      if (kept.name === null && other.name !== null) kept.name = other.name;
      if (kept.relationship === null && other.relationship !== null) {
        kept.relationship = other.relationship;
        kept.relationship_kind = other.relationship_kind;
      }
      if (kept.attention_override === null) kept.attention_override = other.attention_override;
      if (other.hidden === 1) kept.hidden = 1;
      if (other.known_by_user === 1) kept.known_by_user = 1;
      stmt(
        db,
        'INSERT OR IGNORE INTO contact_group_members(group_id,local_id,added_at) SELECT group_id,?,added_at FROM contact_group_members WHERE local_id=?',
      ).run(keep, id);
      stmt(db, "UPDATE OR IGNORE contact_shares SET holder_value=? WHERE holder_kind='local' AND holder_value=?").run(
        keep,
        id,
      );
      stmt(db, "DELETE FROM contact_shares WHERE holder_kind='local' AND holder_value=?").run(id);
      stmt(
        db,
        "DELETE FROM contact_decisions WHERE (a_kind='local' AND a_value=?) OR (b_kind='local' AND b_value=?)",
      ).run(id, id);
      stmt(db, 'DELETE FROM contact_profiles WHERE local_id=?').run(id);
      stmt(db, "DELETE FROM contact_identities WHERE identity_kind='local' AND identity_value=?").run(id);
    }
    stmt(
      db,
      'UPDATE contact_profiles SET name=?,relationship=?,relationship_kind=?,attention_override=?,hidden=?,known_by_user=?,updated_at=? WHERE local_id=?',
    ).run(
      kept.name,
      kept.relationship,
      kept.relationship_kind,
      kept.attention_override,
      kept.hidden,
      kept.known_by_user,
      now,
      keep,
    );
    const contactId = (
      stmt(db, "SELECT contact_id FROM contact_identities WHERE identity_kind='local' AND identity_value=?").get(
        keep,
      ) as { contact_id: string }
    ).contact_id;
    writeLocalIdentity(db, keep, contactId, kept.name, now);
    renameContact(db, contactId, now);
    markClusterDirty(db);
  }).immediate();
}
