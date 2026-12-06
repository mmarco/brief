/**
 * Consolidation is derived (canonical-contact-dedup): it reads imported
 * records and writes only its own tables. This guard is the promise in the
 * proposal — "nothing is written to a source table" — made checkable.
 */
import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { runContactClustering } from './contactClustering';
import { splitContactIdentity, mergeContacts } from './contactDecisions';
import { setContactKind } from './contactEntityKind';
import type { SourcePayload } from '../../source/contract';
import { indexAll } from '../rag/testing';
import { runRagSearch } from '../rag/search';
import { searchCurrentSources } from '../search';
import { undoContactDecision } from './contactDecisions';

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
/** Every table that holds imported data, an account, or acquisition state. */
function sourceTables(db: Db): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table'
   AND (name LIKE 'source_%' OR name LIKE 'gmail_%' OR name LIKE 'apple_%' OR name LIKE 'google_%' OR name LIKE 'imessage_%')
   AND name NOT LIKE 'source_projection_%' AND name NOT LIKE 'source_participant_%'
   ORDER BY name`,
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
}
function snapshot(db: Db): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of sourceTables(db)) out[table] = db.prepare(`SELECT * FROM ${table}`).all();
  return out;
}

it('leaves every source table byte-identical through a projection, a clustering pass and the user’s decisions', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('bob', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'bob@work.test', normalizedValue: 'bob@work.test' },
      { kind: 'phone', label: 'home', value: '(508) 555-1234', normalizedValue: '+15085551234' },
    ];
    insert(db, card);
    const other = fixturePayload('sam', 'google-contacts');
    if (other.source !== 'google-contacts') throw Error('fixture');
    other.displayName = 'Sam Smith';
    // A shared address joins the two cards (a shared phone alone no longer does: add-contact-management).
    other.identifiers = [
      { kind: 'phone', label: 'home', value: '(508) 555-1234', normalizedValue: '+15085551234' },
      { kind: 'email', label: 'home', value: 'bob@work.test', normalizedValue: 'bob@work.test' },
    ];
    insert(db, other);
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Silva' }];
    insert(db, mail);
    const message = fixturePayload('chat', 'imessage');
    insert(db, message);

    // The snapshot is taken with every record imported and before any Contact
    // exists, so anything consolidation writes to a source table would show.
    const before = snapshot(db);
    expect(Object.keys(before).length).toBeGreaterThan(8);

    await drain(db);
    const contactId = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='+15085551234'").get() as {
        contact_id: string;
      }
    ).contact_id;
    expect(db.prepare('SELECT count(*) n FROM contact_identities').get()).not.toEqual({ n: 0 });
    runContactClustering(db, Date.now(), { force: true });
    const moved = splitContactIdentity(
      db,
      contactId,
      { kind: 'card', value: 'google-contacts:people/sam' },
      Date.now(),
    );
    mergeContacts(db, contactId, moved, Date.now());
    setContactKind(db, contactId, 'service', Date.now());
    await drain(db);

    expect(snapshot(db)).toEqual(before);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('the own-address re-projection writes no source table and fetches nothing (add-multiple-google-accounts)', async () => {
  const db = open(':memory:');
  const realFetch = globalThis.fetch;
  const fetches: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetches.push(String(input));
    throw Error('no network');
  }) as typeof fetch;
  try {
    await stepContactProjection(db, 'US');
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [
      { role: 'sender', kind: 'email', value: 'me@work.test', name: 'Me' },
      { role: 'to', kind: 'email', value: 'ana@example.test' },
    ];
    insert(db, mail);
    await drain(db);
    // A Google account for that address, as a sign-in would leave it, then the snapshot.
    const work = ensureSourceAccount(db, 'google-calendar', 'me@work.test');
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(work.id);
    const before = snapshot(db);
    await drain(db);
    expect(db.prepare("SELECT count(*) n FROM contact_identities WHERE identity_value='me@work.test'").get()).toEqual({
      n: 0,
    });
    expect(snapshot(db)).toEqual(before);
    expect(fetches).toEqual([]);
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});

it('Search and every Contact decision leave the source tables and the search index untouched, and fetch nothing (read-contacts-through-identities)', async () => {
  const db = open(':memory:');
  const realFetch = globalThis.fetch;
  const fetches: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetches.push(String(input));
    throw Error('no network');
  }) as typeof fetch;
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('ana', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Costa';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' },
      { kind: 'phone', label: 'mobile', value: '(415) 555-1234', normalizedValue: '+14155551234' },
    ];
    insert(db, card);
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'ana.home@example.test', name: 'A. C.' }];
    insert(db, mail);
    await indexAll(db);
    await drain(db);
    const indexSnapshot = () => ({
      documents: db.prepare('SELECT * FROM rag_documents ORDER BY record_id').all(),
      chunks: db.prepare('SELECT id,record_id,seq,text FROM rag_chunks ORDER BY id').all(),
    });
    const before = { source: snapshot(db), index: indexSnapshot() };
    expect(before.index.chunks.length).toBeGreaterThan(0);

    const engine = {
      query: async (r: { query: string; k?: number }) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null),
    };
    const search = (text: string) => searchCurrentSources(db, text, engine, undefined, { region: 'US' });
    const contactOf = (value: string) =>
      (
        db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').get(value) as {
          contact_id: string;
        }
      ).contact_id;
    for (const text of ['ana costa', '(415) 555-12', 'ana@wo', 'widgets']) await search(text);
    const ana = contactOf('ana@work.test'),
      home = contactOf('ana.home@example.test');
    const survivor = mergeContacts(db, ana, home, Date.now());
    await search('ana costa');
    const splitAt = Date.now();
    splitContactIdentity(db, survivor, { kind: 'email', value: 'ana.home@example.test' }, splitAt);
    undoContactDecision(
      db,
      {
        decision: 'split',
        decidedAt: splitAt,
        pairs: [
          { a: { kind: 'card', value: 'apple-contacts:ana' }, b: { kind: 'email', value: 'ana.home@example.test' } },
        ],
      },
      Date.now(),
    );
    setContactKind(db, survivor, 'service', Date.now());
    runContactClustering(db, Date.now());
    await search('ana costa');

    expect({ source: snapshot(db), index: indexSnapshot() }).toEqual(before);
    expect(fetches).toEqual([]);
  } finally {
    globalThis.fetch = realFetch;
    db.close();
  }
});

/**
 * add-contact-management (D124): which Contacts hold an identity is
 * contact_identity_holders. contact_identities.contact_id is only the primary
 * holder (gstack-shortcut(dec-holders-primary-column)), so a reader that joins
 * a record's parties to it would credit a shared landline to one person.
 */
const PARTY_JOIN_TO_PRIMARY =
  /JOIN\s+contact_identities\s+(\w+)\s+ON\s+(?:\$\{partyOfContactSql\(|\1\.identity_kind\s*=\s*(?:p|cp|sp|p2)\.identity_kind)/;
it('flags a party joined to the primary holder column', () => {
  expect(PARTY_JOIN_TO_PRIMARY.test("LEFT JOIN contact_identities i ON ${partyOfContactSql('p','i',null)}")).toBe(true);
  expect(
    PARTY_JOIN_TO_PRIMARY.test(
      'JOIN contact_identities ci ON ci.identity_kind=cp.identity_kind AND ci.identity_value=cp.identity_value',
    ),
  ).toBe(true);
  expect(PARTY_JOIN_TO_PRIMARY.test("LEFT JOIN contact_identity_holders i ON ${partyOfContactSql('p','i',null)}")).toBe(
    false,
  );
});
it('no module joins a record’s parties to contact_identities.contact_id', () => {
  const root = join(__dirname, '..', '..');
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      if (PARTY_JOIN_TO_PRIMARY.test(readFileSync(path, 'utf8'))) offenders.push(path.slice(root.length + 1));
    }
  };
  walk(root);
  expect(offenders).toEqual([]);
});
