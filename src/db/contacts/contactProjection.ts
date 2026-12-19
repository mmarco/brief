import type { Db } from '../index';
import { stmt } from '../statements';
import type { SourceRecord } from '../source/sourceRecords';
import { getSourceRecord } from '../source/sourceRecords';
import { getSourceLifecycle } from '../source/sourceLifecycle';
import {
  readProvenancedRetrievalSource,
  RETRIEVAL_REPOSITORIES,
  type ProvenancedRetrievalRead,
} from '../source/sourceRetrieval';
import type { RetrievalIdentifier, RetrievalRead } from '../../shared/web/sourceRetrieval';
import { normalizeIdentifier } from '../../shared/node/identifiers';
import {
  ensureProjectionTarget,
  enqueueProjection,
  enumerateAccounts,
  getProjectionTarget,
  invalidateProjection,
  projectionStatus,
  type AccountEnumeration,
} from '../source/sourceProjection';
import { cardIdentity, identityFor, UNNAMED_CARD } from './contactIdentityNames';
import { fillSearchKeys, hasSearchKey, markClusterDirty, upsertIdentity } from './contactIdentities';
import { reanchorFrom } from './contactClustering';
import { settleContactDecision } from './contactSettle';
import { replaySourceProjection, type SourceProjector } from '../source/sourceProjector';
import { ownAddresses } from './ownAddresses';
import { rekeyPhoneIdentities } from './phoneRekey';
import { projectContactNameSuggestions } from './contactNameSuggestions';

export const CONTACT_TARGET = 'canonical-contacts';
// Bumped when what the projection WRITES changes, so every account is walked
// again: 'exact-card-associations-v1' captured cards and participants only;
// 'consolidated-identities-v1' also captured identities and the names they
// carry; v2 (normalize-br-mobile-ninth-digit) writes Brazilian mobiles in their
// 9-digit form, and the user's choices are re-keyed first (phoneRekey.ts).
// Teams senders (unify-teams-shared-surfaces design 10, 11) do not bump the recipe: only Teams records need new
// parties. Migration 127 queues projection work for each live Teams record, once, and the new Teams account has no
// progress row, so its records are walked; no other source is walked again.
export const CONTACT_RECIPE = 'consolidated-identities-v4-name-suggestions';
type Output = { record: SourceRecord; read: ProvenancedRetrievalRead | null };
type Identifier = { kind: 'email' | 'phone' | 'handle'; value: string };

function normalized(p: RetrievalIdentifier, region: string): Identifier | null {
  if (p.kind !== 'email' && p.kind !== 'phone') return null;
  const value = normalizeIdentifier(p.kind, p.value, region);
  return value ? { kind: p.kind, value } : null;
}
/** A card's identifier: email and phone as above; a Slack card also holds its handle (D117). */
function cardIdentifier(p: RetrievalIdentifier, region: string): Identifier | null {
  if (p.kind !== 'handle') return normalized(p, region);
  const identity = identityFor('handle', p.value, region);
  return identity && identity.kind !== 'card' && identity.kind !== 'local'
    ? { kind: identity.kind, value: identity.value }
    : null;
}
/** Cards are the address-book sources' records and Slack's profile records (D117), except the user's own profile: the user is never a Contact. */
function isCardRead(read: RetrievalRead | null): boolean {
  const m = read?.metadata;
  return (
    !!m &&
    (m.source === 'apple-contacts' ||
      m.source === 'google-contacts' ||
      (m.source === 'slack' && m.record === 'profile' && !m.self))
  );
}
function publishCard(
  db: Db,
  record: SourceRecord,
  read: RetrievalRead | null,
  generation: number,
  region: string,
  now: number,
): void {
  if (!read || !isCardRead(read)) {
    const old = stmt(db, 'SELECT contact_id,projected_name FROM contact_source_cards WHERE record_id=?').get(
      record.id,
    ) as { contact_id: string; projected_name: string } | undefined;
    stmt(db, 'DELETE FROM contact_source_cards WHERE record_id=?').run(record.id);
    // The card identity goes with the card; the addresses it held stay, because
    // the records that name them are still imported.
    // The user's details and placed identities anchored to the card move to another of the person's identities first (D123).
    reanchorFrom(db, { kind: 'card', value: record.id });
    stmt(db, "DELETE FROM contact_identities WHERE identity_kind='card' AND identity_value=?").run(record.id);
    markClusterDirty(db);
    if (old) {
      // Only retire the Contact minted by this projection, and only while it
      // still carries the card's name: a renamed Contact is the user's. The
      // Contact this card anchored may now hold addresses the card's deletion
      // does not remove, and the clustering pass retires a Contact that ends up
      // holding nothing.
      stmt(
        db,
        `DELETE FROM contacts WHERE id=? AND display_name=? AND avatar_uri IS NULL AND metadata_json IS NULL
    AND NOT EXISTS(SELECT 1 FROM contact_source_cards WHERE contact_id=?)
    AND NOT EXISTS(SELECT 1 FROM contact_identity_holders WHERE contact_id=?)`,
      ).run(old.contact_id, old.projected_name, old.contact_id, old.contact_id);
    }
    return;
  }
  const meta = read.metadata as Extract<RetrievalRead['metadata'], { identifiers: RetrievalIdentifier[] }>;
  const name = meta.displayName || UNNAMED_CARD;
  const old = stmt(db, 'SELECT contact_id,projected_name FROM contact_source_cards WHERE record_id=?').get(
    record.id,
  ) as { contact_id: string; projected_name: string } | undefined;
  // The card IS an identity, so its Contact is that identity's Contact: one
  // owner, never a second row beside it. An existing card keeps the id it had.
  const cardNode = upsertIdentity(db, cardIdentity(record.id), { name, source: 'card' }, now, old?.contact_id);
  const contactId = cardNode.contact_id;
  if (old)
    stmt(db, 'UPDATE contacts SET display_name=?,updated_at=? WHERE id=? AND display_name=?').run(
      name,
      now,
      contactId,
      old.projected_name,
    );
  stmt(
    db,
    `INSERT INTO contact_source_cards(record_id,account_id,source,contact_id,projected_name,source_revision,connection_generation,updated_at)
  VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(record_id) DO UPDATE SET projected_name=excluded.projected_name,
  source_revision=excluded.source_revision,connection_generation=excluded.connection_generation,updated_at=excluded.updated_at`,
  ).run(record.id, record.account_id, record.kind, contactId, name, record.revision, generation, now);
  stmt(db, 'DELETE FROM contact_card_identifiers WHERE card_record_id=?').run(record.id);
  const insert = stmt(db, 'INSERT INTO contact_card_identifiers VALUES(?,?,?,?,?)');
  const next: Identifier[] = [];
  meta.identifiers.forEach((party, ordinal) => {
    const item = cardIdentifier(party, region);
    if (!item) return;
    insert.run(record.id, ordinal, item.kind, item.value, record.revision);
    next.push(item);
  });
  // Each identifier on the card is an identity too, carrying the card's name.
  for (const item of next) upsertIdentity(db, item, { name, source: 'card' }, now);
}
function publishParties(
  db: Db,
  record: SourceRecord,
  read: RetrievalRead | null,
  generation: number,
  region: string,
  now: number,
  own: ReadonlySet<string>,
  createIdentities: boolean,
): void {
  stmt(db, 'DELETE FROM source_participant_identifiers WHERE record_id=?').run(record.id);
  markClusterDirty(db);
  if (!read || !('participants' in read.metadata)) return;
  const insert = stmt(
    db,
    `INSERT INTO source_participant_identifiers
  (record_id,ordinal,role,kind,value,normalized_value,source_timestamp,source_context,self,resource,source_revision,connection_generation,display_name,identity_kind,identity_value)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  read.metadata.participants.forEach((party, ordinal) => {
    const item = normalized(party, region);
    // The user's own Google addresses are self in every source, whichever
    // account imported the record (add-multiple-google-accounts): mail parties
    // carry no self flag of their own.
    const self = (party.self ?? false) || (item?.kind === 'email' && own.has(item.value)),
      resource = party.resource ?? false;
    // Self and resource parties are readable in place and never become a person.
    const identity = self || resource ? null : identityFor(party.kind, party.value, region);
    insert.run(
      record.id,
      ordinal,
      party.role,
      party.kind,
      party.value,
      item?.value ?? null,
      read.timestamp,
      read.context,
      Number(self),
      Number(resource),
      record.revision,
      generation,
      party.name,
      identity?.kind ?? null,
      identity?.value ?? null,
    );
    if (identity && createIdentities) upsertIdentity(db, identity, { name: party.name, source: 'record' }, now);
  });
}
/**
 * What the Contact projection reads of a record: its provenanced read, or null for exactly the documented cases where
 * nothing is projected (its outputs are withdrawn): a registry tombstone with nothing retained, a record whose Delete
 * from Brief was accepted, or a Deleted at source record with no retained version. A registry-live, current record
 * with no source read is an inconsistency: it throws (and retries) rather than silently withdrawing its parties.
 */
function contactRead(db: Db, record: SourceRecord): ProvenancedRetrievalRead | null {
  const read = readProvenancedRetrievalSource(db, record);
  if (read) return read;
  if (record.state === 'live' && (getSourceLifecycle(db, record.id)?.state ?? 'current') === 'current')
    throw Error('source-registry-inconsistent');
  return null;
}
function projector(
  db: Db,
  region: string,
  now: () => number,
  ownAddresses: ReadonlySet<string>,
  published: () => void,
): SourceProjector<Output> {
  // Migration fixtures project their original schema before opening it with the
  // current build. Name suggestions only exist after 071, so keep that earlier
  // projection usable without creating a partial suggestion schema.
  const nameSuggestionTables =
    (
      stmt(
        db,
        "SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('contact_name_suggestions','contact_name_suggestion_evidence')",
      ).get() as { n: number }
    ).n === 2;
  return {
    id: CONTACT_TARGET,
    recipe: CONTACT_RECIPE,
    // The one read (task 13.1): the record row and its sanitized read, taken together.
    // A record retained Deleted at source (retain-deleted-source-records) reads its last acquired version: its parties
    // stay at the registry's current revision for Search's Contact leg (sourceEligibleSql 'retrieval'), while every
    // active Contact reader still sees only registry-live, source-current records.
    read(own, record) {
      return { record, read: contactRead(own, record) };
    },
    readDeleted(own, record) {
      return { record, read: contactRead(own, record) };
    },
    async compute(value, work) {
      if (value) return value;
      const record = getSourceRecord(db, work.record_id);
      if (!record) throw Error('missing-source-record');
      return { record, read: null } satisfies Output;
    },
    publish(own, raw, work) {
      const { record, read } = raw as Output;
      // Historical evidence is never current card recognition: a retained card is withdrawn like a deleted one, and a
      // retained record's parties create no identity (only those it already reached keep it).
      const retained = read?.sourceStatus.state === 'deleted-at-source';
      // A Slack record is a card when it is a profile; a deleted one may have been either, so both are cleared.
      const card =
        record.kind === 'apple-contacts' ||
        record.kind === 'google-contacts' ||
        (record.kind === 'slack' &&
          (read === null || (read.metadata.source === 'slack' && read.metadata.record === 'profile')));
      if (card) publishCard(own, record, retained ? null : read, work.connection_generation, region, now());
      if (!card || (record.kind === 'slack' && read === null))
        publishParties(own, record, read, work.connection_generation, region, now(), ownAddresses, !retained);
      if (nameSuggestionTables) projectContactNameSuggestions(own, record);
      stmt(
        own,
        `INSERT INTO contact_projection_progress(account_id,connection_generation,last_success_at)
    VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET last_success_at=excluded.last_success_at`,
      ).run(record.account_id, work.connection_generation, now());
    },
    committed: published,
  };
}
/**
 * The Contacts target's per-account progress: an account never walked, one
 * whose source generation changed while work was queued (so obsolete jobs
 * cannot leave it unprojected), or one a recipe change reset, is walked again.
 */
const CONTACT_ACCOUNTS: AccountEnumeration = {
  next(db) {
    const account = stmt(
      db,
      `SELECT a.id,c.generation,p.connection_generation old_generation,p.after_record_id
   FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
   LEFT JOIN contact_projection_progress p ON p.account_id=a.id
   WHERE p.account_id IS NULL OR p.connection_generation<>c.generation OR p.enumerated=0
   ORDER BY a.id LIMIT 1`,
    ).get() as
      { id: string; generation: number; old_generation: number | null; after_record_id: string | null } | undefined;
    if (!account) return undefined;
    return {
      accountId: account.id,
      generation: account.generation,
      after: account.old_generation === account.generation ? (account.after_record_id ?? '') : '',
    };
  },
  advance(db, account, after, done) {
    stmt(
      db,
      `INSERT INTO contact_projection_progress(account_id,connection_generation,after_record_id,enumerated)
   VALUES(?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET connection_generation=excluded.connection_generation,
   after_record_id=excluded.after_record_id,enumerated=excluded.enumerated`,
    ).run(account.accountId, account.generation, after, Number(done));
  },
};
/** One bounded page of per-account enumeration (the shared mechanism). Returns whether an account was still enumerating. */
export function enumerateContactAccount(db: Db, limit = 100): boolean {
  return enumerateAccounts(db, CONTACT_TARGET, CONTACT_ACCOUNTS, limit);
}
/**
 * Move a target written by an older recipe onto this one: re-enumerate every
 * account and replay it. Nothing is cleared — publishing is idempotent, and
 * the rows hold Contact identities that saved Briefs and citations point at.
 */
function settleRecipe(db: Db): void {
  const target = stmt(db, 'SELECT recipe FROM source_projection_targets WHERE id=?').get(CONTACT_TARGET) as
    { recipe: string } | undefined;
  if (target && target.recipe !== CONTACT_RECIPE)
    invalidateProjection(db, CONTACT_TARGET, CONTACT_RECIPE, (own) => {
      rekeyPhoneIdentities(own);
      stmt(own, "UPDATE contact_projection_progress SET enumerated=0,after_record_id=''").run();
      markClusterDirty(own);
      if (stmt(own, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_recognition_state'").get())
        stmt(
          own,
          'UPDATE contact_recognition_state SET recipe=?,complete=0,revision=revision+1,updated_at=? WHERE id=1',
        ).run(CONTACT_RECIPE, Date.now());
    });
  ensureProjectionTarget(db, CONTACT_TARGET, CONTACT_RECIPE);
}

/**
 * The user's own addresses changed since the projection last applied them (a
 * Google account was added, or its data deleted): queue every record that
 * mentions an address that joined or left the set, so its parties are
 * published again as self or as a person, and remember the new set. Replay is
 * ordinary projection work, so quit and relaunch resume it, and the queued
 * work is what Settings counts as pending. On an upgraded profile the applied
 * set starts empty, so the first pass takes the user's existing address out
 * of Contacts.
 * gstack-shortcut(dec-040a3261): one transaction per change, unpaged; the cost
 * is bounded by the user's own mail volume. Page it (as enumerateAccounts
 * does) if a real profile shows a stall.
 */
export function settleOwnAddresses(db: Db): string[] {
  // Historical migration fixtures run the Contact pass before 040; a stamped
  // profile with a missing table still throws.
  if (!stmt(db, 'SELECT 1 FROM schema_migrations WHERE version=40').get()) return [];
  return db
    .transaction(() => {
      const current = new Set(ownAddresses(db));
      const applied = new Set(
        (stmt(db, 'SELECT address FROM contact_own_addresses').all() as Array<{ address: string }>).map(
          (r) => r.address,
        ),
      );
      const changed = [...current]
        .filter((a) => !applied.has(a))
        .concat([...applied].filter((a) => !current.has(a)))
        .sort();
      if (!changed.length) return changed;
      const target = getProjectionTarget(db, CONTACT_TARGET);
      const records = stmt(
        db,
        `SELECT DISTINCT p.record_id,c.generation FROM source_participant_identifiers p
   JOIN source_records r ON r.id=p.record_id JOIN source_connections c ON c.account_id=r.account_id
   WHERE p.kind='email' AND p.normalized_value=?`,
      );
      for (const address of changed)
        for (const row of records.all(address) as Array<{ record_id: string; generation: number }>) {
          const record = getSourceRecord(db, row.record_id);
          if (record) enqueueProjection(db, record, row.generation, target);
        }
      stmt(db, 'DELETE FROM contact_own_addresses').run();
      const insert = stmt(db, 'INSERT INTO contact_own_addresses(address) VALUES(?)');
      for (const address of current) insert.run(address);
      markClusterDirty(db);
      return changed;
    })
    .immediate();
}

/** One bounded pass in the backfill utility connection. */
export async function stepContactProjection(db: Db, region: string, signal?: AbortSignal): Promise<boolean> {
  let changed = false;
  settleRecipe(db);
  settleOwnAddresses(db);
  enumerateContactAccount(db, 100);
  await replaySourceProjection(
    db,
    RETRIEVAL_REPOSITORIES,
    projector(db, region, Date.now, new Set(ownAddresses(db)), () => {
      changed = true;
    }),
    { maxAttempts: 5, delayMs: 1000, maxDelayMs: 60000, budget: 100, now: Date.now },
    signal,
  );
  if (signal?.aborted) return changed;
  fillSearchKeys(db);
  if (signal?.aborted) return changed;
  // A choice the user made on a phone's old form while the records were being
  // re-derived follows it before clustering prunes that form (idempotent; a few small tables).
  db.transaction(() => rekeyPhoneIdentities(db)).immediate();
  // Consolidation runs after the record work, so a pass always leaves the
  // Contacts consistent with the identities it just wrote. It settles what the
  // user's decisions owe, a merge's fold included, so a fold whose work was lost
  // with a quit completes on the next launch (complete-uat-ws04-contacts-groups D6).
  const cluster = settleContactDecision(db, Date.now());
  const clusterState = stmt(db, 'SELECT dirty,refused FROM contact_cluster_state WHERE id=1').get() as
    { dirty: number; refused: number } | undefined;
  if (
    !cluster.refused &&
    !cluster.stale &&
    projectionStatus(db, CONTACT_TARGET) === 'current' &&
    contactProjectionStatus(db).pending === 0 &&
    clusterState?.dirty === 0 &&
    clusterState.refused === 0 &&
    stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_recognition_state'").get()
  )
    stmt(
      db,
      'UPDATE contact_recognition_state SET recipe=?,complete=1,revision=revision+1,updated_at=? WHERE id=1 AND (recipe<>? OR complete=0)',
    ).run(CONTACT_RECIPE, Date.now(), CONTACT_RECIPE);
  return changed || cluster.nodes > 0;
}
export function contactProjectionStatus(db: Db): { pending: number; targetPhase: string } {
  const target = getProjectionTarget(db, CONTACT_TARGET);
  const accounts = (
    stmt(
      db,
      `SELECT count(*) n FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
  LEFT JOIN contact_projection_progress p ON p.account_id=a.id
  WHERE p.account_id IS NULL OR p.connection_generation<>c.generation OR p.enumerated=0`,
    ).get() as { n: number }
  ).n;
  // Identities still without a search key (an upgraded profile) keep the pass
  // running at the busy cadence until the fill is done.
  const keys = hasSearchKey(db)
    ? (stmt(db, 'SELECT count(*) n FROM contact_identities WHERE search_key IS NULL').get() as { n: number }).n
    : 0;
  const pending = accounts + keys;
  return { pending, targetPhase: target.phase };
}
