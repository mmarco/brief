/**
 * What consolidation would do to a profile, without writing to it
 * (canonical-contact-dedup, task 7.1).
 *
 * Opens the database read-only, replays the same rules the clustering pass
 * uses over whatever identities are already projected — and, for a profile
 * that has not been projected yet, over the card identifiers and participants
 * directly — then reports counts only: merges per rule, cluster sizes, how
 * many merges disagree on name, and the person/service split.
 *
 * It prints no name, address, phone number or Contact id, so its output can go
 * straight into a validation report.
 *
 *   npx tsx scripts/probe-contact-consolidation.ts [--profile <dir>]
 */
import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Kind = 'email' | 'phone' | 'handle' | 'card';
type Rule = 'user-merge' | 'same-card' | 'shared-email' | 'shared-phone' | 'same-name';
const RULE_ORDER: Record<Rule, number> = {
  'user-merge': 0,
  'same-card': 1,
  'shared-email': 2,
  'shared-phone': 3,
  'same-name': 4,
};

const GENERIC = new Set([
  'no reply',
  'do not reply',
  'no name',
  'mailer daemon',
  'customer service',
  'customer support',
  'technical support',
  'support team',
  'the team',
  'human resources',
]);
const SERVICE_LOCAL =
  /^(no-?reply|no_reply|do-?not-?reply|mailer-?daemon|postmaster|bounces?|notifications?|alerts?|newsletters?|news|updates?|digest|billing|invoices|receipts|payments|orders?|shipping|support|help|info|hello|contact|sales|marketing|team|admin|accounts|security|noc)$/;

const SEP = String.fromCharCode(1);
function fold(text: string): string[] {
  return (
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
function nameKey(name: string | null): string | null {
  if (!name) return null;
  const tokens = fold(name);
  if (tokens.length < 2) return null;
  const key = tokens.join(' ');
  return GENERIC.has(key) ? null : key;
}

const profile = (() => {
  const flag = process.argv.indexOf('--profile');
  return flag > 0 ? process.argv[flag + 1]! : join(homedir(), 'Library/Application Support/brief');
})();
const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
db.pragma('query_only=ON');

interface Node {
  key: string;
  kind: Kind;
  value: string;
  name: string | null;
  service: boolean;
}
const nodes = new Map<string, Node>();
const add = (kind: Kind, value: string, name: string | null): Node => {
  const key = `${kind}${SEP}${value}`;
  const existing = nodes.get(key);
  if (existing) {
    if (!existing.name && name) existing.name = name;
    return existing;
  }
  const service = kind === 'email' && SERVICE_LOCAL.test(value.split('@')[0] ?? '');
  const node: Node = { key, kind, value, name, service };
  nodes.set(key, node);
  return node;
};

// Cards and their identifiers.
const cards = db
  .prepare(
    `SELECT a.record_id, a.projected_name, a.source FROM contact_source_cards a
  JOIN source_records r ON r.id=a.record_id AND r.revision=a.source_revision`,
  )
  .all() as { record_id: string; projected_name: string; source: string }[];
const edges: Array<{ a: string; b: string; rule: Rule }> = [];
for (const card of cards) {
  const node = add('card', card.record_id, card.projected_name);
  const identifiers = db
    .prepare('SELECT kind,normalized_value FROM contact_card_identifiers WHERE card_record_id=?')
    .all(card.record_id) as { kind: Kind; normalized_value: string }[];
  for (const identifier of identifiers) {
    const other = add(identifier.kind, identifier.normalized_value, card.projected_name);
    edges.push({ a: node.key, b: other.key, rule: 'same-card' });
  }
}
// Participants, with the display name when the projection captured one.
const hasIdentity =
  (
    db
      .prepare("SELECT count(*) n FROM pragma_table_info('source_participant_identifiers') WHERE name='identity_kind'")
      .get() as { n: number }
  ).n > 0;
const parties = hasIdentity
  ? (db
      .prepare(
        `SELECT identity_kind kind,identity_value value,display_name name,count(*) seen,
       sum(CASE WHEN role<>'sender' THEN 1 ELSE 0 END) non_sender
     FROM source_participant_identifiers WHERE identity_kind IS NOT NULL AND self=0 AND resource=0
     GROUP BY 1,2`,
      )
      .all() as { kind: Kind; value: string; name: string | null; seen: number; non_sender: number }[])
  : (db
      .prepare(
        `SELECT kind,normalized_value value,NULL name,count(*) seen,
       sum(CASE WHEN role<>'sender' THEN 1 ELSE 0 END) non_sender
     FROM source_participant_identifiers WHERE normalized_value IS NOT NULL AND self=0 AND resource=0
     GROUP BY 1,2`,
      )
      .all() as { kind: Kind; value: string; name: string | null; seen: number; non_sender: number }[]);
for (const party of parties) {
  const node = add(party.kind, party.value, party.name);
  if (party.seen >= 20 && party.non_sender === 0 && !cardHolds(party.kind, party.value)) node.service = true;
}
function cardHolds(kind: Kind, value: string): boolean {
  return !!db
    .prepare('SELECT 1 FROM contact_card_identifiers WHERE kind=? AND normalized_value=? LIMIT 1')
    .get(kind, value);
}
// Name edges, between people only.
const byName = new Map<string, string[]>();
for (const node of nodes.values()) {
  if (node.service) continue;
  const key = nameKey(node.name);
  if (!key) continue;
  byName.set(key, [...(byName.get(key) ?? []), node.key]);
}
for (const [, bucket] of byName) {
  const sorted = [...bucket].sort();
  for (let i = 1; i < sorted.length; i++) edges.push({ a: sorted[0]!, b: sorted[i]!, rule: 'same-name' });
}

// Union-find, strongest edge first, exactly as the pass consumes them.
const parent = new Map<string, string>([...nodes.keys()].map((k) => [k, k]));
const find = (key: string): string => {
  let root = key;
  while (parent.get(root) !== root) root = parent.get(root)!;
  return root;
};
/**
 * Joins by the evidence that carried them. A card-to-card merge (the landline
 * case) travels along the two card→identifier edges rather than an edge of its
 * own, so it is counted here as card-identifier and separately below as a
 * cluster holding more than one card.
 */
const perRule: Record<Rule, number> = {
  'user-merge': 0,
  'same-card': 0,
  'shared-email': 0,
  'shared-phone': 0,
  'same-name': 0,
};
for (const edge of edges.sort((x, y) => RULE_ORDER[x.rule] - RULE_ORDER[y.rule] || x.a.localeCompare(y.a))) {
  const a = find(edge.a),
    b = find(edge.b);
  if (a === b) continue;
  parent.set(b, a);
  // The side that joined is edge.b's, exactly as the pass attributes it: a
  // card joining through an address already held elsewhere reads as sharing
  // that address; an address joining its own card reads as being on it.
  perRule[edge.rule]++;
}
const components = new Map<string, Node[]>();
for (const node of nodes.values()) {
  const root = find(node.key);
  components.set(root, [...(components.get(root) ?? []), node]);
}
const sizes = new Map<number, number>();
let nameDisagreements = 0,
  crossSource = 0,
  services = 0,
  clustersWithCards = 0,
  multiCard = 0;
const sharedValues = { email: 0, phone: 0 };
for (const members of components.values()) {
  sizes.set(members.length, (sizes.get(members.length) ?? 0) + 1);
  const names = new Set(members.map((m) => nameKey(m.name)).filter(Boolean));
  if (names.size > 1) nameDisagreements++;
  const cardSources = new Set(
    members.filter((m) => m.kind === 'card').map((m) => cards.find((c) => c.record_id === m.value)?.source),
  );
  if (cardSources.size > 1) crossSource++;
  if (members.every((m) => m.service)) services++;
  const cardMembers = members.filter((m) => m.kind === 'card');
  if (cardMembers.length) clustersWithCards++;
  if (cardMembers.length > 1) {
    multiCard++;
    // Which kind of shared value put two cards together.
    const shared = members.filter(
      (m) =>
        m.kind !== 'card' &&
        cardMembers.filter((card) =>
          db
            .prepare(
              'SELECT 1 FROM contact_card_identifiers WHERE card_record_id=? AND kind=? AND normalized_value=? LIMIT 1',
            )
            .get(card.value, m.kind, m.value),
        ).length > 1,
    );
    for (const value of shared) if (value.kind === 'email' || value.kind === 'phone') sharedValues[value.kind]++;
  }
}

console.log(
  JSON.stringify(
    {
      profile,
      identities: nodes.size,
      cards: cards.length,
      contactsToday: (db.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n,
      contactsAfter: components.size,
      joinsByEvidence: {
        'card-identifier': perRule['same-card'],
        'same-name': perRule['same-name'],
        'user-merge': perRule['user-merge'],
      },
      cardContactsToday: cards.length,
      cardContactsAfter: clustersWithCards,
      clustersHoldingSeveralCards: multiCard,
      sharedValuesThatMergedCards: sharedValues,
      clusterSizes: Object.fromEntries([...sizes].sort((a, b) => a[0] - b[0])),
      clustersOverOne: [...components.values()].filter((m) => m.length > 1).length,
      nameDisagreements,
      crossSourceClusters: crossSource,
      serviceContacts: services,
      peopleContacts: components.size - services,
    },
    null,
    2,
  ),
);
db.close();
