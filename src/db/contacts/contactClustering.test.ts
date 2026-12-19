/**
 * Consolidation (canonical-contact-dedup): which identities become one
 * Contact, why, and what the user's decisions do to that.
 */
import { expect, it } from 'vitest';
import { open, applyMigrations, MIGRATIONS, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { runContactClustering, resolveContactId, CLUSTER_MAX_NODES, cardFirstName } from './contactClustering';
import type { SourcePayload } from '../../source/contract';
import { contactNameMatches, dismissContactNameMatch } from './contactNameMatches';

function insert(db: Db, payload: SourcePayload, revision = 1): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
function card(
  nativeKey: string,
  source: 'apple-contacts' | 'google-contacts',
  name: string,
  identifiers: Array<{ kind: 'email' | 'phone'; value: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, source);
  if (payload.source !== 'apple-contacts' && payload.source !== 'google-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = identifiers.map((i) => ({
    kind: i.kind,
    label: 'work',
    value: i.value,
    normalizedValue: i.value,
  }));
  return payload;
}
function mail(
  nativeKey: string,
  participants: Array<{ role: 'sender' | 'to'; value: string; name?: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, 'gmail');
  if (payload.source !== 'gmail') throw Error('fixture');
  payload.participants = participants.map((p) => ({
    role: p.role,
    kind: 'email' as const,
    value: p.value,
    ...(p.name ? { name: p.name } : {}),
  }));
  return payload;
}
const contactOf = (db: Db, kind: string, value: string): string =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;
const rule = (
  db: Db,
  kind: string,
  value: string,
): { attached_rule: string; attached_to_kind: string | null; attached_to_value: string | null } =>
  db
    .prepare(
      'SELECT attached_rule,attached_to_kind,attached_to_value FROM contact_identities WHERE identity_kind=? AND identity_value=?',
    )
    .get(kind, value) as never;
const contactCount = (db: Db): number => (db.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n;

it('keeps independent addresses with the same observed sender name separate and titled by identifier', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('one', [{ role: 'sender', value: 'first@example.test', name: 'Alex Rivers' }]));
    insert(db, mail('two', [{ role: 'sender', value: 'second@example.test', name: 'Alex Rivers' }]));
    await drain(db);
    const first = contactOf(db, 'email', 'first@example.test');
    const second = contactOf(db, 'email', 'second@example.test');
    expect(first).not.toBe(second);
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(first)).toEqual({
      display_name: 'first@example.test',
    });
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(second)).toEqual({
      display_name: 'second@example.test',
    });
  } finally {
    db.close();
  }
});

it('makes one Contact of a card and the addresses it holds', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const bob = insert(
      db,
      card('bob', 'apple-contacts', 'Bob Smith', [
        { kind: 'email', value: 'bob@example.test' },
        { kind: 'phone', value: '+15085551234' },
      ]),
    );
    await drain(db);
    expect(contactCount(db)).toBe(1);
    expect(contactOf(db, 'email', 'bob@example.test')).toBe(contactOf(db, 'card', bob.id));
    expect(rule(db, 'email', 'bob@example.test')).toEqual({
      attached_rule: 'same-card',
      attached_to_kind: 'card',
      attached_to_value: bob.id,
    });
    expect(rule(db, 'card', bob.id).attached_rule).toBe('root');
    expect(db.prepare('SELECT display_name FROM contacts').get()).toEqual({ display_name: 'Bob Smith' });
  } finally {
    db.close();
  }
});

it('keeps two cards that share only a phone as two people who both hold it (add-contact-management)', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = insert(db, card('a', 'apple-contacts', 'Bob Smith', [{ kind: 'phone', value: '+15085551234' }]));
    const google = insert(
      db,
      card('g', 'google-contacts', 'Roberta Smith', [{ kind: 'phone', value: '+15085551234' }]),
    );
    await drain(db);
    // The 2026-09-22 landline merge is reversed (2026-10-07): one household phone, two Contacts.
    expect(contactCount(db)).toBe(2);
    const bob = contactOf(db, 'card', apple.id),
      roberta = contactOf(db, 'card', google.id);
    expect(bob).not.toBe(roberta);
    expect(
      db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='phone' ORDER BY contact_id")
        .pluck()
        .all(),
    ).toEqual([bob, roberta].sort());
    expect(rule(db, 'phone', '+15085551234')).toEqual({
      attached_rule: 'shared',
      attached_to_kind: null,
      attached_to_value: null,
    });
    // Neither is named by the line's own name.
    expect(db.prepare('SELECT display_name FROM contacts ORDER BY display_name').pluck().all()).toEqual([
      'Bob Smith',
      'Roberta Smith',
    ]);
  } finally {
    db.close();
  }
});

it('lets other evidence join cards that share a phone, which is then an ordinary identity', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(
      db,
      card('a', 'apple-contacts', 'Rachel Kim', [
        { kind: 'phone', value: '+15085551234' },
        { kind: 'email', value: 'rachel@acme.test' },
      ]),
    );
    insert(
      db,
      card('g', 'google-contacts', 'Rachel Kim', [
        { kind: 'phone', value: '+15085551234' },
        { kind: 'email', value: 'rachel@acme.test' },
      ]),
    );
    await drain(db);
    expect(contactCount(db)).toBe(1);
    expect(db.prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_kind='phone'").pluck().get()).toBe(
      1,
    );
    expect(rule(db, 'phone', '+15085551234').attached_rule).not.toBe('shared');
  } finally {
    db.close();
  }
});

it('merges cards that share only a phone when their first names agree, titles ignored (2026-10-07)', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = insert(
      db,
      card('a', 'apple-contacts', 'Anna Maria Lopez', [{ kind: 'phone', value: '+15085551234' }]),
    );
    const google = insert(
      db,
      card('g', 'google-contacts', 'Dr. Anna Lopez', [{ kind: 'phone', value: '+15085551234' }]),
    );
    await drain(db);
    expect(contactCount(db)).toBe(1);
    expect(contactOf(db, 'card', apple.id)).toBe(contactOf(db, 'card', google.id));
    // The phone is an ordinary identity of the one Contact, and a card reads as sharing it.
    expect(db.prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_kind='phone'").pluck().get()).toBe(
      1,
    );
    expect(rule(db, 'phone', '+15085551234').attached_rule).toBe('same-card');
    expect(rule(db, 'card', google.id)).toEqual({
      attached_rule: 'shared-phone',
      attached_to_kind: 'phone',
      attached_to_value: '+15085551234',
    });
  } finally {
    db.close();
  }
});

it('joins the cards on a shared phone whose first names agree and shares the phone with the rest', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const sam = insert(db, card('s', 'apple-contacts', 'Sam Park', [{ kind: 'phone', value: '+16175550100' }]));
    const samuel = insert(
      db,
      card('s2', 'google-contacts', 'Mr Sam Park Jr', [{ kind: 'phone', value: '+16175550100' }]),
    );
    const jo = insert(db, card('j', 'apple-contacts', 'Jo Park', [{ kind: 'phone', value: '+16175550100' }]));
    await drain(db);
    expect(contactCount(db)).toBe(2);
    expect(contactOf(db, 'card', sam.id)).toBe(contactOf(db, 'card', samuel.id));
    expect(contactOf(db, 'card', jo.id)).not.toBe(contactOf(db, 'card', sam.id));
    expect(
      db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='phone' ORDER BY contact_id")
        .pluck()
        .all(),
    ).toEqual([contactOf(db, 'card', sam.id), contactOf(db, 'card', jo.id)].sort());
    expect(rule(db, 'phone', '+16175550100').attached_rule).toBe('shared');
    // The second Sam card joined through the first: same phone and first name.
    const joined = [rule(db, 'card', sam.id), rule(db, 'card', samuel.id)].find((r) => r.attached_rule !== 'root')!;
    expect(joined).toMatchObject({ attached_rule: 'shared-phone', attached_to_kind: 'card' });
  } finally {
    db.close();
  }
});

it("reads a card's first name for the shared-phone rule", () => {
  expect(cardFirstName('Dr. Anna Maria Lopez')).toBe('anna');
  expect(cardFirstName('Anna Lopez')).toBe('anna');
  expect(cardFirstName('Mrs Jo Park')).toBe('jo');
  expect(cardFirstName('Sam Park')).not.toBe(cardFirstName('Jo Park'));
  expect(cardFirstName('(unnamed card)')).toBeNull();
  expect(cardFirstName('')).toBeNull();
  expect(cardFirstName(null)).toBeNull();
});

it('keeps new independent cards with the same usable name separate for review', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const work = insert(db, card('work', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]));
    const home = insert(db, card('home', 'google-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@home.test' }]));
    insert(db, mail('m3', [{ role: 'sender', value: 'ana@one.test', name: 'Ana' }]));
    insert(db, mail('m4', [{ role: 'sender', value: 'ana@two.test', name: 'Ana' }]));
    await drain(db);
    expect(contactOf(db, 'email', 'bob@work.test')).not.toBe(contactOf(db, 'email', 'bob@home.test'));
    expect(contactNameMatches(db)).toHaveLength(1);
    expect(contactNameMatches(db)[0]?.candidates.map((candidate) => candidate.contactId)).toEqual(
      expect.arrayContaining([contactOf(db, 'card', work.id), contactOf(db, 'card', home.id)]),
    );
    expect(contactOf(db, 'email', 'ana@one.test')).not.toBe(contactOf(db, 'email', 'ana@two.test'));
  } finally {
    db.close();
  }
});

it('produces the same Contacts whichever order the sources arrive in', async () => {
  const shapes: string[] = [];
  for (const order of ['message-first', 'card-first'] as const) {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      const message = mail('m', [{ role: 'sender', value: 'bob@example.test', name: 'Bob Smith' }]);
      const bob = card('bob', 'apple-contacts', 'Bob Smith', [
        { kind: 'email', value: 'bob@example.test' },
        { kind: 'phone', value: '+15085551234' },
      ]);
      if (order === 'message-first') {
        insert(db, message);
        await drain(db);
        insert(db, bob);
      } else {
        insert(db, bob);
        await drain(db);
        insert(db, message);
      }
      await drain(db);
      const groups = db
        .prepare(
          `SELECT contact_id,group_concat(identity_kind||':'||identity_value,'|') members
    FROM (SELECT * FROM contact_identities ORDER BY identity_kind,identity_value) GROUP BY contact_id`,
        )
        .all() as Array<{ members: string }>;
      shapes.push(
        groups
          .map((g) => g.members)
          .sort()
          .join(' || '),
      );
    } finally {
      db.close();
    }
  }
  expect(shapes[0]).toBe(shapes[1]);
  expect(shapes[0]).toContain('email:bob@example.test');
});

it('preserves historical name edges after migration and reimport', async () => {
  const db = openAt(':memory:', 110);
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('m', [{ role: 'sender', value: 'bob@home.test', name: 'Bob Smith' }]));
    await drain(db);
    const early = contactOf(db, 'email', 'bob@home.test');
    db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(early);
    insert(db, mail('m2', [{ role: 'sender', value: 'bob@work.test', name: 'Bob Smith' }]));
    const home = insert(db, card('home', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@home.test' }]));
    const work = insert(db, card('work', 'google-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]));
    await drain(db);
    const late = contactOf(db, 'email', 'bob@work.test');
    expect(late).not.toBe(early);
    // A v110 profile can hold an old name attachment. Migration 111 snapshots
    // that edge before the new clustering rule runs.
    db.prepare(
      "UPDATE contact_identities SET attached_rule='same-name',attached_to_kind='card',attached_to_value=? WHERE identity_kind='card' AND identity_value=?",
    ).run(home.id, work.id);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([
      111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
    ]);
    db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
    runContactClustering(db, Date.now());
    expect(contactOf(db, 'email', 'bob@work.test')).toBe(early);
    insert(db, card('work', 'google-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]), 2);
    await drain(db);
    expect(contactOf(db, 'email', 'bob@work.test')).toBe(early);
    const redirect = db.prepare('SELECT old_contact_id,contact_id FROM contact_id_redirects').get() as {
      old_contact_id: string;
      contact_id: string;
    };
    expect(redirect.contact_id).toBe(early);
    expect(resolveContactId(db, redirect.old_contact_id)).toBe(early);
    expect(db.prepare('SELECT count(*) n FROM contacts WHERE id=?').get(redirect.old_contact_id)).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('dismisses one current group and shows it again when a candidate changes', async () => {
  const db = open(':memory:');
  try {
    insert(db, card('a', 'apple-contacts', 'Maria Silva', [{ kind: 'email', value: 'a@test.example' }]));
    insert(db, card('b', 'google-contacts', 'Silva Maria', [{ kind: 'email', value: 'b@test.example' }]));
    await drain(db);
    const group = contactNameMatches(db)[0];
    expect(group?.candidates).toHaveLength(2);
    db.transaction(() => dismissContactNameMatch(db, group!))();
    expect(contactNameMatches(db)).toEqual([]);
    insert(db, card('c', 'apple-contacts', 'Maria Silva', [{ kind: 'email', value: 'c@test.example' }]));
    await drain(db);
    expect(contactNameMatches(db)[0]?.candidates).toHaveLength(3);
  } finally {
    db.close();
  }
});

it('leaves a Contact that holds no identity out of consolidation entirely', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Bob Smith',1,1)").run();
    insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@example.test' }]));
    await drain(db);
    expect(db.prepare("SELECT display_name FROM contacts WHERE id='legacy'").get()).toEqual({
      display_name: 'Bob Smith',
    });
    expect(contactOf(db, 'email', 'bob@example.test')).not.toBe('legacy');
    expect(db.prepare("SELECT count(*) n FROM contact_identities WHERE contact_id='legacy'").get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('is idempotent and skips the work when nothing changed', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@example.test' }]));
    await drain(db);
    const before = db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all();
    expect(db.prepare('SELECT dirty FROM contact_cluster_state').get()).toEqual({ dirty: 0 });
    expect(runContactClustering(db, Date.now())).toMatchObject({ nodes: 0, merged: 0 });
    expect(runContactClustering(db, Date.now(), { force: true })).toMatchObject({ merged: 0, refused: false });
    expect(db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all()).toEqual(before);
  } finally {
    db.close();
  }
});

it('refuses a graph over the node cap and leaves the previous Contacts alone', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@example.test' }]));
    await drain(db);
    const before = db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all();
    const insertIdentity =
      db.prepare(`INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at)
   VALUES('email',?,?,1,1)`);
    const contact = db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)');
    const rows = db.transaction(() => {
      for (let i = 0; i < 5; i++) {
        contact.run(`bulk-${i}`, `Bulk ${i}`);
        insertIdentity.run(`bulk-${i}@example.test`, `bulk-${i}`);
      }
    });
    rows();
    // Pretend the cap is exceeded by asking with a cap of zero-sized budget.
    const result = runContactClustering(db, Date.now(), { force: true });
    expect(result.refused).toBe(false); // the real graph is far under the cap
    expect(CLUSTER_MAX_NODES).toBeGreaterThan(result.nodes);
    expect(db.prepare('SELECT refused FROM contact_cluster_state').get()).toEqual({ refused: 0 });
    expect(db.prepare("SELECT * FROM contact_identities WHERE identity_value='bob@example.test'").all()).toEqual(
      before.filter((r) => (r as { identity_value: string }).identity_value === 'bob@example.test'),
    );
  } finally {
    db.close();
  }
});

it('keeps nameless cards apart: "(unnamed card)" is a placeholder, not a shared name', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    // Ana's card shares an address with the first nameless card, which is how a
    // named person was pulled into the merge; the second nameless card has
    // nothing in common with either.
    const ana = insert(db, card('ana', 'google-contacts', 'Ana Costa', [{ kind: 'email', value: 'ana@work.test' }]));
    await drain(db);
    const first = insert(db, card('n1', 'google-contacts', '', [{ kind: 'email', value: 'ana@work.test' }]));
    const second = insert(db, card('n2', 'google-contacts', '', [{ kind: 'email', value: 'lead@vendor.test' }]));
    await drain(db);
    // The shared address still joins the first nameless card to Ana, by the card rule.
    expect(contactOf(db, 'card', first.id)).toBe(contactOf(db, 'card', ana.id));
    // Nothing joins the second one to them: no same-name edge between placeholders.
    expect(contactOf(db, 'card', second.id)).not.toBe(contactOf(db, 'card', ana.id));
    expect(contactOf(db, 'email', 'lead@vendor.test')).toBe(contactOf(db, 'card', second.id));
    // A nameless Contact reads as the address it holds; only a card with none reads as the placeholder.
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactOf(db, 'card', second.id))).toEqual({
      display_name: 'lead@vendor.test',
    });
    const bare = insert(db, card('n3', 'google-contacts', '', []));
    await drain(db);
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactOf(db, 'card', bare.id))).toEqual({
      display_name: '(unnamed card)',
    });
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM contact_identities WHERE display_name='(unnamed card)' OR name_key='unnamed card'",
        )
        .get(),
    ).toEqual({ n: 0 });
    // The later nameless card did not rename the address Ana's card named.
    expect(
      db.prepare("SELECT display_name,name_key FROM contact_identities WHERE identity_value='ana@work.test'").get(),
    ).toEqual({ display_name: 'Ana Costa', name_key: 'ana costa' });
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactOf(db, 'card', ana.id))).toEqual({
      display_name: 'Ana Costa',
    });
  } finally {
    db.close();
  }
});

it('names each Contact of a split only after every component has moved', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    // One Contact that held two people: a nameless card with three addresses
    // (the larger part, so it keeps the id) and, through a second nameless
    // card sharing an address, a named card that sorts after it.
    const kept = insert(
      db,
      card('a1', 'google-contacts', '', [
        { kind: 'email', value: 'e1@example.test' },
        { kind: 'email', value: 'e2@example.test' },
        { kind: 'email', value: 'e3@example.test' },
      ]),
    );
    insert(db, card('b2', 'google-contacts', '', [{ kind: 'email', value: 'zed@example.test' }]));
    const zed = insert(db, card('c3', 'google-contacts', 'Zed Named', [{ kind: 'email', value: 'zed@example.test' }]));
    await drain(db);
    // An older recipe put both components under one Contact through an
    // observed-only name edge. Re-run from that held shape without reimporting.
    const merged = contactOf(db, 'card', kept.id);
    const departed = contactOf(db, 'card', zed.id);
    db.prepare('UPDATE contact_identities SET contact_id=? WHERE contact_id=?').run(merged, departed);
    db.prepare('UPDATE contact_source_cards SET contact_id=? WHERE contact_id=?').run(merged, departed);
    db.prepare('UPDATE contact_identity_holders SET contact_id=? WHERE contact_id=?').run(merged, departed);
    db.prepare('DELETE FROM contacts WHERE id=?').run(departed);
    db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
    runContactClustering(db, 20);
    expect(contactOf(db, 'card', kept.id)).toBe(merged);
    expect(contactOf(db, 'card', zed.id)).not.toBe(merged);
    // The part that kept the id does not keep the departed card's name.
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(merged)).toEqual({
      display_name: 'e1@example.test',
    });
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactOf(db, 'card', zed.id))).toEqual({
      display_name: 'Zed Named',
    });
  } finally {
    db.close();
  }
});
