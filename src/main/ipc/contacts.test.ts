import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { createContactsIpc } from './contacts';
import { registered, withForwards } from './testing/registered';
import { inProcessReader } from './testing/reader';
import type { ReadName } from '../workers/reader-protocol';
import { ensureSourceAccount } from '../../db/source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection } from '../../db/source/sourceProjection';
import { contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import type { SourcePayload } from '../../source/contract';
import { IpcArgumentError } from './registry';
import {
  listContactDecisions,
  settleContactDecision,
  type ContactDecisionWork,
} from '../../db/contacts/contactDecisions';
import { contactDetailsRevision, profileOfContact, updateContactProfile } from '../../db/contacts/contactProfiles';
import { createContact, holdersOf } from '../../db/contacts/contactShares';
import { resolveContactId } from '../../db/contacts/contactClustering';

let db: Db;
let announced = 0;
beforeEach(() => {
  db = open(':memory:');
  announced = 0;
});
afterEach(() => db.close());
function insert(payload: SourcePayload): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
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
function card(
  nativeKey: string,
  name: string,
  identifiers: Array<{ kind: 'email' | 'phone'; value: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, 'apple-contacts');
  if (payload.source !== 'apple-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = identifiers.map((i) => ({
    kind: i.kind,
    label: 'home',
    value: i.value,
    normalizedValue: i.value,
  }));
  return payload;
}
const contactOf = (kind: string, value: string): string =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;
let reads: ReadName[] = [];
/** The worker's clustering passes a decision asked for, run when the test lets them (`runPasses`). */
let passes: Array<{ work: ContactDecisionWork; run: () => void }> = [];
let failPasses = false;
async function runPasses(): Promise<void> {
  const due = passes;
  passes = [];
  for (const pass of due) pass.run();
  // Let the handler's continuation (the announce) run.
  await new Promise((resolve) => setImmediate(resolve));
}
const invokeWith = (getDb: () => Db | null) => {
  reads = [];
  passes = [];
  failPasses = false;
  return registered(
    withForwards(createContactsIpc, {
      db: getDb,
      reader: () => inProcessReader(() => getDb()!, reads),
      announceContactsChanged: () => {
        announced++;
      },
      // The backfill worker's contact-cluster request: the same settle, on a later turn.
      cluster: (work) =>
        new Promise((resolve, reject) => {
          passes.push({
            work,
            run: () =>
              failPasses ? reject(new Error('worker exited')) : resolve(settleContactDecision(getDb()!, 1, work)),
          });
        }),
      now: () => 1,
    }),
  );
};

it('answers a valid Contacts page as before, through the reader', async () => {
  const invoke = invokeWith(() => db);
  await expect(invoke('listContactsPage', { limit: 50 })).resolves.toMatchObject({
    items: [],
    nextCursor: null,
    total: 0,
  });
  await expect(invoke('getContact', 'nobody')).resolves.toBeNull();
  await expect(invoke('getContactComposition', 'nobody')).resolves.toBeNull();
  await expect(invoke('listContactInteractions', 'nobody', { limit: 50 })).resolves.toMatchObject({
    items: [],
    nextCursor: null,
  });
  expect(reads).toEqual(['listContactsPage', 'getContact', 'getContactComposition', 'listContactInteractions']);
});

async function twoCardsTogether(): Promise<{ together: string; kid: SourceRecord }> {
  await stepContactProjection(db, 'US');
  const bob = insert(card('bob', 'Bob Smith', [{ kind: 'email', value: 'home@smith.test' }]));
  const kid = insert(
    card('kid', 'Sam Smith', [
      { kind: 'email', value: 'home@smith.test' },
      { kind: 'email', value: 'sam@example.test' },
    ]),
  );
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const together = contactOf('card', bob.id);
  expect(contactOf('card', kid.id)).toBe(together);
  return { together, kid };
}

it('refuses stale groups, merges only selected people in one pass and remembers Keep separate', async () => {
  await stepContactProjection(db, 'US');
  const cards = ['Maya Chen', 'Maya Lin Chen', 'Chen Maya', 'Máya Chen'].map((name, i) =>
    insert(card('match' + i, name, [{ kind: 'email', value: `maya${i}@example.test` }])),
  );
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const ids = () => cards.map((c) => contactOf('card', c.id));
  const invoke = invokeWith(() => db);
  const read = () =>
    invoke<Promise<import('../../shared/web/peopleReview').ContactNameMatch>>('peopleReviewItem', {
      kind: 'name-match',
      id: ids()[0]!,
    });
  const group = await read();
  expect(group.candidates).toHaveLength(4);
  const decision = { contactId: group.contactId, revision: group.revision, action: 'merge', selected: ids().slice(1) };
  await expect(invoke('decideContactNameMatch', { ...decision, revision: 'stale' })).resolves.toEqual({
    ok: false,
    reason: 'changed',
  });
  await expect(
    invoke('decideContactNameMatch', { ...decision, selected: [...decision.selected, 'foreign'] }),
  ).resolves.toEqual({ ok: false, reason: 'changed' });
  expect(passes).toHaveLength(0);
  await expect(invoke('decideContactNameMatch', decision)).resolves.toEqual({ ok: true, pending: true });
  expect(passes).toHaveLength(1);
  await runPasses();
  expect(new Set(ids().slice(1)).size).toBe(1);
  expect(ids()[0]).not.toBe(ids()[1]);
  const next = await read();
  await expect(
    invoke('decideContactNameMatch', {
      contactId: next.contactId,
      revision: next.revision,
      action: 'dismiss',
      selected: [],
    }),
  ).resolves.toEqual({ ok: true });
  await expect(read()).resolves.toBeNull();
  expect(new Set(ids()).size).toBe(2);
});

// Value: protects=a decision does not hold the window (contact-consolidation delta): main commits the decision row and answers pending, the worker's pass regroups, and only its completion announces Contacts; fails_when=the handler clusters on main again, announces before the pass, or answers before the row is committed; why_new=decisions became asynchronous (refactoring-roadmap-2026-10 D8); seam=IPC registry with the worker's pass injected
it('a split answers pending once committed; the regrouping and its announce follow the worker pass', async () => {
  const { together, kid } = await twoCardsTogether();
  const invoke = invokeWith(() => db);
  const total = async () =>
    (await invoke<Promise<{ total: number }>>('listContactsPage', { limit: 50, filter: 'all' })).total;
  expect(await total()).toBe(1);
  await expect(invoke('splitContactIdentity', together, { kind: 'card', value: kid.id })).resolves.toEqual({
    pending: true,
  });
  // Committed and owed, not yet regrouped, and no view told yet.
  expect(db.prepare("SELECT count(*) FROM contact_decisions WHERE decision='split'").pluck().get()).toBeGreaterThan(0);
  expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(1);
  expect(announced).toBe(0);
  // The card leaves with its own address; neither keeps the Contact's id.
  expect(passes.map((p) => p.work.demote?.map((i) => i.value).sort())).toEqual([[kid.id, 'sam@example.test'].sort()]);
  expect(await total()).toBe(1);
  await runPasses();
  expect(announced).toBe(1);
  expect(await total()).toBe(2);
  // The Contact the user was looking at keeps its id; the card taken out is a new one.
  expect(contactOf('email', 'home@smith.test')).toBe(together);
  expect(contactOf('card', kid.id)).not.toBe(together);
  expect(reads).toEqual(['listContactsPage', 'listContactsPage', 'listContactsPage']);
});

it('a merge and a kind change answer pending and apply when the pass runs', async () => {
  const { together, kid } = await twoCardsTogether();
  const invoke = invokeWith(() => db);
  await invoke('splitContactIdentity', together, { kind: 'card', value: kid.id });
  await runPasses();
  const apart = contactOf('card', kid.id);
  const preview = await invoke<Promise<{ digest: string }>>('previewContactMerge', together, apart);
  await expect(invoke('mergeContacts', together, apart, preview.digest)).resolves.toEqual({ pending: true });
  expect(contactOf('card', kid.id)).toBe(apart);
  await runPasses();
  const merged = contactOf('email', 'home@smith.test');
  expect(contactOf('card', kid.id)).toBe(merged);
  await expect(invoke('setContactKind', merged, 'service')).resolves.toEqual({ pending: true });
  const kinds = () =>
    db
      .prepare("SELECT DISTINCT entity_kind FROM contact_identities WHERE contact_id=? AND identity_kind<>'local'")
      .pluck()
      .all(merged);
  expect(kinds()).not.toEqual(['service']);
  await runPasses();
  expect(kinds()).toEqual(['service']);
  expect(announced).toBe(3);

  // Value: protects=Undo of a decision answers pending and the worker's pass applies it (contact-consolidation delta); fails_when=the undo handler shifts its arguments (the Contact id taken as an identity) or skips the pass; why_new=undo became asynchronous with the other decisions (refactoring-roadmap-2026-10 D8) and had no IPC-level test; seam=IPC registry with the worker's pass injected
  const merge = listContactDecisions(db, merged).find((d) => d.decision === 'merge')!;
  await expect(
    invoke('undoContactDecision', merged, {
      decision: merge.decision,
      decidedAt: merge.decidedAt,
      pairs: merge.pairs,
    }),
  ).resolves.toEqual({ pending: true });
  // The merge had replaced the split on this pair, so forgetting it leaves the pair to the automatic rules.
  expect(listContactDecisions(db, merged)).toEqual([]);
  expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(1);
  expect(announced).toBe(3);
  expect(passes.map((p) => p.work)).toEqual([{}]);
  await runPasses();
  expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(0);
  expect(announced).toBe(4);
});

// Value: protects=a stale Undo (a page listing a decision that has since changed, or one reached through another Contact's page) is refused in the write with nothing changed and no pass (contact-consolidation "Undo of a superseded decision", design D3); fails_when=the handler drops the decision by pair, ignores the version or ignores the Contact the page showed; why_new=Undo became versioned (complete-uat-ws04-contacts-groups 3.4); seam=IPC registry with the worker's pass injected
it("an Undo of a decision that no longer stands, or that the page's Contact does not list, is refused as decision-changed", async () => {
  const { together, kid } = await twoCardsTogether();
  const invoke = invokeWith(() => db);
  await invoke('splitContactIdentity', together, { kind: 'card', value: kid.id });
  await runPasses();
  const split = listContactDecisions(db, together).find((d) => d.decision === 'split')!;
  // The split is one correction: the card and the address it alone held, cut from the rest.
  expect(split.pairs).toHaveLength(4);
  const version = { decision: split.decision, decidedAt: split.decidedAt, pairs: split.pairs };
  const rows = () => db.prepare('SELECT * FROM contact_decisions ORDER BY 1,2,3,4').all();
  const before = rows();
  const seen = announced;
  // The page listed a merge on these identities, but they are now split.
  await expect(invoke('undoContactDecision', together, { ...version, decision: 'merge' })).rejects.toThrow(
    /decision-changed/,
  );
  // The right kind, an older time.
  await expect(invoke('undoContactDecision', together, { ...version, decidedAt: split.decidedAt - 1 })).rejects.toThrow(
    /decision-changed/,
  );
  // Only some of the split's cuts: not the correction the page lists.
  await expect(invoke('undoContactDecision', together, { ...version, pairs: split.pairs.slice(0, 1) })).rejects.toThrow(
    /decision-changed/,
  );
  // A Contact that holds neither identity does not list it.
  const stranger = createContact(db, { name: 'Zed Other' }, 1);
  await expect(invoke('undoContactDecision', stranger, version)).rejects.toThrow(/decision-changed/);
  expect(rows()).toEqual(before);
  expect(passes).toEqual([]);
  expect(announced).toBe(seen);
  // The Contact the page showed, under an old id that now redirects, still lists it; one Undo drops every cut.
  db.prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,1)').run(
    'old-id',
    together,
  );
  await expect(invoke('undoContactDecision', 'old-id', version)).resolves.toEqual({ pending: true });
  expect(db.prepare("SELECT count(*) FROM contact_decisions WHERE decision='split'").pluck().get()).toBe(0);
});

it('a pass that fails announces nothing and leaves the regrouping owed to the next projection', async () => {
  const { together, kid } = await twoCardsTogether();
  const invoke = invokeWith(() => db);
  await expect(invoke('splitContactIdentity', together, { kind: 'card', value: kid.id })).resolves.toEqual({
    pending: true,
  });
  failPasses = true;
  await runPasses();
  expect(announced).toBe(0);
  expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(1);
  // The worker's next Contact projection clusters what is owed.
  await stepContactProjection(db, 'US');
  expect(contactOf('card', kid.id)).not.toBe(together);
});

it('refuses a decision the rules forbid at once, with nothing owed', async () => {
  const { together } = await twoCardsTogether();
  const invoke = invokeWith(() => db);
  await expect(
    invoke('splitContactIdentity', together, { kind: 'email', value: 'nobody@example.test' }),
  ).rejects.toThrow('identity-not-in-contact');
  expect(passes).toEqual([]);
  expect(announced).toBe(0);
});

// Value: protects=a merge of two Contacts the user had both edited, made through the window, ends with ONE Contact carrying both people's details: the handler hands the fold to the worker's pass, which folds after regrouping; fails_when=the merge handler commits the decision but drops (or never computes) the fold work it sends, leaving two profile rows on the merged Contact; why_new=the fold used to run inside mergeContacts on main and now crosses to the worker in the contact-cluster request (refactoring-roadmap-2026-10 D8); the existing IPC merge test merges Contacts without details; seam=IPC registry with the worker's pass injected
it('a merge of two edited Contacts hands the fold to the pass, which leaves one Contact with both details', async () => {
  await stepContactProjection(db, 'US');
  insert(card('pedro', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
  insert(card('paulo', 'Paulo Mendes', [{ kind: 'email', value: 'paulo@example.test' }]));
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const pedro = contactOf('email', 'pedro@example.test'),
    paulo = contactOf('email', 'paulo@example.test');
  expect(pedro).not.toBe(paulo);
  updateContactProfile(db, pedro, { relationship: 'Brother' }, 1);
  updateContactProfile(db, paulo, { name: 'Paulo M.' }, 1);
  const invoke = invokeWith(() => db);
  const { digest } = await invoke<Promise<{ digest: string }>>('previewContactMerge', pedro, paulo);
  await expect(invoke('mergeContacts', pedro, paulo, digest)).resolves.toEqual({ pending: true });
  expect(passes).toHaveLength(1);
  expect(passes[0]!.work.fold).toMatchObject({ left: pedro, right: paulo });
  await runPasses();
  const merged = contactOf('email', 'pedro@example.test');
  expect(contactOf('email', 'paulo@example.test')).toBe(merged);
  expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(1);
  expect(profileOfContact(db, merged)).toMatchObject({ relationship: 'Brother', name: 'Paulo M.' });
  expect(announced).toBe(1);
});

// Value: protects=Merge with…'s confirm reaches the write with the digest the preview showed, and a stale one is refused in the user's words with nothing recorded or owed; fails_when=the handler drops the digest, merges without checking it, or answers pending for a refused merge; why_new=complete-uat-ws04 3.2, D3/D5; seam=IPC registry with the reader forward and the worker's pass injected
it('mergeContacts passes the digest and surfaces merge-changed', async () => {
  await stepContactProjection(db, 'US');
  insert(card('ana', 'Ana Lima', [{ kind: 'email', value: 'ana@example.test' }]));
  insert(card('bia', 'Bia Lima', [{ kind: 'email', value: 'bia@example.test' }]));
  insert(card('cris', 'Cris Lima', [{ kind: 'email', value: 'cris@example.test' }]));
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const ana = contactOf('email', 'ana@example.test'),
    bia = contactOf('email', 'bia@example.test'),
    cris = contactOf('email', 'cris@example.test');
  const invoke = invokeWith(() => db);
  // The digest is required: a confirm without the preview's state never reaches the write.
  expect(() => invoke('mergeContacts', ana, bia)).toThrow(IpcArgumentError);
  const stale = await invoke<Promise<{ digest: string }>>('previewContactMerge', ana, bia);
  expect(reads).toEqual(['previewContactMerge']);
  // Meanwhile Bia is merged into Cris.
  const other = await invoke<Promise<{ digest: string }>>('previewContactMerge', bia, cris);
  await expect(invoke('mergeContacts', bia, cris, other.digest)).resolves.toEqual({ pending: true });
  await runPasses();
  expect(announced).toBe(1);
  const rows = db.prepare('SELECT count(*) FROM contact_decisions').pluck().get();
  await expect(invoke('mergeContacts', ana, bia, stale.digest)).rejects.toThrow('merge-changed');
  expect(db.prepare('SELECT count(*) FROM contact_decisions').pluck().get()).toBe(rows);
  expect(passes).toEqual([]);
  expect(announced).toBe(1);
  // Reviewing again gives the current state, which confirms.
  const fresh = await invoke<Promise<{ digest: string; right: { id: string } }>>('previewContactMerge', ana, bia);
  expect(fresh.right.id).toBe(contactOf('email', 'cris@example.test'));
  await expect(invoke('mergeContacts', ana, bia, fresh.digest)).resolves.toEqual({ pending: true });
  await runPasses();
  expect(contactOf('email', 'ana@example.test')).toBe(contactOf('email', 'bia@example.test'));
});

it('refuses a malformed paging request before any query', () => {
  const invoke = invokeWith(() => {
    throw new Error('query ran');
  });
  expect(() => invoke('listContactsPage', { limit: -1 })).toThrow(IpcArgumentError);
  expect(() => invoke('listContactsPage', { limit: 10, cursor: 7 })).toThrow(/0\.cursor/);
});

it('refuses a Contact decision with an unknown identity kind: nothing stored, nothing re-clustered', () => {
  const invoke = invokeWith(() => db);
  expect(() => invoke('splitContactIdentity', 'c1', { kind: 'fax', value: '1' })).toThrow(IpcArgumentError);
  expect(() =>
    invoke('undoContactDecision', 'c1', {
      decision: 'split',
      decidedAt: 1,
      pairs: [{ a: { kind: 'email', value: 'a@b.test' }, b: { kind: 'nope', value: 'x' } }],
    }),
  ).toThrow(IpcArgumentError);
  // The correction is required and closed: a kind outside merge/split, a time that is not a whole
  // non-negative number, no rows, or extra fields are all refused.
  const pairs = [{ a: { kind: 'email', value: 'a@b.test' }, b: { kind: 'email', value: 'c@d.test' } }];
  for (const bad of [
    undefined,
    { decision: 'local', decidedAt: 1, pairs },
    { decision: 'split', decidedAt: 1.5, pairs },
    { decision: 'split', decidedAt: -1, pairs },
    { decision: 'split', decidedAt: 1, pairs: [] },
    { decision: 'split', decidedAt: 1, pairs, extra: 1 },
    { decision: 'split', decidedAt: 1, pairs: [{ ...pairs[0], extra: 1 }] },
  ])
    expect(() => invoke('undoContactDecision', 'c1', bad)).toThrow(IpcArgumentError);
  expect(db.prepare('SELECT count(*) n FROM contact_decisions').get()).toEqual({ n: 0 });
  expect(announced).toBe(0);
});

it('refuses every request before the database is open, without asking the reader', () => {
  const invoke = invokeWith(() => null);
  expect(() => invoke('listContacts')).toThrow('DB not open');
  expect(() => invoke('listContactsPage', { limit: 50 })).toThrow('DB not open');
  expect(() => invoke('getContactComposition', 'c1')).toThrow('DB not open');
  expect(reads).toEqual([]);
});

it('creates, names, attaches, shares and deletes through the registry, announcing each change (add-contact-management)', async () => {
  await stepContactProjection(db, 'US');
  insert(
    card('rui', 'Rui Silva', [
      { kind: 'email', value: 'silva.family@gmail.com' },
      { kind: 'email', value: 'rui@work.test' },
    ]),
  );
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const invoke = invokeWith(() => db);
  const preview = await invoke<Promise<{ identity: unknown; holders: Array<{ name: string }> }>>(
    'previewIdentity',
    'email',
    'Silva.Family@gmail.com',
  );
  expect(preview).toMatchObject({
    identity: { kind: 'email', value: 'silva.family@gmail.com' },
    holders: [{ name: 'Rui Silva' }],
  });
  const { contactId } = invoke<{ contactId: string }>('createContact', {
    name: 'Marta Silva',
    relationship: 'Cousin',
    identities: [
      { kind: 'email', value: 'silva.family@gmail.com', placement: 'share' },
      { kind: 'phone', value: '+351 912 345 678', placement: 'move' },
    ],
  });
  expect(announced).toBe(1);
  expect(contactOf('phone', '+351912345678')).toBe(contactId);
  expect(
    db
      .prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_value='silva.family@gmail.com'")
      .pluck()
      .get(),
  ).toBe(2);
  invoke('updateContactProfile', contactId, { name: 'Marta S.', relationship: null });
  expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').pluck().get(contactId)).toBe('Marta S.');
  invoke('detachIdentity', contactId, { kind: 'email', value: 'silva.family@gmail.com' });
  expect(
    db
      .prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_value='silva.family@gmail.com'")
      .pluck()
      .get(),
  ).toBe(1);
  expect(invoke('deleteContact', contactId, contactDetailsRevision(db, contactId))).toEqual({
    contactId,
    exists: false,
  });
  expect(announced).toBe(4);
  expect(reads).toEqual(['previewIdentity']);
});

/** Rui, whom Brief built from his card, named by the user; and Marta, whom the user created. */
async function ruiAndMarta(): Promise<{ rui: string; marta: string }> {
  await stepContactProjection(db, 'US');
  insert(card('rui', 'Rui Silva', [{ kind: 'email', value: 'rui@work.test' }]));
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const rui = contactOf('email', 'rui@work.test');
  updateContactProfile(db, rui, { name: 'Rui S.', relationship: 'Cousin' }, 1);
  const invoke = invokeWith(() => db);
  const { contactId: marta } = invoke<{ contactId: string }>('createContact', { name: 'Marta Silva' });
  announced = 0;
  return { rui, marta };
}

it('resetContactDetails announces a Contacts change and refuses a created Contact', async () => {
  const { rui, marta } = await ruiAndMarta();
  const invoke = invokeWith(() => db);
  const result = invoke<{ contactId: string; exists: boolean }>(
    'resetContactDetails',
    rui,
    contactDetailsRevision(db, rui),
  );
  expect(result).toEqual({ contactId: contactOf('email', 'rui@work.test'), exists: true });
  expect(profileOfContact(db, result.contactId)).toBeNull();
  expect(announced).toBe(1);
  expect(() => invoke('resetContactDetails', marta, contactDetailsRevision(db, marta))).toThrow('created-contact');
  expect(profileOfContact(db, marta)).toMatchObject({ name: 'Marta Silva', origin: 'created' });
  expect(announced).toBe(1);
  expect(() => invoke('resetContactDetails', rui)).toThrow(IpcArgumentError);
});

it('deleteContact refuses an imported Contact through the registry', async () => {
  const { rui } = await ruiAndMarta();
  const invoke = invokeWith(() => db);
  expect(() => invoke('deleteContact', rui, contactDetailsRevision(db, rui))).toThrow('not-created');
  expect(profileOfContact(db, rui)).toMatchObject({ name: 'Rui S.', relationship: 'Cousin' });
  expect(announced).toBe(0);
  // The old option shape is refused before any write.
  expect(() => invoke('deleteContact', rui, { hide: true })).toThrow(IpcArgumentError);
});

it('a stale revision is refused with details-changed', async () => {
  const { rui, marta } = await ruiAndMarta();
  const invoke = invokeWith(() => db);
  const ruiRevision = contactDetailsRevision(db, rui),
    martaRevision = contactDetailsRevision(db, marta);
  updateContactProfile(db, rui, { name: 'Rui Silva Jr.' }, 2);
  updateContactProfile(db, marta, { relationship: 'Cousin' }, 2);
  expect(() => invoke('resetContactDetails', rui, ruiRevision)).toThrow('details-changed');
  expect(() => invoke('deleteContact', marta, martaRevision)).toThrow('details-changed');
  expect(profileOfContact(db, rui)).toMatchObject({ name: 'Rui Silva Jr.' });
  expect(profileOfContact(db, marta)).toMatchObject({ name: 'Marta Silva', relationship: 'Cousin' });
  expect(announced).toBe(0);
});

it('refuses a bad identity or a card identity before any write, and a failed write leaves nothing applied', () => {
  const invoke = invokeWith(() => db);
  expect(() =>
    invoke('createContact', { name: 'Ana', identities: [{ kind: 'phone', value: '555-01', placement: 'move' }] }),
  ).toThrow('invalid-phone');
  expect(() => invoke('detachIdentity', 'c1', { kind: 'card', value: 'x' })).toThrow(IpcArgumentError);
  expect(() => invoke('createContact', { name: 'Ana', groupIds: ['missing'] })).toThrow(/group-not-found/);
  expect(() => invoke('createContact', { name: '(No name)' })).toThrow(/name-required/);
  expect(db.prepare('SELECT count(*) FROM contacts').pluck().get()).toBe(0);
  expect(announced).toBe(0);
});

// Value: protects=the Identities page's Change… refusal reaches main (contact-management "Holders changed while choosing"); fails_when=the handler drops the expected holders, so a stale choice is saved; seam=IPC registry
it('setIdentityHolders forwards the holders Change… showed and refuses a stale choice', async () => {
  await stepContactProjection(db, 'US');
  insert(card('ana', 'Ana Lima', [{ kind: 'email', value: 'ana@example.test' }]));
  insert(card('bob', 'Bob Smith', [{ kind: 'email', value: 'bob@example.test' }]));
  for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
  const ana = contactOf('email', 'ana@example.test');
  const bob = contactOf('email', 'bob@example.test');
  const house = { kind: 'email' as const, value: 'house@example.test' };
  const invoke = invokeWith(() => db);
  await invoke('setIdentityHolders', house, [ana], null);
  const before = announced;
  // Change… showed Bob as the holder, but Ana holds it: refused, nothing changed, nothing announced.
  await expect(Promise.resolve().then(() => invoke('setIdentityHolders', house, [bob], null, [bob]))).rejects.toThrow(
    'holders-changed',
  );
  expect(holdersOf(db, house).map((h) => h.id)).toEqual([resolveContactId(db, ana)]);
  expect(announced).toBe(before);
  // The holders shown now: saved.
  await invoke('setIdentityHolders', house, [bob], null, [ana]);
  expect(holdersOf(db, house).map((h) => h.id)).toEqual([resolveContactId(db, bob)]);
});

// Value: protects=the reply box's channel choice (contact-reply D148): one row per Contact, source and account, the
// latest choice and its draft winning, written without holding the window; fails_when=the effect inserts a second row,
// keeps the old address or draft, or accepts a source the box cannot write through; seam=IPC registry
it('setContactReplyChannel upserts', async () => {
  const invoke = invokeWith(() => db);
  const choice = { contactId: 'c1', source: 'gmail', accountId: 'acct-1', address: 'jonas@northwind.example' };
  await invoke('setContactReplyChannel', { ...choice, draftRef: null });
  await invoke('setContactReplyChannel', { ...choice, address: 'j@berg.example', draftRef: 'compose-1' });
  expect(db.prepare('SELECT contact_id,source,account_id,address,draft_ref FROM contact_reply_channels').all()).toEqual(
    [{ contact_id: 'c1', source: 'gmail', account_id: 'acct-1', address: 'j@berg.example', draft_ref: 'compose-1' }],
  );
  expect(() => invoke('setContactReplyChannel', { ...choice, source: 'google-drive', draftRef: null })).toThrow(
    IpcArgumentError,
  );
  // A choice is not a Contact decision: People keeps its page.
  expect(announced).toBe(0);
  // The pane's reads are forwarded to the reader.
  // A gone draft is forgotten without moving the choice.
  const before = db.prepare('SELECT chosen_at FROM contact_reply_channels').pluck().get();
  await invoke('clearContactReplyDraft', {
    contactId: 'c1',
    source: 'gmail',
    accountId: 'acct-1',
    draftRef: 'compose-1',
  });
  expect(db.prepare('SELECT draft_ref,chosen_at FROM contact_reply_channels').get()).toEqual({
    draft_ref: null,
    chosen_at: before,
  });
  expect(announced).toBe(0);
  await expect(invoke('contactReplyChannels', 'nobody')).resolves.toEqual([]);
  await expect(invoke('contactAskChats', 'nobody')).resolves.toEqual([]);
  expect(reads).toEqual(['contactReplyChannels', 'contactAskChats']);
});
