/**
 * Disconnect and consolidation (canonical-contact-dedup): keeping the data
 * keeps the people, deleting it removes only that source's identities, and
 * the user's decisions are never collateral either way.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from '../source/sourceRetention';
import { mergeContacts, splitContactIdentity } from './contactDecisions';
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
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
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
const identityCount = (db: Db): number =>
  (db.prepare('SELECT count(*) n FROM contact_identities').get() as { n: number }).n;

it('keeps Contacts, identities and decisions when a Disconnect keeps the data', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const gmailRecord = insert(db, mail('m1', [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    const card = fixturePayload('bob', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [{ kind: 'email', label: 'work', value: 'bob@work.test', normalizedValue: 'bob@work.test' }];
    insert(db, card);
    await drain(db);
    const before = identityCount(db);
    expect(before).toBe(3);

    // Keep mode: the account is disabled and fenced, nothing is deleted.
    setSourceEnabled(db, gmailRecord.account_id, false);
    await drain(db);
    expect(identityCount(db)).toBe(before);
    expect(
      db.prepare("SELECT count(*) n FROM contact_identities WHERE identity_value='ana@example.test'").get(),
    ).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});

it('removes only the deleted source’s identities, and never the user’s decisions', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    // One person reached from two sources after the user explicitly joins the
    // message-only address to the card's address.
    const card = fixturePayload('bob', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [{ kind: 'email', label: 'work', value: 'bob@work.test', normalizedValue: 'bob@work.test' }];
    insert(db, card);
    const gmailRecord = insert(db, mail('m1', [{ role: 'sender', value: 'bob@home.test', name: 'Bob Smith' }]));
    await drain(db);
    const home = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@home.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const work = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@work.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const together = mergeContacts(db, work, home, Date.now());
    expect(
      (
        db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@work.test'").get() as {
          contact_id: string;
        }
      ).contact_id,
    ).toBe(together);

    // The user says they are not the same person, then deletes Gmail's data.
    splitContactIdentity(db, together, { kind: 'email', value: 'bob@home.test' }, Date.now());
    // One cut per identity it was grouped with: the card and the address on it.
    const decisions = db
      .prepare("SELECT * FROM contact_decisions WHERE decision='split' ORDER BY a_kind,a_value,b_kind,b_value")
      .all();
    expect(decisions).toHaveLength(2);

    beginSourceDisconnect(db, 'gmail', 'delete', gmailRecord.account_id);
    removeSourceRecords(db, 'gmail', gmailRecord.account_id);
    // While the account is deleting its records are ineligible, so its people
    // are already hidden; the projection catches up once the account settles.
    expect(db.prepare("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@home.test'").get()).toEqual({
      n: 1,
    });
    finishSourceAccountDeletion(db, 'gmail', gmailRecord.account_id);
    await drain(db);

    // Gmail's identity is gone with its records; the card's person is untouched.
    expect(db.prepare("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@home.test'").get()).toEqual({
      n: 0,
    });
    expect(db.prepare("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@work.test'").get()).toEqual({
      n: 1,
    });
    // The decision outlives the data: reconnecting Gmail must not undo it.
    expect(db.prepare('SELECT * FROM contact_decisions ORDER BY a_kind,a_value,b_kind,b_value').all()).toEqual(
      decisions,
    );
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
