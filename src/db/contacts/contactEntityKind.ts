/**
 * Person or service (canonical-contact-dedup).
 *
 * Two identifiers account for more than half of the imported email party rows
 * on a real profile, and both are automated senders. A Contact therefore
 * carries a kind, guessed here and correctable by the user, so the Contacts
 * list can default to people without hiding anything: a service keeps its
 * records, its history and its page.
 *
 * Precedence, strongest first:
 *   user            the user said so (contact_identity_kinds)
 *   card            a contact card holds it, so the user knows this person;
 *                   a Slack profile card of a bot or app says it is a service
 *   address-pattern the local part is one of the standard machine senders
 *   one-way-bulk    many records, only ever the sender, never a recipient
 *   person          everything else
 *
 * The kind also gates name evidence: two services that both call themselves
 * "Support Team" are not one person. The gate lives in the clustering pass,
 * not in the stored `name_key`, so marking a service a person brings its name
 * evidence back without re-importing anything.
 */
import type { Db } from '../index';
import { sourceEligibleSql } from '../source/sourceRetrieval';

/** Local parts that are a mailbox nobody reads as a person. */
export const SERVICE_LOCAL_PARTS: ReadonlySet<string> = new Set([
  'no-reply',
  'noreply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'do_not_reply',
  'noreply-dmarc',
  'mailer-daemon',
  'mailerdaemon',
  'postmaster',
  'bounce',
  'bounces',
  'notification',
  'notifications',
  'alert',
  'alerts',
  'newsletter',
  'newsletters',
  'news',
  'updates',
  'update',
  'digest',
  'billing',
  'invoices',
  'receipts',
  'payments',
  'orders',
  'order',
  'shipping',
  'support',
  'help',
  'info',
  'hello',
  'contact',
  'sales',
  'marketing',
  'team',
  'admin',
  'accounts',
  'security',
  'noc',
]);

/** Records at which sender-only traffic reads as a bulk sender rather than a person. */
export const BULK_MIN_RECORDS = 20;

const LOCAL_PART = `CASE WHEN instr(identity_value,'@')>0 THEN substr(identity_value,1,instr(identity_value,'@')-1) ELSE identity_value END`;
const SERVICE_LIST = [...SERVICE_LOCAL_PARTS].map((p) => `'${p}'`).join(',');

/**
 * Recompute every identity's kind. Idempotent, and cheap enough to run at the
 * head of each clustering pass: one statement per reason, weakest first, so
 * the strongest reason is the one left standing.
 */
export function refreshEntityKinds(db: Db): void {
  db.transaction(() => {
    db.prepare("UPDATE contact_identities SET entity_kind='person',entity_reason='person'").run();

    // one-way-bulk: seen often, never in any role but sender.
    db.prepare(
      `UPDATE contact_identities SET entity_kind='service',entity_reason='one-way-bulk'
   WHERE (identity_kind,identity_value) IN (
    SELECT p.identity_kind,p.identity_value FROM source_participant_identifiers p
    JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
    JOIN source_connections sc ON sc.account_id=r.account_id
    WHERE p.identity_kind IS NOT NULL AND p.self=0 AND p.resource=0 AND ${sourceEligibleSql('r', 'sc', 'active', db)}
    GROUP BY p.identity_kind,p.identity_value
    HAVING count(DISTINCT p.record_id)>=${BULK_MIN_RECORDS} AND sum(CASE WHEN p.role<>'sender' THEN 1 ELSE 0 END)=0)`,
    ).run();

    // address-pattern: the standard machine mailboxes.
    db.prepare(
      `UPDATE contact_identities SET entity_kind='service',entity_reason='address-pattern'
   WHERE identity_kind='email' AND lower(${LOCAL_PART}) IN (${SERVICE_LIST})`,
    ).run();

    // card: the user keeps a card for it, so it is a person unless they say otherwise.
    db.prepare(
      `UPDATE contact_identities SET entity_kind='person',entity_reason='card'
   WHERE identity_kind='card' OR (identity_kind,identity_value) IN (
    SELECT i.kind,i.normalized_value FROM contact_card_identifiers i
    JOIN contact_source_cards a ON a.record_id=i.card_record_id
    JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
    WHERE i.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)})`,
    ).run();

    // card, Slack (add-slack-source, D117): a bot or app profile is a service by its own card's word.
    if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=55').get())
      db.prepare(
        `UPDATE contact_identities SET entity_kind='service',entity_reason='card'
    WHERE (identity_kind='card' AND identity_value IN (SELECT record_id FROM slack_profiles WHERE bot=1))
     OR (identity_kind='handle' AND identity_value IN (SELECT lower(handle) FROM slack_profiles WHERE bot=1))`,
      ).run();

    // user: always last, and always wins.
    db.prepare(
      `UPDATE contact_identities SET entity_kind=(
    SELECT k.kind FROM contact_identity_kinds k
    WHERE k.identity_kind=contact_identities.identity_kind AND k.identity_value=contact_identities.identity_value),
   entity_reason='user'
   WHERE EXISTS(SELECT 1 FROM contact_identity_kinds k
    WHERE k.identity_kind=contact_identities.identity_kind AND k.identity_value=contact_identities.identity_value)`,
    ).run();
  }).immediate();
}

/**
 * SQL: is this Contact a service?
 *
 * Every identity being a service is the simple case. The second case is the
 * one a per-identity rule cannot see: a bulk sender that uses a different
 * address per message — 40 addresses of one newsletter, each seen a handful of
 * times, gathered into one Contact by the name they all carry. Judged at the
 * Contact, none of them is ever anything but a sender, and together they are
 * well past the bulk threshold.
 *
 * This is a LISTING rule, deliberately separate from `entity_kind`, which
 * gates name evidence. Feeding it back into the evidence would make such a
 * Contact merge by name, become a service, lose the name edges, split, and
 * merge again on the next pass. A user-set kind still wins.
 */
export function contactKindSql(alias = 'c', db?: Db): string {
  // Bulk evidence can disappear before clustering runs; decide it below from
  // current eligible records instead of trusting the cached bulk kind. The
  // bulk branch tests its cheap exits first (a card, then any non-sender row)
  // and counts only up to the threshold: an AND's value does not depend on its
  // order, so the kind is the same, but most Contacts never reach the count
  // (speed-up-contact-kind-rule; contacts.latency.test.ts pins the cost).
  return `(SELECT CASE
   WHEN count(*)=0 THEN 'person'
   WHEN sum(i.entity_kind='person' OR i.entity_reason='one-way-bulk')=0 THEN 'service'
   WHEN EXISTS(SELECT 1 FROM contact_identity_kinds k JOIN contact_identities ci ON ci.identity_kind=k.identity_kind
        AND ci.identity_value=k.identity_value WHERE ci.contact_id=${alias}.id) THEN 'person'
   WHEN NOT EXISTS(SELECT 1 FROM contact_identities ci WHERE ci.contact_id=${alias}.id AND ci.identity_kind='card')
    AND NOT EXISTS(SELECT 1 FROM source_participant_identifiers p
         JOIN contact_identity_holders ci ON ci.identity_kind=p.identity_kind AND ci.identity_value=p.identity_value
         JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
         JOIN source_connections sc ON sc.account_id=r.account_id
         WHERE ci.contact_id=${alias}.id AND p.self=0 AND p.resource=0 AND p.role<>'sender' AND ${sourceEligibleSql('r', 'sc', 'active', db)})
    AND (SELECT count(*) FROM (SELECT DISTINCT p.record_id FROM source_participant_identifiers p
         JOIN contact_identity_holders ci ON ci.identity_kind=p.identity_kind AND ci.identity_value=p.identity_value
         JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
         JOIN source_connections sc ON sc.account_id=r.account_id
         WHERE ci.contact_id=${alias}.id AND p.self=0 AND p.resource=0 AND ${sourceEligibleSql('r', 'sc', 'active', db)}
         LIMIT ${BULK_MIN_RECORDS}))>=${BULK_MIN_RECORDS}
    THEN 'service'
   ELSE 'person' END
  -- Brief's own local identity says nothing about the kind; a Contact the user created with no identity is a person.
  FROM contact_identities i WHERE i.contact_id=${alias}.id AND i.identity_kind<>'local')`;
}

/** Set the kind for every identity of a Contact. The user's word, stored durably. */
export function setContactKind(db: Db, contactId: string, kind: 'person' | 'service', now: number): number {
  return db
    .transaction(() => {
      const identities = db
        .prepare<[string], { identity_kind: string; identity_value: string }>(
          "SELECT identity_kind,identity_value FROM contact_identities WHERE contact_id=? AND identity_kind<>'local'",
        )
        .all(contactId);
      const write = db.prepare(
        'INSERT INTO contact_identity_kinds VALUES(?,?,?,?) ON CONFLICT(identity_kind,identity_value) DO UPDATE SET kind=excluded.kind,set_at=excluded.set_at',
      );
      for (const identity of identities) write.run(identity.identity_kind, identity.identity_value, kind, now);
      db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
      return identities.length;
    })
    .immediate();
}
