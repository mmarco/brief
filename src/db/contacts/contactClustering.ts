/**
 * Consolidation (canonical-contact-dedup): identities gather into one Contact
 * per person, and the user can take any of it apart.
 *
 * The graph is small and the rules are few, so a pass rebuilds the whole thing
 * rather than chasing dirty subgraphs: load every identity, edge and decision,
 * run union-find in memory, write back in one transaction. `contact_cluster_state`
 * gates it, so an unchanged graph costs one read
 * (`gstack-shortcut(dec-cluster-full-recompute)`; TODOS.md carries the
 * incremental follow-up and its cost).
 *
 * Edges, strongest first:
 *   user-merge      the user merged these two Contacts
 *   same-card       this identifier is on that card
 *   shared-email    this card holds an address another card holds
 *   shared-phone    ... a phone number, when nothing else would keep the
 *                   cards apart (below)
 *   same-name       both carry the same folded name, two tokens or more,
 *                   not generic, neither a service
 *
 * Shared identities (add-contact-management, D125) are left out of union-find
 * and are never evidence:
 *   - a phone on two or more cards whose first names disagree. The
 *     2026-09-22 rule ("a shared home phone MERGES") is narrowed by user
 *     decision 2026-10-07: cards whose first names agree (titles ignored:
 *     "Dr. Anna Maria Lopez Jr." and "Anna Lopez") are still one person
 *     through the phone (shared-phone); cards whose first names differ (a
 *     household's "Sam Park" and "Jo Park") stay apart, and the phone belongs
 *     to each of their Contacts, so every record from the line reaches all of
 *     them. When other evidence joins the cards, it is an ordinary identity of
 *     the one Contact.
 *   - an identity the user placed (contact_shares): with one holder it joins
 *     that Contact only ('user-attach'), with several it is shared by them.
 * A shared identity's holders are written to contact_identity_holders; its
 * own row names the oldest holder as its primary, with the rule 'shared'.
 *
 * A Brief-local identity ('local', D123) carries the user's details. An
 * edited Contact's local identity is tied to the identity it was anchored to
 * (contact_profiles.anchor_*); a created Contact's stands alone until the
 * user attaches something to it.
 *
 * A `split` decision is a cannot-link constraint, not a deletion: an edge that
 * would put a split pair in one component is skipped, whatever its strength.
 * That is why a split survives new evidence, a reimport and a rebuild.
 *
 * Which Contact ID survives: the oldest `contacts.created_at`, so a card keeps
 * the ID a saved Brief or citation points at, and the others redirect to it.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { refreshEntityKinds } from './contactEntityKind';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { fallbackTitle, foldTokens, isPlaceholderName, nameKeyFor, type IdentityKey } from './contactIdentityNames';
import { hasContactManagement, liveIdentitySql } from './contactIdentities';

/** Above this the pass refuses rather than hold a long write transaction. */
export const CLUSTER_MAX_NODES = 200_000;

export type AttachRule =
  'root' | 'same-card' | 'shared-email' | 'shared-phone' | 'same-name' | 'user-merge' | 'user-attach' | 'shared';
type Node = string;
interface Edge {
  a: Node;
  b: Node;
  rule: Exclude<AttachRule, 'root' | 'shared'>;
}

const SEP = String.fromCharCode(1);
const key = (identity: IdentityKey): Node => `${identity.kind}${SEP}${identity.value}`;
const parse = (node: Node): IdentityKey => {
  const at = node.indexOf(SEP);
  return { kind: node.slice(0, at) as IdentityKey['kind'], value: node.slice(at + 1) };
};
const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Which identity stands for a Contact first: a card, then an address, number or handle, then Brief's own local identity. */
const WEIGHT = (node: Node): number => (parse(node).kind === 'card' ? 0 : parse(node).kind === 'local' ? 2 : 1);
/** How an identity ranks when Contacts minted in the same millisecond compete to survive (WEIGHT, then key). */
const survivorRank = (node: Node): string => `${WEIGHT(node)}${SEP}${node}`;

/** A Contact competing to keep its ID when components join: its age and its best identity (a `key`). */
interface SurvivorCandidate {
  createdAt: number | undefined;
  best: Node;
}
/**
 * The survivor rule (VOCABULARY "Identity is stable"): the oldest Contact survives — cards were minted
 * first, so a card keeps its ID — and Contacts minted in the same millisecond rank by their best
 * identity, a card first, so the outcome never depends on a generated id. Lower sorts first.
 */
function compareSurvivors(a: SurvivorCandidate, b: SurvivorCandidate): number {
  return (
    (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER) ||
    byKey(survivorRank(a.best), survivorRank(b.best))
  );
}

/**
 * Which of two Contacts keeps its ID when the user merges them, read the way the clustering pass
 * ranks them (the survivor rule above): each Contact's age and its best identity among those it holds
 * now. A shared identity is no one's component, so it never ranks.
 */
export function mergeSurvivor(db: Db, left: string, right: string): string {
  const candidate = (contactId: string): SurvivorCandidate => {
    const age = stmt(db, 'SELECT created_at FROM contacts WHERE id=?').get(contactId) as
      { created_at: number } | undefined;
    const rows = stmt(
      db,
      `SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=? AND attached_rule<>'shared'`,
    ).all(contactId) as Array<{ identity_kind: IdentityKey['kind']; identity_value: string }>;
    const nodes = rows.map((r) => key({ kind: r.identity_kind, value: r.identity_value }));
    const best = nodes.sort((x, y) => byKey(survivorRank(x), survivorRank(y)))[0] ?? '';
    return { createdAt: age?.created_at, best };
  };
  return compareSurvivors(candidate(left), candidate(right)) <= 0 ? left : right;
}

/** Edge strength; lower is consumed first, so the reason a Contact reports is its strongest. */
const RULE_ORDER: Record<Edge['rule'], number> = {
  'user-merge': 0,
  'user-attach': 0,
  'same-card': 1,
  'shared-email': 2,
  'shared-phone': 3,
  'same-name': 4,
};

interface IdentityRow {
  identity_kind: string;
  identity_value: string;
  contact_id: string;
  entity_kind: string;
  name_key: string | null;
  display_name: string | null;
  name_source: string;
  attached_rule: string;
  attached_to_kind: string | null;
  attached_to_value: string | null;
}

/**
 * Identities that are not evidence (D125): the user's placements, and phones
 * on two or more current, eligible cards. `placed` maps an identity to the
 * anchors of the Contacts the user said hold it; `cardPhones` a phone to the
 * cards that list it.
 */
interface Sharing {
  placed: Map<Node, Node[]>;
  cardPhones: Map<Node, Node[]>;
  /** Cards on one shared phone whose first names agree: the same person, joined through the phone (rule shared-phone). */
  sameFirstName: Edge[];
}

/** Titles a card name can start with; they say nothing about who the person is. */
const TITLES: ReadonlySet<string> = new Set([
  'dr',
  'mr',
  'mrs',
  'ms',
  'mx',
  'miss',
  'prof',
  'professor',
  'sir',
  'dame',
  'rev',
  'fr',
  'father',
  'sister',
  'brother',
  'mme',
  'mlle',
  'sr',
  'sra',
  'srta',
  'dra',
  'herr',
  'frau',
]);
/**
 * A card's first name for the shared-phone rule (user decision 2026-10-07):
 * the first folded word of its name that is not a title, or null when it has
 * no usable name. "Dr. Anna Maria Lopez Jr." and "Anna Lopez" agree; "Sam
 * Park" and "Jo Park" do not.
 */
export function cardFirstName(name: string | null): string | null {
  if (!name || isPlaceholderName(name, [])) return null;
  return foldTokens(name).find((word) => !TITLES.has(word)) ?? null;
}

function loadSharing(db: Db, nodes: ReadonlySet<Node>, byNode: ReadonlyMap<Node, IdentityRow>): Sharing {
  const placed = new Map<Node, Node[]>(),
    cardPhones = new Map<Node, Node[]>(),
    sameFirstName: Edge[] = [];
  if (hasContactManagement(db))
    for (const row of stmt(
      db,
      'SELECT identity_kind,identity_value,holder_kind,holder_value FROM contact_shares ORDER BY 1,2,3,4',
    ).all() as Array<{
      identity_kind: IdentityKey['kind'];
      identity_value: string;
      holder_kind: IdentityKey['kind'];
      holder_value: string;
    }>) {
      const node = key({ kind: row.identity_kind, value: row.identity_value });
      if (!nodes.has(node)) continue;
      placed.set(node, [...(placed.get(node) ?? []), key({ kind: row.holder_kind, value: row.holder_value })]);
    }
  const phones = stmt(
    db,
    `SELECT i.normalized_value value,i.card_record_id card FROM contact_card_identifiers i
  JOIN contact_source_cards a ON a.record_id=i.card_record_id
  JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
  WHERE i.kind='phone' AND i.source_revision=r.revision AND a.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)}
  ORDER BY i.normalized_value,i.card_record_id`,
  ).all() as Array<{ value: string; card: string }>;
  const byPhone = new Map<Node, Set<Node>>();
  for (const row of phones) {
    const phone = key({ kind: 'phone', value: row.value }),
      card = key({ kind: 'card', value: row.card });
    if (!nodes.has(phone) || !nodes.has(card) || placed.has(phone)) continue;
    byPhone.set(phone, (byPhone.get(phone) ?? new Set()).add(card));
  }
  for (const [phone, set] of byPhone) {
    if (set.size < 2) continue;
    const cards = [...set].sort(byKey);
    // Cards whose first names agree are one person through the phone; when every
    // card agrees, the phone is an ordinary identity of that one Contact.
    const groups = new Map<string, Node[]>();
    for (const card of cards) {
      const first = cardFirstName(byNode.get(card)?.display_name ?? null);
      const group = first ?? `\u0000${card}`; // a nameless card agrees with no one
      groups.set(group, [...(groups.get(group) ?? []), card]);
    }
    if (groups.size === 1) continue;
    cardPhones.set(phone, cards);
    for (const members of groups.values())
      for (const card of members.slice(1)) sameFirstName.push({ a: members[0]!, b: card, rule: 'shared-phone' });
  }
  return { placed, cardPhones, sameFirstName };
}

function loadEdges(
  db: Db,
  nodes: ReadonlySet<Node>,
  rows: readonly IdentityRow[],
  held: ReadonlySet<Node> = new Set(),
): Edge[] {
  const edges: Edge[] = [];
  // A shared or placed identity is no evidence: none of its edges count.
  const has = (node: Node): boolean => nodes.has(node) && !held.has(node);

  // same-card: a card is adjacent to each identifier it holds. Two cards
  // holding one value are therefore adjacent to the same identity node, which
  // is what makes a shared address or phone merge them.
  const cardLinks = stmt(
    db,
    `
  SELECT i.card_record_id record_id,i.kind,i.normalized_value FROM contact_card_identifiers i
  JOIN contact_source_cards a ON a.record_id=i.card_record_id
  JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
  WHERE i.source_revision=r.revision AND a.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)}
  ORDER BY i.card_record_id,i.ordinal`,
  ).all() as { record_id: string; kind: string; normalized_value: string }[];
  const cardIdentifiers = new Map<string, string[]>();
  for (const link of cardLinks) {
    const values = cardIdentifiers.get(link.record_id) ?? [];
    values.push(link.normalized_value);
    cardIdentifiers.set(link.record_id, values);
    const card = key({ kind: 'card', value: link.record_id });
    const identifier = key({ kind: link.kind as IdentityKey['kind'], value: link.normalized_value });
    if (has(card) && has(identifier)) edges.push({ a: card, b: identifier, rule: 'same-card' });
  }

  // A participant label is only a suggestion. Only current eligible cards
  // may join otherwise independent identities by name.
  const named = new Map<string, Node[]>();
  const cardNames = stmt(
    db,
    `SELECT a.record_id,a.projected_name FROM contact_source_cards a
     JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
     WHERE a.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)}
     ORDER BY a.record_id`,
  ).all() as Array<{ record_id: string; projected_name: string }>;
  const byCard = new Map(
    rows.map((row) => [key({ kind: row.identity_kind as IdentityKey['kind'], value: row.identity_value }), row]),
  );
  for (const card of cardNames) {
    const node = key({ kind: 'card', value: card.record_id });
    if (!has(node) || byCard.get(node)?.entity_kind !== 'person') continue;
    const nameKey = nameKeyFor(card.projected_name, cardIdentifiers.get(card.record_id) ?? []);
    if (!nameKey) continue;
    const bucket = named.get(nameKey) ?? [];
    bucket.push(node);
    named.set(nameKey, bucket);
  }
  for (const [, bucket] of [...named].sort(([a], [b]) => byKey(a, b))) {
    const sorted = [...bucket].sort(byKey);
    for (let i = 1; i < sorted.length; i++) edges.push({ a: sorted[0]!, b: sorted[i]!, rule: 'same-name' });
  }

  // user-merge: the user's own edge, which needs no supporting evidence.
  const merges = stmt(
    db,
    "SELECT a_kind,a_value,b_kind,b_value FROM contact_decisions WHERE decision='merge' ORDER BY created_at,a_kind,a_value,b_kind,b_value",
  ).all() as { a_kind: string; a_value: string; b_kind: string; b_value: string }[];
  for (const merge of merges) {
    const a = key({ kind: merge.a_kind as IdentityKey['kind'], value: merge.a_value });
    const b = key({ kind: merge.b_kind as IdentityKey['kind'], value: merge.b_value });
    if (has(a) && has(b)) edges.push({ a, b, rule: 'user-merge' });
  }

  // An edited Contact's local identity follows the identity it was anchored to (D123).
  if (hasContactManagement(db))
    for (const row of stmt(
      db,
      'SELECT local_id,anchor_kind,anchor_value FROM contact_profiles WHERE anchor_kind IS NOT NULL ORDER BY local_id',
    ).all() as Array<{ local_id: string; anchor_kind: IdentityKey['kind']; anchor_value: string }>) {
      const local = key({ kind: 'local', value: row.local_id }),
        anchor = key({ kind: row.anchor_kind, value: row.anchor_value });
      if (has(local) && has(anchor)) edges.push({ a: anchor, b: local, rule: 'user-merge' });
    }
  return edges;
}

/**
 * The rule an identity reports for the edge it joined through. A card that
 * joined through one of its addresses reads as sharing that address, which is
 * what the user recognizes; the address itself reads as being on the card.
 */
function ruleFor(edge: Edge, joined: Node): AttachRule {
  if (edge.rule !== 'same-card') return edge.rule;
  const other = joined === edge.a ? edge.b : edge.a;
  if (parse(joined).kind === 'card' && parse(other).kind !== 'card')
    return parse(other).kind === 'phone'
      ? 'shared-phone'
      : parse(other).kind === 'email'
        ? 'shared-email'
        : 'same-card';
  return 'same-card';
}

export interface ClusterResult {
  nodes: number;
  contacts: number;
  merged: number;
  refused: boolean;
  ms: number;
  /** The user decided something while this pass computed: it wrote nothing and the work stays owed. */
  stale?: boolean;
}

/**
 * The user's own inputs to a pass: decisions, placed identities and the
 * anchors of their details. Read once before the pass and again inside its
 * write, so a choice another process committed meanwhile (main writes these
 * while the backfill worker clusters) is never overwritten by a stale result.
 */
function userInputs(db: Db): string {
  const decisions = (
    stmt(
      db,
      `SELECT ifnull(group_concat(k,'|'),'') v FROM (SELECT a_kind||':'||a_value||'>'||b_kind||':'||b_value||'='||decision k
  FROM contact_decisions ORDER BY a_kind,a_value,b_kind,b_value)`,
    ).get() as { v: string }
  ).v;
  if (!hasContactManagement(db)) return decisions;
  const placed = (
    stmt(
      db,
      `SELECT ifnull(group_concat(k,'|'),'') v FROM (SELECT identity_kind||':'||identity_value||'>'||holder_kind||':'||holder_value k
  FROM contact_shares ORDER BY identity_kind,identity_value,holder_kind,holder_value)`,
    ).get() as { v: string }
  ).v;
  const anchors = (
    stmt(
      db,
      `SELECT ifnull(group_concat(k,'|'),'') v FROM (SELECT local_id||'>'||anchor_kind||':'||anchor_value k
  FROM contact_profiles WHERE anchor_kind IS NOT NULL ORDER BY local_id)`,
    ).get() as { v: string }
  ).v;
  // A user edit during a worker pass must not be folded from its old snapshot.
  const attention = stmt(db, 'SELECT 1 FROM schema_migrations WHERE version=67').get()
    ? (stmt(db, 'SELECT revision FROM inbox_attention_policy WHERE id=1').get() as { revision: number }).revision
    : '';
  return `${decisions}#${placed}#${anchors}#${attention}`;
}

/**
 * Recompute every Contact from the identities, the evidence and the user's
 * decisions. Idempotent: running it twice changes nothing.
 */
export interface ClusterOptions {
  force?: boolean;
  /**
   * Identities that must not keep an existing Contact id when another group
   * wants it. A split passes the identities it is taking out, so the Contact
   * the user is looking at keeps its id — and its citations — while what left
   * becomes a new Contact.
   */
  demote?: readonly IdentityKey[];
}

/** How many times a pass recomputes when the user's inputs changed under it, before leaving the work owed. */
const STALE_RETRIES = 2;

export function runContactClustering(db: Db, now: number, opts?: ClusterOptions): ClusterResult {
  for (let attempt = 0; ; attempt++) {
    const result = clusterOnce(db, now, attempt === 0 ? opts : { ...opts, force: true });
    // Recompute at once, so a decision made on main applies before its handler reads the Contact back.
    if (!result.stale || attempt >= STALE_RETRIES) return result;
  }
}

function clusterOnce(db: Db, now: number, opts?: ClusterOptions): ClusterResult {
  const started = Date.now();
  const state = stmt(db, 'SELECT dirty FROM contact_cluster_state WHERE id=1').get() as { dirty: number } | undefined;
  if (!opts?.force && state && state.dirty === 0) return { nodes: 0, contacts: 0, merged: 0, refused: false, ms: 0 };
  const orphaned = pruneOrphanIdentities(db);
  refreshEntityKinds(db);
  const inputs = userInputs(db);

  const rows = stmt(
    db,
    `SELECT identity_kind,identity_value,contact_id,entity_kind,name_key,display_name,name_source,
  attached_rule,attached_to_kind,attached_to_value FROM contact_identities ORDER BY identity_kind,identity_value`,
  ).all() as IdentityRow[];
  if (rows.length > CLUSTER_MAX_NODES) {
    // Refusing leaves the previous clustering in place; nothing is half-applied.
    stmt(db, 'UPDATE contact_cluster_state SET refused=1,node_count=?,last_run_at=? WHERE id=1').run(rows.length, now);
    return { nodes: rows.length, contacts: 0, merged: 0, refused: true, ms: Date.now() - started };
  }
  const nodes = new Set<Node>(
    rows.map((r) => key({ kind: r.identity_kind as IdentityKey['kind'], value: r.identity_value })),
  );
  const byNode = new Map<Node, IdentityRow>(
    rows.map((r) => [key({ kind: r.identity_kind as IdentityKey['kind'], value: r.identity_value }), r]),
  );
  const sharing = loadSharing(db, nodes, byNode);
  const held = new Set<Node>([...sharing.placed.keys(), ...sharing.cardPhones.keys()]);
  const edges = [...loadEdges(db, nodes, rows, held), ...sharing.sameFirstName].sort(
    (x, y) => RULE_ORDER[x.rule] - RULE_ORDER[y.rule] || byKey(x.a, y.a) || byKey(x.b, y.b),
  );
  // Identities shared before this pass, so one that stops being shared gets its single holder back.
  const wasShared = hasContactManagement(db)
    ? new Set(
        (
          stmt(
            db,
            'SELECT DISTINCT identity_kind,identity_value FROM contact_identity_holders WHERE shared=1',
          ).all() as Array<{ identity_kind: IdentityKey['kind']; identity_value: string }>
        ).map((r) => key({ kind: r.identity_kind, value: r.identity_value })),
      )
    : new Set<Node>();

  const cutIndex = new Map<Node, Set<Node>>();
  for (const cut of stmt(
    db,
    "SELECT a_kind,a_value,b_kind,b_value FROM contact_decisions WHERE decision='split'",
  ).all() as { a_kind: string; a_value: string; b_kind: string; b_value: string }[]) {
    const a = key({ kind: cut.a_kind as IdentityKey['kind'], value: cut.a_value });
    const b = key({ kind: cut.b_kind as IdentityKey['kind'], value: cut.b_value });
    if (!cutIndex.has(a)) cutIndex.set(a, new Set());
    if (!cutIndex.has(b)) cutIndex.set(b, new Set());
    cutIndex.get(a)!.add(b);
    cutIndex.get(b)!.add(a);
  }

  // Union-find with cannot-link constraints. `members` keeps each component's
  // nodes so a candidate join can be checked against every cut pair.
  const parent = new Map<Node, Node>(),
    members = new Map<Node, Node[]>();
  for (const node of nodes) {
    parent.set(node, node);
    members.set(node, [node]);
  }
  const find = (node: Node): Node => {
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let walk = node;
    while (parent.get(walk) !== walk) {
      const next = parent.get(walk)!;
      parent.set(walk, root);
      walk = next;
    }
    return root;
  };
  const separated = (left: readonly Node[], right: readonly Node[]): boolean =>
    left.some((node) => {
      const blocked = cutIndex.get(node);
      return blocked ? right.some((other) => blocked.has(other)) : false;
    });

  const accepted: Edge[] = [];
  const join = (edge: Edge, force = false): void => {
    const rootA = find(edge.a),
      rootB = find(edge.b);
    if (rootA === rootB) return;
    const left = members.get(rootA)!,
      right = members.get(rootB)!;
    if (!force && separated(left, right)) return; // the user said these are not one person
    const [keepRoot, joinRoot] = left.length >= right.length ? [rootA, rootB] : [rootB, rootA];
    parent.set(joinRoot, keepRoot);
    members.set(keepRoot, [...members.get(keepRoot)!, ...members.get(joinRoot)!]);
    members.delete(joinRoot);
    accepted.push(edge);
  };
  for (const edge of edges) join(edge);

  // Placed and card-shared identities join the Contacts that hold them only
  // now, so neither ever joins two Contacts together.
  const sharedRoots = new Map<Node, Node[]>();
  const live = (anchors: readonly Node[]): Node[] => anchors.filter((anchor) => nodes.has(anchor) && !held.has(anchor));
  const holderRoots = (anchors: readonly Node[]): Node[] => [...new Set(live(anchors).map(find))].sort(byKey);
  for (const [node, anchors] of [...sharing.placed].sort(([a], [b]) => byKey(a, b))) {
    const roots = holderRoots(anchors);
    // The user's word: attached or moved to one Contact, whatever a split says.
    if (roots.length === 1)
      join({ a: live(anchors).find((anchor) => find(anchor) === roots[0])!, b: node, rule: 'user-attach' }, true);
  }
  for (const [phone, cards] of [...sharing.cardPhones].sort(([a], [b]) => byKey(a, b))) {
    if (holderRoots(cards).length === 1) join({ a: cards[0]!, b: phone, rule: 'same-card' });
  }
  for (const [node, anchors] of [...sharing.placed, ...sharing.cardPhones].sort(([a], [b]) => byKey(a, b))) {
    if (find(node) !== node || members.get(node)!.length > 1) continue; // joined one Contact above
    const roots = holderRoots(anchors).filter((root) => root !== node);
    if (roots.length >= 2) sharedRoots.set(node, roots);
  }

  const adjacency = new Map<Node, Array<{ to: Node; edge: Edge }>>();
  for (const edge of accepted) {
    adjacency.set(edge.a, [...(adjacency.get(edge.a) ?? []), { to: edge.b, edge }]);
    adjacency.set(edge.b, [...(adjacency.get(edge.b) ?? []), { to: edge.a, edge }]);
  }
  const components = new Map<Node, Node[]>();
  // A shared identity is no one's component: it is held by several (below).
  for (const node of [...nodes].sort(byKey)) {
    if (sharedRoots.has(node)) continue;
    const root = find(node);
    components.set(root, [...(components.get(root) ?? []), node]);
  }

  const ages = new Map<string, number>(
    (stmt(db, 'SELECT id,created_at FROM contacts').all() as { id: string; created_at: number }[]).map((c) => [
      c.id,
      c.created_at,
    ]),
  );

  // Which component keeps an existing Contact id: the one that holds most of
  // its identities. A split therefore leaves the id with the remainder and
  // gives the identity that left a new one, which is what a citation expects.
  // Demoted identities (what a split takes out, what a Reset gives back) never
  // keep it while any other part of that Contact remains, however many they are.
  const ordered = [...components.values()].sort((a, b) => byKey(a[0]!, b[0]!));
  const owner = new Map<string, number>();
  {
    const demoted = new Set((opts?.demote ?? []).map(key));
    /** Per previous Contact id, per component: how many of its identities went there, and how many were demoted. */
    const tally = new Map<string, Map<number, { count: number; demoted: number }>>();
    ordered.forEach((component, index) => {
      for (const node of component) {
        const previous = byNode.get(node)!.contact_id;
        const counts = tally.get(previous) ?? new Map<number, { count: number; demoted: number }>();
        const entry = counts.get(index) ?? { count: 0, demoted: 0 };
        entry.count += 1;
        if (demoted.has(node)) entry.demoted += 1;
        counts.set(index, entry);
        tally.set(previous, counts);
      }
    });
    const isDemoted = (index: number): number => (ordered[index]!.some((node) => demoted.has(node)) ? 1 : 0);
    const onlyDemoted = (entry: { count: number; demoted: number }): number => (entry.demoted === entry.count ? 1 : 0);
    for (const [contactId, counts] of tally)
      owner.set(
        contactId,
        [...counts].sort(
          (a, b) =>
            onlyDemoted(a[1]) - onlyDemoted(b[1]) ||
            b[1].count - a[1].count ||
            isDemoted(a[0]) - isDemoted(b[0]) ||
            a[0] - b[0],
        )[0]![0],
      );
  }

  let merged = 0,
    stale = false;
  db.transaction(() => {
    // A decision committed since the read above: leave the work owed for the next pass.
    if (userInputs(db) !== inputs) {
      stale = true;
      return;
    }
    const setIdentity = stmt(
      db,
      `UPDATE contact_identities SET contact_id=?,attached_rule=?,attached_to_kind=?,attached_to_value=?,updated_at=?
   WHERE identity_kind=? AND identity_value=?`,
    );
    // One Contact per component: an id already taken by an earlier component —
    // which is what a split leaves behind — cannot be reused, so that component
    // gets a new one instead of two people sharing a row.
    const claimed = new Set<string>();
    const placement = new Map<Node, string>();
    ordered.forEach((component, index) => {
      const contactIds = [...new Set(component.map((node) => byNode.get(node)!.contact_id))].filter(
        (id) => !claimed.has(id) && owner.get(id) === index,
      );
      // The oldest Contact survives: cards were minted first, so a card keeps its
      // ID, and merging a card-less Contact into it renumbers nothing. Contacts
      // minted in the same millisecond are ranked by their best identity — a card
      // first — so the outcome never depends on a generated id.
      const rank = new Map<string, Node>();
      for (const node of [...component].sort(byKey)) {
        const contactId = byNode.get(node)!.contact_id;
        const best = rank.get(contactId);
        if (!best || survivorRank(node) < survivorRank(best)) rank.set(contactId, node);
      }
      const survivor =
        contactIds
          .slice()
          .sort((a, b) =>
            compareSurvivors(
              { createdAt: ages.get(a), best: rank.get(a)! },
              { createdAt: ages.get(b), best: rank.get(b)! },
            ),
          )[0] ?? mintContact(db, component.slice().sort(byKey)[0]!, now);
      claimed.add(survivor);
      for (const node of component) placement.set(node, survivor);
      if (!rank.has(survivor)) rank.set(survivor, component.slice().sort(byKey)[0]!);

      // The explanation is a tree rooted at the Contact's card when it has one —
      // that is who the user recognizes — and otherwise at the surviving
      // Contact's own identity, grown along the strongest edge available at each
      // step, so every identity reports one reason and every Contact one root.
      const cardNode = component.filter((node) => parse(node).kind === 'card').sort(byKey)[0];
      // Brief's own local identity is never the identity a Contact is explained by, unless it is all there is.
      const shown = (node: Node | undefined): Node | undefined =>
        node && (parse(node).kind !== 'local' || component.every((n) => parse(n).kind === 'local')) ? node : undefined;
      const root =
        cardNode ??
        shown(rank.get(survivor)) ??
        component.filter((node) => parse(node).kind !== 'local').sort(byKey)[0] ??
        component.slice().sort(byKey)[0]!;
      const attach = new Map<Node, { rule: AttachRule; to: Node }>();
      const seen = new Set<Node>([root]);
      for (;;) {
        let best: { node: Node; from: Node; edge: Edge } | null = null;
        for (const node of seen)
          for (const link of adjacency.get(node) ?? []) {
            if (seen.has(link.to)) continue;
            const candidate = { node: link.to, from: node, edge: link.edge };
            if (
              !best ||
              RULE_ORDER[candidate.edge.rule] < RULE_ORDER[best.edge.rule] ||
              (RULE_ORDER[candidate.edge.rule] === RULE_ORDER[best.edge.rule] && byKey(candidate.node, best.node) < 0)
            )
              best = candidate;
          }
        if (!best) break;
        attach.set(best.node, { rule: ruleFor(best.edge, best.node), to: best.from });
        seen.add(best.node);
      }

      for (const node of component) {
        const row = byNode.get(node)!;
        const joined = attach.get(node);
        const rule: AttachRule = joined ? joined.rule : 'root';
        const to = joined ? parse(joined.to) : null;
        if (
          row.contact_id === survivor &&
          row.attached_rule === rule &&
          row.attached_to_kind === (to?.kind ?? null) &&
          row.attached_to_value === (to?.value ?? null)
        )
          continue;
        setIdentity.run(
          survivor,
          rule,
          to?.kind ?? null,
          to?.value ?? null,
          now,
          row.identity_kind,
          row.identity_value,
        );
      }
      // A card's own row follows its identity. Records reach the Contact through
      // their parties' identities, so nothing else here needs repointing.
      for (const node of component) {
        const identity = parse(node);
        if (identity.kind !== 'card') continue;
        stmt(db, 'UPDATE contact_source_cards SET contact_id=? WHERE record_id=? AND contact_id<>?').run(
          survivor,
          identity.value,
          survivor,
        );
      }
    });
    // A shared identity names its oldest holder as its primary and is held by
    // every one; one that stopped being shared goes back to its single holder.
    // Historical migration fixtures run this pass before 066, with nothing shared.
    if (hasContactManagement(db)) {
      const holders = stmt(
        db,
        'INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES(?,?,?,1)',
      );
      const clearHolders = stmt(db, 'DELETE FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?');
      for (const [node, roots] of [...sharedRoots].sort(([a], [b]) => byKey(a, b))) {
        const ids = [...new Set(roots.map((root) => placement.get(root)!))].sort(
          (a, b) => (ages.get(a) ?? Number.MAX_SAFE_INTEGER) - (ages.get(b) ?? Number.MAX_SAFE_INTEGER) || byKey(a, b),
        );
        const identity = parse(node);
        const row = byNode.get(node)!;
        if (row.contact_id !== ids[0] || row.attached_rule !== 'shared' || row.attached_to_kind !== null)
          setIdentity.run(ids[0], 'shared', null, null, now, identity.kind, identity.value);
        for (const held of stmt(
          db,
          'SELECT contact_id FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?',
        ).all(identity.kind, identity.value) as { contact_id: string }[])
          orphaned.add(held.contact_id);
        clearHolders.run(identity.kind, identity.value);
        for (const id of ids) holders.run(identity.kind, identity.value, id);
        // A Contact it was the last identity of is retired into the primary holder below.
        placement.set(node, ids[0]!);
      }
      for (const node of [...wasShared].sort(byKey)) {
        if (sharedRoots.has(node) || !nodes.has(node)) continue;
        const identity = parse(node);
        for (const held of stmt(
          db,
          'SELECT contact_id FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?',
        ).all(identity.kind, identity.value) as { contact_id: string }[])
          orphaned.add(held.contact_id);
        clearHolders.run(identity.kind, identity.value);
        stmt(
          db,
          'INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES(?,?,?,0)',
        ).run(identity.kind, identity.value, placement.get(node)!);
      }
    }

    // Named only once every component has moved: while a later component's
    // identities still carry this id, a survivor named here could take the name
    // of a card that is leaving it (a split of a Contact that held several people).
    for (const survivor of [...claimed].sort(byKey)) nameContact(db, survivor, now);

    // A Contact whose identities all went away with their source holds nobody
    // now. Only a Contact this pass or an earlier one filled is considered, and
    // only when no identity or card still points at it.
    const emptied = stmt(
      db,
      `DELETE FROM contacts WHERE id=? AND avatar_uri IS NULL AND metadata_json IS NULL
   AND NOT EXISTS(SELECT 1 FROM contact_identities WHERE contact_id=?)
   AND NOT EXISTS(SELECT 1 FROM contact_source_cards WHERE contact_id=?)
   ${hasContactManagement(db) ? 'AND NOT EXISTS(SELECT 1 FROM contact_identity_holders WHERE contact_id=?)' : "AND ?<>''"}`,
    );
    for (const contactId of [...orphaned].sort(byKey)) emptied.run(contactId, contactId, contactId, contactId);

    // A Contact no identity landed on has been merged away: move what points at
    // it to the Contact that took most of its identities, and record where it
    // went so an existing citation still opens a Contact.
    const formerHomes = new Map<string, Map<string, number>>();
    for (const [node, contactId] of placement) {
      const previous = byNode.get(node)!.contact_id;
      if (previous === contactId) continue;
      const tally = formerHomes.get(previous) ?? new Map<string, number>();
      tally.set(contactId, (tally.get(contactId) ?? 0) + 1);
      formerHomes.set(previous, tally);
    }
    for (const [previous, tally] of [...formerHomes].sort(([a], [b]) => byKey(a, b))) {
      if (claimed.has(previous)) continue;
      const target = [...tally].sort((a, b) => b[1] - a[1] || byKey(a[0], b[0]))[0]![0];
      retireContact(db, previous, target, now);
      merged++;
    }
    stmt(db, 'UPDATE contact_cluster_state SET dirty=0,refused=0,node_count=?,last_run_at=?,last_ms=? WHERE id=1').run(
      rows.length,
      now,
      Date.now() - started,
    );
  }).immediate();

  if (stale) {
    stmt(db, 'UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
    return { nodes: rows.length, contacts: 0, merged: 0, refused: false, ms: Date.now() - started, stale: true };
  }
  return { nodes: rows.length, contacts: components.size, merged, refused: false, ms: Date.now() - started };
}

/**
 * Move everything that points at a merged-away Contact onto the survivor and
 * record the redirect, so an existing citation still opens a Contact. Only a
 * Contact this projection minted reaches here: one that holds no identity is
 * never in a component and never retired.
 */
function retireContact(db: Db, losing: string, survivor: string, now: number): void {
  stmt(db, 'UPDATE contact_source_cards SET contact_id=? WHERE contact_id=?').run(survivor, losing);
  // Redirects already pointing at the losing Contact follow it, so the chain
  // stays one hop deep.
  stmt(db, 'UPDATE contact_id_redirects SET contact_id=? WHERE contact_id=?').run(survivor, losing);
  stmt(db, 'INSERT OR REPLACE INTO contact_id_redirects VALUES(?,?,?)').run(losing, survivor, now);
  stmt(db, 'DELETE FROM contacts WHERE id=?').run(losing);
}

/**
 * Forget an identity whose last source is gone: a card that was deleted, an
 * address only that card carried, an account whose data is being deleted.
 * Returns the Contacts those identities belonged to, which may now hold
 * nobody. Nothing here deletes a source record — this is derived state only.
 */
function pruneOrphanIdentities(db: Db): Set<string> {
  const dead = `NOT (${liveIdentitySql('contact_identities', db)})`;
  return db
    .transaction(() => {
      if (hasContactManagement(db)) reanchorDead(db, dead);
      const rows = stmt(db, `SELECT DISTINCT contact_id FROM contact_identities WHERE ${dead}`).all() as {
        contact_id: string;
      }[];
      // Every holder of a dead shared identity may now hold nobody either.
      if (hasContactManagement(db))
        rows.push(
          ...(stmt(
            db,
            `SELECT DISTINCT h.contact_id FROM contact_identity_holders h
   JOIN contact_identities i ON i.identity_kind=h.identity_kind AND i.identity_value=h.identity_value WHERE ${dead.replaceAll('contact_identities.', 'i.')}`,
          ).all() as { contact_id: string }[]),
        );
      if (rows.length) stmt(db, `DELETE FROM contact_identities WHERE ${dead}`).run();
      return new Set(rows.map((r) => r.contact_id));
    })
    .immediate();
}

/**
 * Keep the user's choices with the person when the identity they were tied
 * to goes (a card deleted in Contacts, a deleting Disconnect; D123): an edited
 * Contact's anchor and a placed identity's holder move from `identity` to
 * another live identity of the same Contact, its card first. With none left
 * they stay, and the details keep their own Contact (the local identity is
 * live). Call before the identity's row is deleted.
 */
export function reanchorFrom(db: Db, identity: IdentityKey): void {
  if (!hasContactManagement(db)) return;
  const alive = liveIdentitySql('contact_identities', db).replaceAll('contact_identities.', 'n.');
  const next = (local: boolean): IdentityKey | undefined => {
    const row = stmt(
      db,
      `SELECT n.identity_kind k,n.identity_value v
   FROM contact_identities o JOIN contact_identities n ON n.contact_id=o.contact_id
   WHERE o.identity_kind=? AND o.identity_value=? AND NOT (n.identity_kind=o.identity_kind AND n.identity_value=o.identity_value)
    AND n.attached_rule<>'shared' ${local ? '' : "AND n.identity_kind<>'local'"} AND (${alive})
   ORDER BY CASE n.identity_kind WHEN 'card' THEN 0 WHEN 'local' THEN 2 ELSE 1 END,n.identity_kind,n.identity_value LIMIT 1`,
    ).get(identity.kind, identity.value) as { k: IdentityKey['kind']; v: string } | undefined;
    return row ? { kind: row.k, value: row.v } : undefined;
  };
  if (
    stmt(db, 'SELECT 1 FROM contact_profiles WHERE anchor_kind=? AND anchor_value=? LIMIT 1').get(
      identity.kind,
      identity.value,
    )
  ) {
    const to = next(false);
    if (to)
      stmt(db, 'UPDATE contact_profiles SET anchor_kind=?,anchor_value=? WHERE anchor_kind=? AND anchor_value=?').run(
        to.kind,
        to.value,
        identity.kind,
        identity.value,
      );
  }
  if (
    stmt(db, 'SELECT 1 FROM contact_shares WHERE holder_kind=? AND holder_value=? LIMIT 1').get(
      identity.kind,
      identity.value,
    )
  ) {
    const to = next(true);
    if (to)
      stmt(
        db,
        'UPDATE OR REPLACE contact_shares SET holder_kind=?,holder_value=? WHERE holder_kind=? AND holder_value=?',
      ).run(to.kind, to.value, identity.kind, identity.value);
  }
}

/** reanchorFrom for every anchor or holder the prune is about to remove. */
function reanchorDead(db: Db, dead: string): void {
  for (const row of stmt(
    db,
    `SELECT identity_kind,identity_value FROM contact_identities WHERE ${dead}
   AND (EXISTS(SELECT 1 FROM contact_profiles p WHERE p.anchor_kind=contact_identities.identity_kind AND p.anchor_value=contact_identities.identity_value)
    OR EXISTS(SELECT 1 FROM contact_shares s WHERE s.holder_kind=contact_identities.identity_kind AND s.holder_value=contact_identities.identity_value))
   ORDER BY 1,2`,
  ).all() as Array<{ identity_kind: IdentityKey['kind']; identity_value: string }>)
    reanchorFrom(db, { kind: row.identity_kind, value: row.identity_value });
}

/** A Contact for a component whose every previous id went to another component. */
function mintContact(db: Db, node: Node, now: number): string {
  const id = randomUUID();
  const identity = parse(node);
  stmt(db, 'INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
    id,
    fallbackTitle(identity),
    now,
    now,
  );
  return id;
}

/**
 * A Contact is called by the best name its identities carry: a card's first.
 * With no name at all it is called by an address, phone or handle before its
 * card, so a nameless card reads as the address it holds, not "(unnamed card)".
 */
function nameContact(db: Db, contactId: string, now: number): void {
  const user = stmt(
    db,
    `SELECT display_name FROM contact_identities WHERE contact_id=? AND identity_kind='local'
      AND name_source='user' AND display_name IS NOT NULL AND attached_rule<>'shared'
     ORDER BY identity_value LIMIT 1`,
  ).get(contactId) as { display_name: string } | undefined;
  const cards = stmt(
    db,
    `SELECT s.record_id,s.projected_name FROM contact_source_cards s
      JOIN source_records r ON r.id=s.record_id JOIN source_connections c ON c.account_id=r.account_id
     WHERE s.contact_id=? AND s.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)}
     ORDER BY CASE WHEN s.source='slack' THEN 1 ELSE 0 END,s.record_id`,
  ).all(contactId) as Array<{ record_id: string; projected_name: string }>;
  const identifiers = stmt(
    db,
    `SELECT ci.card_record_id,ci.normalized_value FROM contact_card_identifiers ci
      JOIN contact_source_cards s ON s.record_id=ci.card_record_id
     WHERE s.contact_id=? AND ci.source_revision=s.source_revision`,
  ).all(contactId) as Array<{ card_record_id: string; normalized_value: string }>;
  const byCard = new Map<string, string[]>();
  for (const row of identifiers) {
    const values = byCard.get(row.card_record_id) ?? [];
    values.push(row.normalized_value);
    byCard.set(row.card_record_id, values);
  }
  const cardName = cards
    .find(
      (card) => card.projected_name.trim() && !isPlaceholderName(card.projected_name, byCard.get(card.record_id) ?? []),
    )
    ?.projected_name.trim();
  const first = stmt(
    db,
    `SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=? AND attached_rule<>'shared'
  ORDER BY CASE identity_kind WHEN 'card' THEN 1 WHEN 'local' THEN 2 ELSE 0 END,identity_kind,identity_value LIMIT 1`,
  ).get(contactId) as { identity_kind: string; identity_value: string } | undefined;
  const title =
    user?.display_name ??
    cardName ??
    (first ? fallbackTitle({ kind: first.identity_kind as IdentityKey['kind'], value: first.identity_value }) : null);
  if (!title) return;
  stmt(db, 'UPDATE contacts SET display_name=?,updated_at=? WHERE id=? AND display_name<>?').run(
    title,
    now,
    contactId,
    title,
  );
}

/** Re-title one Contact from its identities now: after the user sets or clears its name. */
export function renameContact(db: Db, contactId: string, now: number): void {
  nameContact(db, contactId, now);
}

/**
 * The evidence edges between one Contact's identities: what actually holds it
 * together. The split path uses it to work out which identities depend on the
 * one being removed and must leave with it.
 */
export function contactEvidenceEdges(
  db: Db,
  contactId: string,
): Array<{ a: IdentityKey; b: IdentityKey; rule: Exclude<AttachRule, 'root'> }> {
  const rows = stmt(
    db,
    `SELECT identity_kind,identity_value,contact_id,entity_kind,name_key,display_name,name_source,
  attached_rule,attached_to_kind,attached_to_value FROM contact_identities WHERE contact_id=? ORDER BY identity_kind,identity_value`,
  ).all(contactId) as IdentityRow[];
  const nodes = new Set<Node>(
    rows.map((r) => key({ kind: r.identity_kind as IdentityKey['kind'], value: r.identity_value })),
  );
  const sharing = loadSharing(
    db,
    nodes,
    new Map(rows.map((r) => [key({ kind: r.identity_kind as IdentityKey['kind'], value: r.identity_value }), r])),
  );
  return [
    ...loadEdges(db, nodes, rows, new Set([...sharing.placed.keys(), ...sharing.cardPhones.keys()])),
    ...sharing.sameFirstName,
  ].map((edge) => ({ a: parse(edge.a), b: parse(edge.b), rule: edge.rule }));
}

/** Follow a merged-away Contact ID to the one that survived. */
export function resolveContactId(db: Db, contactId: string): string {
  let current = contactId;
  for (let hops = 0; hops < 8; hops++) {
    const redirect = stmt(db, 'SELECT contact_id FROM contact_id_redirects WHERE old_contact_id=?').get(current) as
      { contact_id: string } | undefined;
    if (!redirect) return current;
    current = redirect.contact_id;
  }
  return current;
}
