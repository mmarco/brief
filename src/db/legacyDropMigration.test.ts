/**
 * Migration 035 (design.md Decision 8) on a 034 profile built by the real
 * import paths: what it drops, what it keeps, and that every current reader
 * and writer works on the result.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, getStats, LATEST_SCHEMA_VERSION, LegacyProfileNotCleanedError, type Db } from './index';
import { openAt } from './testing/openAt';
import {
  beginSourceOperation,
  getSourceConnection,
  ensureSourceAccount,
  setSourceEnabled,
} from './source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from './source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './source/sourceRetrieval';
import { enqueueProjection, projectionStatus } from './source/sourceProjection';
import { activateGmail, finishGmailImport } from './gmail/gmailAccounts';
import { finishImessageWalk, IMESSAGE_FIXTURE_STORE } from './imessage/imessageAccounts';
import { activateSingleAccount } from './source/sourceRepositoryHelpers';
import { gmailRepository } from './gmail/gmail';
import { imessageRepository } from './imessage/imessage';
import { removeSourceRecords, type MigratedSource } from './source/sourceRetention';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { runContactClustering, resolveContactId } from './contacts/contactClustering';
import { mergeContacts } from './contacts/contactDecisions';
import { listContacts, listContactsPage, getContact } from './contacts/contacts';
import { inspectionSummaries, listInspectedContent, inspectContent } from './source/sourceInspection';
import { appleNotesControlGeneration } from './apple/appleNotes';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload } from '../index/testing/sourceFixture';
import { normalizeContent } from '../shared/node/contentNormalization';
import { INSPECTION_SOURCES } from '../shared/web/sourceInspection';
import type { SourceKind } from '../source/contract';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { runAppleNotesSource } from '../main/appleNotesSourceDriver';
import { runAppleMailSource } from '../main/appleMailSourceDriver';
import { appleMailDriverFixture } from '../main/testing/appleMailDriverFixture';
import { disconnectSource, type RetentionPorts } from '../main/sourceRetention';

/** iMessage activation as a 034 build ran it: today's also records an unread start, in a table 081 adds. */
function activateImessageAt034(db: Db): { id: string; generation: number } {
  const { account, connection } = activateSingleAccount(
    db,
    'imessage',
    IMESSAGE_FIXTURE_STORE,
    'Messages fixture',
    'imessage-cleanup-pending',
  );
  db.prepare("INSERT INTO imessage_cutover_state(account_id,phase,lower_bound) VALUES(?,'importing',0)").run(
    account.id,
  );
  return { id: account.id, generation: connection.generation };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LEGACY_TABLES = [
  'content',
  'content_contacts',
  'content_topics',
  'topics',
  'groups',
  'group_contacts',
  'briefs',
  'brief_jobs',
  'contact_identifiers',
  'gmail_disconnect_pending',
  'source_legacy_cleanup',
  'legacy_cleanup_state',
];
const n = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const tableExists = (db: Db, name: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

function ingest(
  db: Db,
  source: 'gmail' | 'imessage',
  accountId: string,
  keys: string[],
  participants?: Array<{ role: 'sender'; kind: 'email'; value: string }>,
): void {
  const op = beginSourceOperation(db, accountId, 'test');
  const repos = { gmail: gmailRepository, imessage: imessageRepository };
  new SourceIngestion(db, repos, { limits: { records: 100, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source,
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: `b-${keys.join('-')}`,
      sequence: 0,
      checkpoint: { at: 1 },
      type: 'batch',
      terminal: true,
      mutations: keys.map((k) => {
        const payload = fixturePayload(k, source as SourceKind);
        if (participants && payload.source === 'gmail') payload.participants = participants;
        return { type: 'upsert' as const, payload };
      }),
    },
    'available',
  );
}
/** A card, written the way the card repositories write one. */
function card(db: Db, key: string, name: string, email: string): SourceRecord {
  const payload = fixturePayload(key, 'apple-contacts');
  if (payload.source !== 'apple-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
  const account = ensureSourceAccount(db, 'apple-contacts', 'apple-contacts');
  const record: SourceRecord = {
    id: `apple-contacts:${key}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: 'apple-contacts',
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES['apple-contacts'].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function drainContacts(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
function ports(db: Db): RetentionPorts {
  return {
    quiesce: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    deleteRecords: vi.fn(async (source: MigratedSource, account: string) => {
      removeSourceRecords(db, source, account);
    }),
    cleanupFiles: vi.fn(async () => {}),
  };
}

interface Fixture {
  dir: string;
  path: string;
  gmail: string;
  oldGmail: string;
  imessage: string;
  merged: { survivor: string; loser: string };
}

/** A 034 profile with every kind of current data, and legacy rows next to it. */
async function build034(
  opts: { cleaned: boolean; legacy: boolean } = { cleaned: true, legacy: true },
): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-035-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const db = openAt(path, 34);
  try {
    await stepContactProjection(db, 'US');
    // A disabled Gmail mailbox with retained records, then the current one.
    const old = activateGmail(db, 'old@example.test', 0);
    ingest(db, 'gmail', old.id, ['o1']);
    setSourceEnabled(db, old.id, false);
    const gmail = activateGmail(db, 'me@example.test', 0);
    expect(getSourceConnection(db, old.id).enabled).toBe(0);
    ingest(db, 'gmail', gmail.id, ['g1', 'g2'], [{ role: 'sender', kind: 'email', value: 'anna@example.test' }]);
    ingest(db, 'gmail', gmail.id, ['g3'], [{ role: 'sender', kind: 'email', value: 'bob@example.test' }]);
    finishGmailImport(db, gmail.id);
    const im = activateImessageAt034(db);
    ingest(db, 'imessage', im.id, ['m1']);
    finishImessageWalk(db, im.id, im.generation, 10);
    // What a 034 build left mid-retirement.
    db.prepare(
      "UPDATE gmail_cutover_state SET phase='retiring',cleanup_error='cleanup-pending' WHERE account_id=?",
    ).run(gmail.id);
    db.prepare(
      "UPDATE imessage_cutover_state SET phase='retiring',cleanup_error='legacy-store-unverified' WHERE account_id=?",
    ).run(im.id);
    // Apple Mail and Apple Notes through their real drivers.
    const mail = await appleMailDriverFixture();
    mail.db.close();
    dirs.push(mail.root);
    // Build historical metadata through the real driver; today's file naming
    // pipeline requires migrations 045–046, which this 034 fixture must not apply.
    await runAppleMailSource(db, { ...mail.options, step: 'metadata' });
    db.prepare("UPDATE apple_mail_cutover_state SET phase='retiring'").run();
    db.prepare('UPDATE apple_mail_control SET retirement_pending=1').run();
    const notes = join(dir, 'NoteStore.sqlite');
    makeSourceNoteStore(notes).close();
    await runAppleNotesSource(db, {
      path: notes,
      activate: true,
      controlGeneration: appleNotesControlGeneration(db),
      signal: new AbortController().signal,
    });
    db.prepare('UPDATE apple_notes_control SET retirement_pending=1').run();
    // Contacts: two cards, one sharing Anna's address, then a user merge.
    card(db, 'anna-card', 'Anna Lima', 'anna@example.test');
    card(db, 'bob-card', 'Bob Smith', 'bob@example.test');
    await drainContacts(db);
    const anna =
      n(db, "SELECT count(*) n FROM contact_identities WHERE identity_value='anna@example.test'") &&
      (
        db.prepare("SELECT contact_id id FROM contact_identities WHERE identity_value='anna@example.test'").get() as {
          id: string;
        }
      ).id;
    const bob = (
      db.prepare("SELECT contact_id id FROM contact_identities WHERE identity_value='bob@example.test'").get() as {
        id: string;
      }
    ).id;
    const survivor = mergeContacts(db, anna as string, bob, 5);
    const loser = survivor === bob ? (anna as string) : bob;
    // A saved chat with a copy, and a retrieval document.
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat','Saved',1,1)").run();
    db.prepare(
      "INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at) VALUES('msg','chat',0,'user','q','complete',1,1)",
    ).run();
    db.prepare(
      "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,attached_at) VALUES('item','chat','msg','gmail:legacy','gmail','personal',1,'{}','copied text','manual',1)",
    ).run();
    const g1 = db
      .prepare("SELECT id,account_id,revision FROM source_records WHERE native_key LIKE '%g1%' AND kind='gmail'")
      .get() as { id: string; account_id: string; revision: number };
    db.prepare(
      `INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at)
      VALUES(?,?,'gmail',?,'t','h',1,'work','ok',1)`,
    ).run(g1.id, g1.account_id, g1.revision);
    if (opts.legacy) {
      const ts = 1;
      db.prepare(
        "INSERT INTO contacts(id,display_name,avatar_uri,metadata_json,created_at,updated_at) VALUES('legacy-only','Old Card','file:///a.png','{\"organization\":\"Old\"}',1,1)",
      ).run();
      db.prepare(
        "INSERT INTO contact_identifiers(contact_id,kind,value,source) VALUES('legacy-only','email','old@legacy.test','apple-contacts')",
      ).run();
      db.prepare(
        "INSERT INTO contact_identifiers(contact_id,kind,value,source) VALUES(?,'email','anna@example.test','gmail')",
      ).run(survivor);
      db.prepare(
        "INSERT INTO content(id,source,context,timestamp,body,created_at,updated_at) VALUES('gmail:legacy','gmail','personal',1,'old body',1,1)",
      ).run();
      db.prepare("INSERT INTO content_contacts(content_id,contact_id) VALUES('gmail:legacy','legacy-only')").run();
      db.prepare("INSERT INTO topics(id,name,origin,created_at,updated_at) VALUES('t','Topic','user',?,?)").run(ts, ts);
      db.prepare("INSERT INTO content_topics(content_id,topic_id) VALUES('gmail:legacy','t')").run();
      db.prepare("INSERT INTO groups(id,name,origin,created_at,updated_at) VALUES('g','Group','user',?,?)").run(ts, ts);
      db.prepare("INSERT INTO group_contacts(group_id,contact_id) VALUES('g','legacy-only')").run();
      db.prepare(
        "INSERT INTO briefs(entity_type,entity_id,version,body,citations_json,generated_at,source_input_hash,generator) VALUES('contact','legacy-only',1,'b','[]',1,'h','template')",
      ).run();
      db.prepare("INSERT INTO brief_jobs(entity_type,entity_id,enqueued_at) VALUES('contact','legacy-only',1)").run();
      db.prepare("INSERT INTO source_legacy_cleanup(source,created_at) VALUES('gmail',1)").run();
    }
    // A Contact only a redirect still points at survives too.
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('redirect-target','Kept by a redirect',1,1)",
    ).run();
    db.prepare(
      "INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES('gone','redirect-target',1)",
    ).run();
    if (opts.cleaned)
      db.prepare(
        "INSERT INTO legacy_cleanup_state(singleton,manifest_id,phase,completed_at) VALUES(1,'m','complete',1)",
      ).run();
    db.pragma('wal_checkpoint(TRUNCATE)');
    return { dir, path, gmail: gmail.id, oldGmail: old.id, imessage: im.id, merged: { survivor, loser } };
  } finally {
    db.close();
  }
}

/** Counts that 035 must leave alone. */
function preserved(db: Db): Record<string, unknown> {
  const all = (sql: string): unknown => db.prepare(sql).all();
  return {
    records: all('SELECT id,account_id,kind,revision,state FROM source_records ORDER BY id'),
    accounts: all('SELECT id,source,account_key FROM source_accounts ORDER BY id'),
    connections: all('SELECT account_id,enabled,generation,phase FROM source_connections ORDER BY account_id'),
    checkpoints: n(db, 'SELECT count(*) n FROM source_checkpoints'),
    identities: all('SELECT identity_kind,identity_value,contact_id FROM contact_identities ORDER BY 1,2'),
    cards: all('SELECT record_id,contact_id FROM contact_source_cards ORDER BY 1'),
    // Parties associated with a Contact through their identities, the one
    // association after 043 dropped the card-match table.
    participants: n(
      db,
      `SELECT count(*) n FROM source_participant_identifiers p JOIN contact_identities i
      ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value WHERE p.self=0 AND p.resource=0`,
    ),
    decisions: all('SELECT * FROM contact_decisions ORDER BY 1,2,3,4'),
    redirects: all('SELECT old_contact_id,contact_id FROM contact_id_redirects ORDER BY 1'),
    chats: all('SELECT id FROM chats'),
    copies: all('SELECT id,content_id,body_snapshot FROM chat_context_items'),
    rag: n(db, 'SELECT count(*) n FROM rag_documents'),
    coverage: {
      gmail: all('SELECT account_id,last_success_at,lower_bound FROM gmail_cutover_state ORDER BY 1'),
      imessage: all(
        'SELECT account_id,last_success_at,lower_bound,walk_completed_at FROM imessage_cutover_state ORDER BY 1',
      ),
      mail: all('SELECT account_id,last_success_at,lower_bound FROM apple_mail_cutover_state ORDER BY 1'),
      notes: all('SELECT account_id,last_success_at FROM apple_notes_cutover_state ORDER BY 1'),
    },
  };
}

describe('migration 035: drop the legacy storage', () => {
  it('drops the legacy tables and legacy-only Contacts, and keeps every current row and coverage', async () => {
    const f = await build034();
    const before = openAt(f.path, 34);
    const kept = preserved(before);
    const contactsBefore = n(before, 'SELECT count(*) n FROM contacts');
    before.close();

    const db = open(f.path);
    try {
      for (const table of LEGACY_TABLES) expect(tableExists(db, table), table).toBe(false);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(preserved(db)).toEqual(kept);
      // Only the legacy-only Contact went; the redirect target stays.
      expect(n(db, "SELECT count(*) n FROM contacts WHERE id='legacy-only'")).toBe(0);
      expect(n(db, "SELECT count(*) n FROM contacts WHERE id='redirect-target'")).toBe(1);
      expect(n(db, 'SELECT count(*) n FROM contacts')).toBe(contactsBefore - 1);
      // Coverage phases lose only their retirement step.
      expect(db.prepare('SELECT phase,cleanup_error FROM gmail_cutover_state WHERE account_id=?').get(f.gmail)).toEqual(
        { phase: 'complete', cleanup_error: null },
      );
      expect(
        db.prepare('SELECT phase,cleanup_error FROM imessage_cutover_state WHERE account_id=?').get(f.imessage),
      ).toEqual({ phase: 'complete', cleanup_error: null });
      expect(db.prepare("SELECT count(*) n FROM apple_mail_cutover_state WHERE phase='retiring'").get()).toEqual({
        n: 0,
      });
      expect(db.prepare('SELECT retirement_pending r FROM apple_mail_control').get()).toEqual({ r: 0 });
      expect(db.prepare('SELECT retirement_pending r FROM apple_notes_control').get()).toEqual({ r: 0 });
      // The next launch applies nothing.
      expect(n(db, 'SELECT max(version) n FROM schema_migrations')).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      db.close();
    }
    const again = open(f.path);
    again.close();
  });

  it('serves every current reader, Disconnect and the Contact passes on the migrated profile', async () => {
    const f = await build034();
    const db = open(f.path);
    try {
      // Contacts: list, page and open, including through a redirect.
      const people = listContacts(db);
      expect(people.length).toBeGreaterThan(0);
      expect(listContactsPage(db, { limit: 50, filter: 'all' }).total).toBe(people.length);
      const survivor = getContact(db, f.merged.survivor)!;
      expect(survivor.identifiers.map((i) => i.value)).toEqual(
        expect.arrayContaining(['anna@example.test', 'bob@example.test']),
      );
      expect(survivor.contentCount).toBeGreaterThan(0);
      expect(getContact(db, f.merged.loser)?.id).toBe(f.merged.survivor);
      expect(resolveContactId(db, 'gone')).toBe('redirect-target');
      // Debug stats.
      expect(getStats(db)).toMatchObject({
        sourceRecords: n(db, "SELECT count(*) n FROM source_records WHERE state='live'"),
      });
      // Inspecting each source.
      const summaries = inspectionSummaries(db);
      for (const source of INSPECTION_SOURCES)
        expect(
          summaries.some((s) => s.source === source),
          source,
        ).toBe(true);
      for (const summary of summaries.filter((s) => s.accountId && s.count > 0)) {
        const page = listInspectedContent(db, { source: summary.source, accountId: summary.accountId!, limit: 5 });
        expect(page.rows.length, summary.source).toBeGreaterThan(0);
        expect(inspectContent(db, page.rows[0]!.id), summary.source).not.toBeNull();
      }
      expect(inspectContent(db, 'gmail:legacy')).toBeNull();
      // Keep, then delete with reconnect refused while deletion is pending.
      expect(await disconnectSource(db, 'imessage', 'keep', ports(db))).toEqual({ cleanup: 'complete' });
      expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(1);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(f.oldGmail);
      expect(() => activateGmail(db, 'old@example.test', 0)).toThrow('Gmail cleanup pending');
      db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(f.oldGmail);
      expect(await disconnectSource(db, 'gmail', 'delete', ports(db))).toEqual({ cleanup: 'complete' });
      expect(n(db, 'SELECT count(*) n FROM gmail_messages')).toBe(0);
      // The saved chat keeps its copy (D50).
      expect(db.prepare("SELECT body_snapshot FROM chat_context_items WHERE id='item'").get()).toEqual({
        body_snapshot: 'copied text',
      });
      // A projection step and a clustering pass run cleanly afterwards.
      await drainContacts(db);
      db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
      expect(runContactClustering(db, 10).refused).toBe(false);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('refuses a profile with legacy rows and no cleanup marker, leaving it byte-identical', async () => {
    const f = await build034({ cleaned: false, legacy: true });
    const bytes = readFileSync(f.path);
    expect(() => open(f.path)).toThrow(LegacyProfileNotCleanedError);
    expect(readFileSync(f.path).equals(bytes)).toBe(true);
    const db = openAt(f.path, 34);
    try {
      expect(n(db, 'SELECT max(version) n FROM schema_migrations')).toBe(34);
      expect(tableExists(db, 'content')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('applies to a current-build profile with no legacy rows and no marker, and to a fresh one', async () => {
    const f = await build034({ cleaned: false, legacy: false });
    const db = open(f.path);
    try {
      for (const table of LEGACY_TABLES) expect(tableExists(db, table), table).toBe(false);
      expect(n(db, "SELECT count(*) n FROM contacts WHERE id='redirect-target'")).toBe(1);
    } finally {
      db.close();
    }
    const fresh = open(':memory:');
    try {
      expect(n(fresh, 'SELECT max(version) n FROM schema_migrations')).toBe(LATEST_SCHEMA_VERSION);
      for (const table of LEGACY_TABLES) expect(tableExists(fresh, table), table).toBe(false);
    } finally {
      fresh.close();
    }
  });

  it('refuses an older rollback-journal profile without touching its bytes or journal mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-035-delete-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 30);
    old
      .prepare(
        "INSERT INTO content(id,source,context,timestamp,body,created_at,updated_at) VALUES('x','gmail','work',1,'b',1,1)",
      )
      .run();
    old.pragma('wal_checkpoint(TRUNCATE)');
    old.pragma('journal_mode = DELETE');
    old.close();
    const bytes = readFileSync(path);
    expect(() => open(path)).toThrow(LegacyProfileNotCleanedError);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(existsSync(`${path}-wal`) ? readFileSync(`${path}-wal`).length : 0).toBe(0);
  });

  it('refuses an older profile before any earlier migration applies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-035-old-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 30);
    old
      .prepare(
        "INSERT INTO content(id,source,context,timestamp,body,created_at,updated_at) VALUES('x','gmail','work',1,'b',1,1)",
      )
      .run();
    old.pragma('wal_checkpoint(TRUNCATE)');
    old.close();
    const bytes = readFileSync(path);
    expect(() => open(path)).toThrow(LegacyProfileNotCleanedError);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });
});
