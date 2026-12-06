/**
 * The user's decisions (canonical-contact-dedup): a split that stays split, a
 * merge with no supporting evidence, and undo.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { runContactClustering } from './contactClustering';
import {
  splitContactIdentity,
  mergeContacts,
  undoContactDecision,
  listContactDecisions,
  ContactDecisionError,
  previewContactMerge,
  recordContactMerge,
  recordContactUndo,
  settleContactDecision,
  type ContactDecision,
  type ContactDecisionVersion,
} from './contactDecisions';
import { getContact } from './contacts';
import { createContact } from './contactShares';
import { contactDetailsRevision, deleteContact, resetContactDetails, updateContactProfile } from './contactProfiles';
import type { SourcePayload } from '../../source/contract';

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
    label: 'home',
    value: i.value,
    normalizedValue: i.value,
  }));
  return payload;
}
const contactOf = (db: Db, kind: string, value: string): string =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;

it('breaks up a shared-address merge for good', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const bob = insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'home@smith.test' }]));
    const kid = insert(
      db,
      card('kid', 'apple-contacts', 'Sam Smith', [
        { kind: 'email', value: 'home@smith.test' },
        { kind: 'email', value: 'sam@example.test' },
      ]),
    );
    await drain(db);
    expect(contactOf(db, 'card', bob.id)).toBe(contactOf(db, 'card', kid.id));

    const together = contactOf(db, 'card', bob.id);
    const after = splitContactIdentity(db, together, { kind: 'card', value: kid.id }, Date.now());
    expect(after).not.toBe(together);
    expect(contactOf(db, 'card', kid.id)).not.toBe(contactOf(db, 'card', bob.id));
    // Sam keeps the address only Sam's card holds; Bob keeps the one he was found by.
    expect(contactOf(db, 'email', 'sam@example.test')).toBe(contactOf(db, 'card', kid.id));

    // Reimporting both cards does not put them back together.
    insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'home@smith.test' }]), 2);
    insert(
      db,
      card('kid', 'apple-contacts', 'Sam Smith', [
        { kind: 'email', value: 'home@smith.test' },
        { kind: 'email', value: 'sam@example.test' },
      ]),
      2,
    );
    await drain(db);
    expect(contactOf(db, 'card', kid.id)).not.toBe(contactOf(db, 'card', bob.id));

    // A full rebuild of the derived clustering does not either.
    runContactClustering(db, Date.now(), { force: true });
    expect(contactOf(db, 'card', kid.id)).not.toBe(contactOf(db, 'card', bob.id));
  } finally {
    db.close();
  }
});

it('merges two Contacts that share nothing, and undo puts them back', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const one = insert(db, card('one', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]));
    const two = insert(
      db,
      card('two', 'google-contacts', 'Roberto Silva', [{ kind: 'email', value: 'rob@home.test' }]),
    );
    await drain(db);
    const left = contactOf(db, 'card', one.id),
      right = contactOf(db, 'card', two.id);
    expect(left).not.toBe(right);

    const survivor = mergeContacts(db, left, right, Date.now());
    expect(contactOf(db, 'card', one.id)).toBe(survivor);
    expect(contactOf(db, 'card', two.id)).toBe(survivor);
    // One of the two cards anchors the Contact; the other reports the merge.
    const rules = [one, two].map(
      (r) =>
        (
          db
            .prepare('SELECT attached_rule FROM contact_identities WHERE identity_kind=? AND identity_value=?')
            .get('card', r.id) as { attached_rule: string }
        ).attached_rule,
    );
    expect(rules.slice().sort()).toEqual(['root', 'user-merge']);

    const decisions = listContactDecisions(db, survivor);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.decision).toBe('merge');

    undoContactDecision(db, decisions[0]!, Date.now());
    expect(contactOf(db, 'card', one.id)).not.toBe(contactOf(db, 'card', two.id));
  } finally {
    db.close();
  }
});

/** Two cards that share nothing, as two Contacts (the versioned-Undo tests below). */
async function twoStrangers(db: Db): Promise<{ one: SourceRecord; two: SourceRecord }> {
  await stepContactProjection(db, 'US');
  const one = insert(db, card('one', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]));
  const two = insert(db, card('two', 'google-contacts', 'Roberto Silva', [{ kind: 'email', value: 'rob@home.test' }]));
  await drain(db);
  return { one, two };
}
/** One card holding a work and a home address: one Contact. */
async function anaWithTwoAddresses(db: Db): Promise<SourceRecord> {
  await stepContactProjection(db, 'US');
  const ana = insert(
    db,
    card('ana', 'apple-contacts', 'Ana Costa', [
      { kind: 'email', value: 'ana@work.test' },
      { kind: 'email', value: 'ana@home.test' },
    ]),
  );
  await drain(db);
  return ana;
}
const refusalOf = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (err) {
    if (err instanceof ContactDecisionError) return err.message;
    throw err;
  }
};
const allDecisions = (db: Db): unknown[] =>
  db.prepare('SELECT * FROM contact_decisions ORDER BY a_kind,a_value,b_kind,b_value').all();
const version = (d: ContactDecision): ContactDecisionVersion => ({
  decision: d.decision,
  decidedAt: d.decidedAt,
  pairs: d.pairs,
});

// Value: protects=Undo names the decision it reverses and removes exactly that row (contact-consolidation "Undo", design D3); fails_when=listContactDecisions stops reporting the decision time or recordContactUndo deletes by pair alone; why_new=Undo became versioned (complete-uat-ws04-contacts-groups 3.4); seam=db functions on an in-memory profile
it('undo of a standing decision drops it', async () => {
  const db = open(':memory:');
  try {
    const { one, two } = await twoStrangers(db);
    const survivor = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    const [merge] = listContactDecisions(db, survivor);
    expect(merge).toEqual({
      decision: 'merge',
      decidedAt: 1_000,
      a: [{ kind: 'card', value: one.id }],
      b: [{ kind: 'card', value: two.id }],
      pairs: [{ a: { kind: 'card', value: one.id }, b: { kind: 'card', value: two.id } }],
    });
    settleContactDecision(db, 2_000, recordContactUndo(db, version(merge!)));
    expect(allDecisions(db)).toEqual([]);
    expect(contactOf(db, 'card', one.id)).not.toBe(contactOf(db, 'card', two.id));
  } finally {
    db.close();
  }
});

// Value: protects=a page that still offers Undo of a merge cannot delete the split the user made after it (contact-consolidation "Undo of a superseded decision"); fails_when=recordContactUndo deletes by identity pair, ignoring the decision kind; why_new=the stale Undo deleted the newer opposite decision (P02); seam=db functions on an in-memory profile
it('undo of a merge superseded by a split is refused and the split stays', async () => {
  const db = open(':memory:');
  try {
    const { one, two } = await twoStrangers(db);
    const survivor = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    const [merge] = listContactDecisions(db, survivor);
    splitContactIdentity(db, survivor, { kind: 'card', value: two.id }, 2_000);
    const before = allDecisions(db);
    const [split] = listContactDecisions(db, contactOf(db, 'card', one.id));
    expect(split).toMatchObject({ decision: 'split', decidedAt: 2_000 });
    expect(split!.pairs).toContainEqual(merge!.pairs[0]);

    expect(refusalOf(() => recordContactUndo(db, { ...version(merge!), decidedAt: 1_000 }))).toBe('decision-changed');
    expect(allDecisions(db)).toEqual(before);
    expect(contactOf(db, 'card', one.id)).not.toBe(contactOf(db, 'card', two.id));
  } finally {
    db.close();
  }
});

// Value: protects=Undo requested twice (a page that did not refresh) changes nothing the second time (contact-consolidation "Undo already done"); fails_when=recordContactUndo answers as if it undid a row that was already gone; why_new=Undo became versioned (3.4); seam=db functions on an in-memory profile
it('a second undo of the same split is refused', async () => {
  const db = open(':memory:');
  try {
    const { one, two } = await twoStrangers(db);
    const survivor = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    splitContactIdentity(db, survivor, { kind: 'card', value: two.id }, 2_000);
    const split = listContactDecisions(db, contactOf(db, 'card', one.id)).find((d) => d.decision === 'split')!;
    recordContactUndo(db, version(split));
    const after = allDecisions(db);
    expect(refusalOf(() => recordContactUndo(db, version(split)))).toBe('decision-changed');
    expect(allDecisions(db)).toEqual(after);
  } finally {
    db.close();
  }
});

// Value: protects=after merge → split → merge on one pair only the newest decision can be undone (tasks.md Review Focus); fails_when=writeDecision's upsert keeps the first decision's time, so the first merge's Undo matches the re-made one; why_new=Undo became versioned (3.4); seam=db functions on an in-memory profile
it('a re-made decision is a new version', async () => {
  const db = open(':memory:');
  try {
    const { one, two } = await twoStrangers(db);
    const first = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    const [merge] = listContactDecisions(db, first);
    splitContactIdentity(db, first, { kind: 'card', value: two.id }, 2_000);
    const again = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 3_000);
    const current = listContactDecisions(db, again);
    expect(current).toEqual([{ ...merge!, decidedAt: 3_000 }]);

    expect(refusalOf(() => recordContactUndo(db, version(merge!)))).toBe('decision-changed');
    expect(listContactDecisions(db, again)).toEqual(current);
    recordContactUndo(db, version(current[0]!));
    expect(allDecisions(db)).toEqual([]);
  } finally {
    db.close();
  }
});

// Value: protects=a re-made decision is a new version even within one millisecond: each decision on a pair is stamped later than the one it replaces; fails_when=writeDecision stamps the clock as given, so merge → split → merge in one millisecond gives the first merge's Undo the re-made merge; why_new=fix round 1 of 3.4 (review); seam=db functions on an in-memory profile
it('a decision re-made in the same millisecond is still a new version', async () => {
  const db = open(':memory:');
  try {
    const { one, two } = await twoStrangers(db);
    const first = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    const [merge] = listContactDecisions(db, first);
    splitContactIdentity(db, first, { kind: 'card', value: two.id }, 1_000);
    const [split] = listContactDecisions(db, contactOf(db, 'card', one.id));
    expect(split).toMatchObject({ decision: 'split', decidedAt: 1_001 });
    const again = mergeContacts(db, contactOf(db, 'card', one.id), contactOf(db, 'card', two.id), 1_000);
    const [remade] = listContactDecisions(db, again);
    expect(remade).toMatchObject({ decision: 'merge', decidedAt: 1_002 });
    expect(refusalOf(() => recordContactUndo(db, version(merge!)))).toBe('decision-changed');
    expect(listContactDecisions(db, again)).toEqual([remade]);
  } finally {
    db.close();
  }
});

// Value: protects=one Undo of a split gives the identity back to the automatic rules, however many cuts the split wrote (contact-consolidation "Undoing a decision"); fails_when=a split is listed as one correction per cut, so one Undo leaves the other cuts and the identity (and the address beside it) stays cut off; why_new=fix round 1 of 3.4 (review repro: a two-cut split); seam=db functions and the clustering pass on an in-memory profile
it('one Undo of a split reattaches the identity and keeps the rest with its card', async () => {
  const db = open(':memory:');
  try {
    const ana = await anaWithTwoAddresses(db);
    const contact = contactOf(db, 'card', ana.id);
    splitContactIdentity(db, contact, { kind: 'email', value: 'ana@home.test' }, 1_000);
    const home = contactOf(db, 'email', 'ana@home.test');
    expect(home).not.toBe(contact);
    // The split cut the home address from the card and from the work address: one correction.
    for (const page of [contact, home]) {
      const listed = listContactDecisions(db, page);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ decision: 'split', decidedAt: 1_000 });
      expect(listed[0]!.pairs).toHaveLength(2);
    }
    const [split] = listContactDecisions(db, home);
    expect([split!.a, split!.b].map((side) => side.map((k) => k.value).sort())).toEqual(
      expect.arrayContaining([['ana@home.test'], [ana.id, 'ana@work.test'].sort()]),
    );

    undoContactDecision(db, version(split!), 2_000);
    expect(allDecisions(db)).toEqual([]);
    expect(contactOf(db, 'email', 'ana@home.test')).toBe(contactOf(db, 'card', ana.id));
    expect(contactOf(db, 'email', 'ana@work.test')).toBe(contactOf(db, 'card', ana.id));
  } finally {
    db.close();
  }
});

// Value: protects=an Undo of a split is refused with nothing changed when any cut it listed no longer stands as listed (all listed rows present with that kind and time); fails_when=recordContactUndo deletes the rows still there and answers success; why_new=fix round 1 of 3.4 (a split is one correction of several rows); seam=db functions on an in-memory profile
it('undo of a split is refused when one of its cuts changed', async () => {
  const db = open(':memory:');
  try {
    const ana = await anaWithTwoAddresses(db);
    splitContactIdentity(db, contactOf(db, 'card', ana.id), { kind: 'email', value: 'ana@home.test' }, 1_000);
    const [split] = listContactDecisions(db, contactOf(db, 'card', ana.id));
    // One cut was re-decided since the page listed it (here: re-stamped by hand).
    db.prepare(
      "UPDATE contact_decisions SET created_at=1500 WHERE a_value='ana@home.test' AND b_value='ana@work.test'",
    ).run();
    const before = allDecisions(db);
    expect(refusalOf(() => recordContactUndo(db, version(split!)))).toBe('decision-changed');
    expect(allDecisions(db)).toEqual(before);
  } finally {
    db.close();
  }
});

it('refuses to split an identity a Contact does not hold, or its only one', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const solo = insert(db, card('solo', 'apple-contacts', 'Solo Person', []));
    await drain(db);
    const contact = contactOf(db, 'card', solo.id);
    expect(() => splitContactIdentity(db, contact, { kind: 'card', value: solo.id }, Date.now())).toThrow(
      ContactDecisionError,
    );
    expect(() =>
      splitContactIdentity(db, contact, { kind: 'email', value: 'nobody@example.test' }, Date.now()),
    ).toThrow(ContactDecisionError);
  } finally {
    db.close();
  }
});

/** Two Contacts that share nothing: Bob (two addresses) and Roberto (one), with chosen ages. */
async function twoPeople(db: Db, bobAge: number, robAge: number) {
  await stepContactProjection(db, 'US');
  const one = insert(
    db,
    card('one', 'apple-contacts', 'Bob Smith', [
      { kind: 'email', value: 'bob@work.test' },
      { kind: 'email', value: 'bob@home.test' },
    ]),
  );
  const two = insert(db, card('two', 'google-contacts', 'Roberto Silva', [{ kind: 'email', value: 'rob@home.test' }]));
  await drain(db);
  const bob = contactOf(db, 'card', one.id),
    rob = contactOf(db, 'card', two.id);
  db.prepare('UPDATE contacts SET created_at=? WHERE id=?').run(bobAge, bob);
  db.prepare('UPDATE contacts SET created_at=? WHERE id=?').run(robAge, rob);
  return { bob, rob, one, two };
}

// Value: protects=Merge with…'s confirmation names both Contacts with the counts their pages show and the Contact that will keep its ID; fails_when=the preview counts differently from the page, or names a survivor other than the one the merge pass keeps; why_new=the merge was one click with no preview (complete-uat-ws04 3.1, D5); seam=db reads over an in-memory profile
it('merge preview names both sides, counts and the survivor', async () => {
  for (const [bobAge, robAge] of [
    [1_000, 2_000],
    [2_000, 1_000],
  ] as const) {
    const db = open(':memory:');
    try {
      const { bob, rob } = await twoPeople(db, bobAge, robAge);
      const preview = previewContactMerge(db, bob, rob);
      const bobPage = getContact(db, bob)!,
        robPage = getContact(db, rob)!;
      expect(preview.left).toEqual({
        id: bob,
        displayName: bobPage.displayName,
        identityCount: bobPage.identityCount,
        itemCount: bobPage.contentCount,
        revision: expect.any(String),
      });
      expect(preview.right).toEqual({
        id: rob,
        displayName: robPage.displayName,
        identityCount: robPage.identityCount,
        itemCount: robPage.contentCount,
        revision: expect.any(String),
      });
      expect(preview.left.displayName).toBe('Bob Smith');
      expect(preview.right.displayName).toBe('Roberto Silva');
      expect(preview.left.identityCount).toBe(3);
      expect(preview.right.identityCount).toBe(2);
      // The oldest Contact keeps its ID (VOCABULARY "Identity is stable"), and it is the one the pass keeps.
      expect(preview.survivorId).toBe(bobAge < robAge ? bob : rob);
      expect(mergeContacts(db, bob, rob, Date.now())).toBe(preview.survivorId);
      expect(getContact(db, bob)!.id).toBe(preview.survivorId);
      expect(getContact(db, rob)!.id).toBe(preview.survivorId);
      // Once one, a preview of the pair is refused rather than offered.
      expect(() => previewContactMerge(db, bob, rob)).toThrow('merge-same');
      expect(() => previewContactMerge(db, bob, bob)).toThrow(ContactDecisionError);
    } finally {
      db.close();
    }
  }
});

// Value: protects=the merge preview's digest is the state the confirmation showed; fails_when=an identity joining or leaving either Contact leaves the digest unchanged, so a stale confirmation would merge what the user never saw; why_new=complete-uat-ws04 D3 merge token; seam=db reads over an in-memory profile
it('merge preview digest changes when either side gains or loses an identity', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob } = await twoPeople(db, 1_000, 2_000);
    const first = previewContactMerge(db, bob, rob);
    expect(previewContactMerge(db, bob, rob).digest).toBe(first.digest);

    // Roberto gains an address.
    insert(
      db,
      card('two', 'google-contacts', 'Roberto Silva', [
        { kind: 'email', value: 'rob@home.test' },
        { kind: 'email', value: 'rob@work.test' },
      ]),
      2,
    );
    await drain(db);
    const gained = previewContactMerge(db, bob, rob);
    expect(gained.right.identityCount).toBe(3);
    expect(gained.digest).not.toBe(first.digest);

    // Bob loses one.
    splitContactIdentity(db, bob, { kind: 'email', value: 'bob@home.test' }, Date.now());
    const lost = previewContactMerge(db, bob, rob);
    expect(lost.left.identityCount).toBe(2);
    expect(lost.digest).not.toBe(gained.digest);
    expect(lost.digest).not.toBe(first.digest);
  } finally {
    db.close();
  }
});

const decisionRows = (db: Db): number => db.prepare('SELECT count(*) FROM contact_decisions').pluck().get() as number;

// Value: protects=a stale merge confirmation records nothing when the Contact it named was merged into another (P02 stale safety); fails_when=the confirm merges whatever the old ID now resolves to; why_new=recordContactMerge never checked what the confirmation showed (complete-uat-ws04 3.2, D3); seam=db write over an in-memory profile
it('merge refuses when the target was merged away', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob } = await twoPeople(db, 1_000, 2_000);
    const preview = previewContactMerge(db, bob, rob);
    const third = insert(db, card('three', 'apple-contacts', 'Rita Costa', [{ kind: 'email', value: 'rita@x.test' }]));
    await drain(db);
    const rita = contactOf(db, 'card', third.id);
    db.prepare('UPDATE contacts SET created_at=? WHERE id=?').run(500, rita);
    expect(mergeContacts(db, rita, rob, Date.now())).toBe(rita);
    const before = decisionRows(db);
    expect(() => recordContactMerge(db, bob, rob, preview.digest, Date.now())).toThrow('merge-changed');
    expect(decisionRows(db)).toBe(before);
    expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

// Value: protects=a stale merge confirmation records nothing when the Contact it named gained or lost an identity since; fails_when=the confirm checks only the IDs; why_new=complete-uat-ws04 3.2, D3; seam=db write over an in-memory profile
it('merge refuses when the target gained or lost an identity', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob } = await twoPeople(db, 1_000, 2_000);
    const preview = previewContactMerge(db, bob, rob);
    insert(
      db,
      card('two', 'google-contacts', 'Roberto Silva', [
        { kind: 'email', value: 'rob@home.test' },
        { kind: 'email', value: 'rob@work.test' },
      ]),
      2,
    );
    await drain(db);
    expect(() => recordContactMerge(db, bob, rob, preview.digest, Date.now())).toThrow('merge-changed');
    expect(decisionRows(db)).toBe(0);

    const again = previewContactMerge(db, bob, rob);
    splitContactIdentity(db, rob, { kind: 'email', value: 'rob@work.test' }, Date.now());
    const before = decisionRows(db);
    expect(() => recordContactMerge(db, bob, rob, again.digest, Date.now())).toThrow('merge-changed');
    expect(decisionRows(db)).toBe(before);
  } finally {
    db.close();
  }
});

// Value: protects=a confirmation whose target was meanwhile merged into the source is refused as one Contact already, never recorded as a self-merge; fails_when=the confirm resolves neither ID, or resolves them and writes a merge of a Contact with itself; why_new=complete-uat-ws04 review focus, 3.2; seam=db write over an in-memory profile
it('merge refuses when the target was merged into the source meanwhile', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob } = await twoPeople(db, 1_000, 2_000);
    const preview = previewContactMerge(db, bob, rob);
    expect(mergeContacts(db, rob, bob, Date.now())).toBe(bob);
    const before = db.prepare('SELECT * FROM contact_decisions ORDER BY a_kind,a_value,b_kind,b_value').all();
    expect(() => recordContactMerge(db, bob, rob, preview.digest, Date.now())).toThrow('merge-same');
    expect(db.prepare('SELECT * FROM contact_decisions ORDER BY a_kind,a_value,b_kind,b_value').all()).toEqual(before);
  } finally {
    db.close();
  }
});

// Value: protects=a confirmation of the state it showed records exactly one merge decision and the pass makes one Contact under the previewed survivor; fails_when=the digest check refuses a current confirmation or writes more than the anchors' merge; why_new=complete-uat-ws04 3.2; seam=db write over an in-memory profile
it('a valid confirm records one merge', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob, one, two } = await twoPeople(db, 2_000, 1_000);
    const preview = previewContactMerge(db, bob, rob);
    const work = recordContactMerge(db, bob, rob, preview.digest, Date.now());
    expect(db.prepare('SELECT decision FROM contact_decisions').pluck().all()).toEqual(['merge']);
    expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(1);
    settleContactDecision(db, Date.now(), work);
    expect(contactOf(db, 'card', one.id)).toBe(preview.survivorId);
    expect(contactOf(db, 'card', two.id)).toBe(preview.survivorId);
    expect(preview.survivorId).toBe(rob);
  } finally {
    db.close();
  }
});

// Value: protects=the preview names the Contact the pass actually keeps when both were minted in the same millisecond (the survivor rule's tie-break, one owner in contactClustering); fails_when=the preview ranks identities differently from the pass, naming the wrong Contact as the one whose ID and details survive; why_new=fix round 1 of complete-uat-ws04 3.1 (the tie-break was untested); seam=db reads and the merge pass over an in-memory profile
it('merge preview names the survivor the pass keeps when both Contacts are the same age', async () => {
  for (const order of ['bob-first', 'rob-first'] as const) {
    const db = open(':memory:');
    try {
      const { bob, rob } = await twoPeople(db, 1_000, 1_000);
      const [left, right] = order === 'bob-first' ? [bob, rob] : [rob, bob];
      const preview = previewContactMerge(db, left, right);
      // Both are cards' Contacts: apple-contacts:one ranks before google-contacts:two.
      expect(preview.survivorId).toBe(bob);
      expect(mergeContacts(db, left, right, Date.now(), preview.digest)).toBe(preview.survivorId);
      expect(getContact(db, rob)!.id).toBe(preview.survivorId);
    } finally {
      db.close();
    }
  }
});

// Value: protects=a confirmation naming a Contact deleted since the preview is refused as changed, never as a missing Contact and never recorded; fails_when=contact-not-found escapes the confirm or a decision row is written; why_new=fix round 1 of complete-uat-ws04 3.2 (spec "Merge confirmation" lists deleted); seam=db write over an in-memory profile
it('merge refuses when the target was deleted', async () => {
  const db = open(':memory:');
  try {
    const { bob } = await twoPeople(db, 1_000, 2_000);
    const made = createContact(db, { name: 'Made Here' }, 3_000);
    const preview = previewContactMerge(db, bob, made);
    deleteContact(db, made, contactDetailsRevision(db, made), 4_000);
    const before = decisionRows(db);
    expect(() => recordContactMerge(db, bob, made, preview.digest, 5_000)).toThrow('merge-changed');
    expect(decisionRows(db)).toBe(before);
  } finally {
    db.close();
  }
});

// Value: protects=a confirmation naming a Contact whose details were Reset since the preview is refused as changed (the user's local identity left it); fails_when=the digest ignores Brief's local identity, so a merge folds details that no longer exist; why_new=fix round 1 of complete-uat-ws04 3.2 (spec "Merge confirmation" lists reset); seam=db write over an in-memory profile
it('merge refuses when the target was reset', async () => {
  const db = open(':memory:');
  try {
    const { bob, rob } = await twoPeople(db, 1_000, 2_000);
    updateContactProfile(db, rob, { name: 'Robbie' }, 3_000);
    const preview = previewContactMerge(db, bob, rob);
    const reset = resetContactDetails(db, rob, contactDetailsRevision(db, rob), 4_000);
    const after = previewContactMerge(db, bob, reset.contactId);
    expect(after.right.revision).not.toBe(preview.right.revision);
    expect(after.left.revision).toBe(preview.left.revision);
    const before = decisionRows(db);
    expect(() => recordContactMerge(db, bob, rob, preview.digest, 5_000)).toThrow('merge-changed');
    expect(decisionRows(db)).toBe(before);
  } finally {
    db.close();
  }
});

// Value: protects=a split asked through a Contact ID that a merge redirected (a page or link opened before the merge) acts on the Contact that holds the identity now, as Merge, Reset and Delete already resolve their IDs; fails_when=recordContactSplit reads the identities of the merged-away ID, finds none and refuses a split the user can see; why_new=complete-uat-ws04-contacts-groups 3.8; seam=none
it('split through a merged-away ID acts on the survivor', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const ann = insert(db, card('ann', 'apple-contacts', 'Ann Lee', [{ kind: 'email', value: 'ann@example.test' }]));
    const bea = insert(db, card('bea', 'apple-contacts', 'Bea Lee', [{ kind: 'email', value: 'bea@example.test' }]));
    await drain(db);
    const first = contactOf(db, 'card', ann.id),
      second = contactOf(db, 'card', bea.id);
    expect(first).not.toBe(second);
    const survivor = mergeContacts(db, first, second, Date.now());
    const mergedAway = survivor === first ? second : first;
    expect(contactOf(db, 'card', bea.id)).toBe(survivor);
    // The page opened before the merge still names the merged-away ID.
    const took = survivor === first ? bea : ann;
    const now = splitContactIdentity(db, mergedAway, { kind: 'card', value: took.id }, Date.now());
    expect(now).not.toBe(survivor);
    expect(contactOf(db, 'card', took.id)).toBe(now);
    expect(contactOf(db, 'card', took === ann ? bea.id : ann.id)).toBe(survivor);
    expect(listContactDecisions(db, survivor).find((d) => d.decision === 'split')).toBeDefined();
  } finally {
    db.close();
  }
});
