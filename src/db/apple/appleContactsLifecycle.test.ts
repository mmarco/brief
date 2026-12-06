/**
 * Apple Contacts deletion on the shared keep/delete path (task 11.8), db-level
 * pieces only: beginAppleContactsDeletion (through beginSourceDisconnect),
 * removeSourceRecords, appleContactsCardLinksRemain,
 * finishSourceAccountDeletion, then settleAppleContactsDeletion with a
 * projection callback, and adoptLegacyDeletions. The order is records ->
 * finish (phase back to idle, the Contacts journal stays pending) -> settle,
 * because the Contact projection takes work only from idle accounts; settle
 * clears the journal once the deleted cards' associations are gone. The main-process
 * orchestration and boot replay are covered in src/main/deletionReplay.test.ts.
 * This file lives in src/db and imports nothing from src/main: cards are
 * imported through the connector and SourceIngestion directly.
 */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../source/sourceAccounts';
import { createContactsFixture } from '../../connectors/apple-contacts/test-fixtures';
import { AppleContactsSourceConnector } from '../../connectors/apple-contacts/source-connector';
import {
  CONTACTS_SNAPSHOT_MAX_BYTES,
  CONTACTS_SNAPSHOT_MAX_CARDS,
} from '../../connectors/apple-contacts/source-snapshot';
import { SourceIngestion } from '../../index/sourceIngestion';
import { appleContactsRepository } from './appleContactsRepository';
import {
  appleContactsAccounts,
  appleContactsCardLinksRemain,
  beginAppleContactsDeletion,
  settleAppleContactsDeletion,
} from './appleContactsLifecycle';
import {
  adoptLegacyDeletions,
  beginSourceDisconnect,
  deletingAccounts,
  finishSourceAccountDeletion,
  removeSourceRecords,
  sourceDeletionPending,
} from '../source/sourceRetention';
import { stepContactProjection } from '../contacts/contactProjection';
import { observeSourceLifecycle } from '../../shared/node/sourceLifecycle';

const FIXTURE_ACCOUNT = 'fixture:contacts-v1';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Operation = { generation: number; ingestion_operation_id: string | null };
/** One fixture import of the account, as the backfill worker runs it; returns the operation it ran under. */
async function importCards(
  db: Db,
  accountId: string,
  operation: Operation = beginSourceOperation(db, accountId, 'cards'),
): Promise<Operation> {
  const ingestion = new SourceIngestion(
    db,
    { 'apple-contacts': appleContactsRepository },
    { limits: { records: CONTACTS_SNAPSHOT_MAX_CARDS, bytes: CONTACTS_SNAPSHOT_MAX_BYTES } },
  );
  const connector = new AppleContactsSourceConnector({
    native: createContactsFixture(),
    accountId,
    generation: operation.generation,
    ingestionOperationId: operation.ingestion_operation_id!,
    phoneRegion: 'US',
  });
  await connector.initialize({ stateDir: '' });
  for await (const envelope of connector.backfill()) ingestion.accept(envelope, 'available');
  return operation;
}
const project = async (db: Db): Promise<{ status: string }> => {
  await stepContactProjection(db, 'US');
  return { status: 'current' };
};
const appleCards = (db: Db): unknown =>
  db.prepare("SELECT count(*) n FROM contact_source_cards WHERE source='apple-contacts'").get();

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contact-cleanup-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy',1,1)").run();
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved',1,1)").run();
  const mail = ensureSourceAccount(db, 'gmail', 'mail@example.test');
  db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES('other',?,'m-1','gmail',1,'input',1,'payload','live')`,
  ).run(mail.id);
  const a = ensureSourceAccount(db, 'apple-contacts', FIXTURE_ACCOUNT);
  setSourceEnabled(db, a.id, true);
  const operation = await importCards(db, a.id);
  for (let pass = 0; pass < 5; pass++) await stepContactProjection(db, 'US');
  expect(appleCards(db)).toEqual({ n: 5 });
  return { db, account: a.id, operation };
}
/** Canonical Contacts, saved chats and other sources' records survive. */
function expectOthersUntouched(db: Db): void {
  expect(db.prepare("SELECT 1 FROM contacts WHERE id='legacy'").get()).toBeDefined();
  expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual({ n: 1 });
  expect(db.prepare("SELECT state FROM source_records WHERE id='other'").get()).toEqual({ state: 'live' });
}

/** Once the deletion has finished, only the canonical Contact that predates the import is left. */
const expectOnlyLegacyContact = (db: Db): void => {
  expect(db.prepare('SELECT count(*) n FROM contacts').get()).toEqual({ n: 1 });
};

/** Begin the deletion and remove every card record. */
async function removeAll(db: Db, account: string): Promise<void> {
  beginSourceDisconnect(db, 'apple-contacts', 'delete');
  expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(5);
}
/** Finished but not settled: the account is idle, the Contacts journal pending, and a new walk or keep is refused. */
function expectAwaitingSettle(db: Db, account: string): void {
  expect(getSourceConnection(db, account)).toMatchObject({ enabled: 0, phase: 'idle' });
  expect(appleContactsAccounts(db)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
  expect(deletingAccounts(db, 'apple-contacts')).toEqual([]);
  expect(sourceDeletionPending(db, 'apple-contacts')).toBe(true);
  expect(() => beginSourceDisconnect(db, 'apple-contacts', 'keep')).toThrow('contacts-cleanup-pending');
}
/** Settled: associations gone and the journal cleared. */
function expectSettled(db: Db, account: string): void {
  expect(appleContactsCardLinksRemain(db, account)).toBe(false);
  expect(appleCards(db)).toEqual({ n: 0 });
  expect(appleContactsAccounts(db)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'idle' }]);
  expect(
    db
      .prepare(
        'SELECT cleanup_error,last_authoritative_at,cutover_phase FROM apple_contacts_account_state WHERE account_id=?',
      )
      .get(account),
  ).toEqual({ cleanup_error: null, last_authoritative_at: null, cutover_phase: 'importing' });
  expect(getSourceConnection(db, account).phase).toBe('idle');
  expect(sourceDeletionPending(db, 'apple-contacts')).toBe(false);
  expect(db.prepare('SELECT count(*) n FROM source_checkpoints WHERE account_id=?').get(account)).toEqual({ n: 0 });
  expectOthersUntouched(db);
  expectOnlyLegacyContact(db);
  expect(db.pragma('foreign_key_check')).toEqual([]);
}

it('fences and removes only Apple source cards, including a restarted cleanup', async () => {
  const { db, account, operation } = await setup();
  try {
    expect(beginSourceDisconnect(db, 'apple-contacts', 'delete')).toEqual([account]);
    expect(appleContactsAccounts(db)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
    expect(getSourceConnection(db, account).phase).toBe('deleting');
    expect(sourceDeletionPending(db, 'apple-contacts')).toBe(true);
    // A walk that began before the Disconnect cannot write after it.
    await expect(importCards(db, account, operation)).rejects.toThrow();
    expect(() => finishSourceAccountDeletion(db, 'apple-contacts', account)).toThrow('records-remain');
    expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(5);
    // A restarted removal finds nothing left to do.
    expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(0);
    expect(appleContactsAccounts(db)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
    expect(
      db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='deleted'").get(account),
    ).toEqual({ n: 5 });
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
    // Tombstones alone do not settle it: finish returns the account to idle
    // with the associations still there, and the journal stays pending.
    expect(appleContactsCardLinksRemain(db, account)).toBe(true);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    expect(appleContactsCardLinksRemain(db, account)).toBe(true);
    expectAwaitingSettle(db, account);
    expect(() => finishSourceAccountDeletion(db, 'apple-contacts', account)).toThrow('deletion-not-pending');
    expectOthersUntouched(db);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('settling after finish runs the Contact projection until the deleted cards are gone, then clears the journal', async () => {
  const { db, account } = await setup();
  try {
    await removeAll(db, account);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    expectAwaitingSettle(db, account);
    let calls = 0;
    await settleAppleContactsDeletion(db, account, async () => {
      calls++;
      return project(db);
    });
    expect(calls).toBeGreaterThan(0);
    expectSettled(db, account);
    // Settling again is a no-op.
    await settleAppleContactsDeletion(db, account, async () => {
      calls = -1;
      return project(db);
    });
    expect(calls).toBeGreaterThan(0);
    expectSettled(db, account);
  } finally {
    db.close();
  }
});

it('an unavailable projection keeps the deletion pending', async () => {
  const { db, account } = await setup();
  try {
    await removeAll(db, account);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    let calls = 0;
    await expect(
      settleAppleContactsDeletion(db, account, async () => {
        calls++;
        return { status: 'unavailable' };
      }),
    ).rejects.toThrow('Contacts cleanup projection pending');
    expect(calls).toBe(1);
    expect(appleCards(db)).toEqual({ n: 5 });
    expect(appleContactsCardLinksRemain(db, account)).toBe(true);
    expectAwaitingSettle(db, account);
    // Boot adopts the pending journal again so the replay re-runs every stage.
    adoptLegacyDeletions(db);
    expect(deletingAccounts(db, 'apple-contacts')).toEqual([account]);
    expectOthersUntouched(db);
  } finally {
    db.close();
  }
});

it('a later settle finishes a deletion an unavailable projection left pending', async () => {
  const { db, account } = await setup();
  try {
    await removeAll(db, account);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    await expect(settleAppleContactsDeletion(db, account, async () => ({ status: 'unavailable' }))).rejects.toThrow(
      'Contacts cleanup projection pending',
    );
    // The next boot: adopted, then records (none left), finish, settle.
    adoptLegacyDeletions(db);
    expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(0);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    await settleAppleContactsDeletion(db, account, () => project(db));
    expectSettled(db, account);
    expect(deletingAccounts(db, 'apple-contacts')).toEqual([]);
  } finally {
    db.close();
  }
});

it('Apple Contacts refuses a named account and a keep while its deletion is pending', async () => {
  const { db, account } = await setup();
  try {
    expect(() => beginSourceDisconnect(db, 'apple-contacts', 'delete', account)).toThrow('unsupported-account-target');
    beginAppleContactsDeletion(db);
    expect(() => beginSourceDisconnect(db, 'apple-contacts', 'keep')).toThrow('contacts-cleanup-pending');
  } finally {
    db.close();
  }
});

/** An older build removed the records, set the phase back to idle and kept only the Contacts journal pending. */
function olderBuildRemoval(db: Db, account: string): void {
  beginAppleContactsDeletion(db);
  removeSourceRecords(db, 'apple-contacts', account);
  db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(account);
  expect(deletingAccounts(db, 'apple-contacts')).toEqual([]);
}
/** Boot's order for an adopted journal: records (none left), finish, settle. */
async function replayAdopted(db: Db, account: string): Promise<void> {
  adoptLegacyDeletions(db);
  expect(deletingAccounts(db, 'apple-contacts')).toEqual([account]);
  expect(getSourceConnection(db, account)).toMatchObject({ enabled: 0, phase: 'deleting' });
  expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(0);
  finishSourceAccountDeletion(db, 'apple-contacts', account);
  expectAwaitingSettle(db, account);
  await settleAppleContactsDeletion(db, account, () => project(db));
}

it("adopts an older build's journal (cleanup pending, phase idle) whose projection had run, and finishes it", async () => {
  const { db, account } = await setup();
  try {
    olderBuildRemoval(db, account);
    // The older build's projection ran (its phase was idle) before it crashed.
    for (let pass = 0; pass < 5; pass++) await stepContactProjection(db, 'US');
    expect(appleCards(db)).toEqual({ n: 0 });
    expect(appleContactsAccounts(db)).toMatchObject([{ id: account, cleanup_phase: 'pending' }]);
    await replayAdopted(db, account);
    expectSettled(db, account);
    // An idle journal is never adopted.
    adoptLegacyDeletions(db);
    expect(deletingAccounts(db, 'apple-contacts')).toEqual([]);
  } finally {
    db.close();
  }
});

it("adopts an older build's journal whose projection had not run, and finishes it", async () => {
  const { db, account } = await setup();
  try {
    olderBuildRemoval(db, account);
    expect(appleCards(db)).toEqual({ n: 5 });
    await replayAdopted(db, account);
    expectSettled(db, account);
  } finally {
    db.close();
  }
});

it("beginning a deletion tells the ingestion owner to drop the account's buffers (task 14.5)", () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', FIXTURE_ACCOUNT);
    setSourceEnabled(db, account.id, true);
    const discarded: string[] = [];
    const observer = {
      discardSourceBuffers: (id: string) => {
        discarded.push(id);
      },
    };
    observeSourceLifecycle(db, observer);
    beginAppleContactsDeletion(db);
    expect(discarded).toEqual([account.id]);
    expect(getSourceConnection(db, account.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(appleContactsAccounts(db)[0]!.cleanup_phase).toBe('pending');
  } finally {
    db.close();
  }
});
