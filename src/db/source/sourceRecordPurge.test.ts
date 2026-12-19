/**
 * Delete from Brief (retain-deleted-source-records section 4): durable acceptance, suppression and bounded purge.
 * Every case runs through the production owners: real ingestion and repositories (RetentionFixture), the real Search
 * engine and Contact projection, the real account-retention stages.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { SourceIngestion } from '../../index/sourceIngestion';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { getSourceRecord, readSourceRecords } from './sourceRecords';
import { isSourceIdentitySuppressed } from './sourceLifecycle';
import { getCurrentSourceVersion } from './sourceVersions';
import {
  acceptRecordDeletion,
  accountRetainsRecords,
  PURGE_HELPER_CACHES,
  PURGE_PAGE_LIMIT,
  previewRecordDeletion,
  purgeSourceRecordsPage,
  recordPurgeProgress,
  recordPurgeStatus,
  retryRecordPurge,
  runRecordPurgePages,
} from './sourceRecordPurge';
import { recordContacts } from '../contacts/recordContacts';
import { refreshContactNameMatchKeys } from '../contacts/contactNameMatchKeys';
import {
  beginSourceDisconnect,
  finishSourceAccountDeletion,
  removeSourceRecords,
  removeSourceRecordsPage,
} from './sourceRetention';
import { SOURCE_KINDS, type SourceMutation, type SourcePayload } from '../../source/contract';
import { inspectContent } from './sourceInspection';
import { fingerprint } from '../../source/fingerprint';
import { createEmailDraft, readEmailDraft } from '../email-compose/drafts';
import { emailComposeTarget } from '../email-compose/targets';
import { setMailStar } from '../inbox/inboxMailStars';
import { setMessageStar } from '../stars/messageStars';
import { recordEmailOpen, recordImageUses } from '../email-original/emailOriginal';
import { addPriority } from '../inbox/priorities';
import { connectTeamsAccount, disconnectTeamsAccount } from '../teams/teamsSourceAccounts';
import { TeamsStore } from '../teams/store';
import { writePriorityAnswers } from '../inbox/priorityAnswers';

let h: RetentionFixture | undefined;
afterEach(() => {
  h?.close();
  h = undefined;
});

const NOW = 1_800_000_000_000;
const clock = (): number => NOW;
const withBody = (p: SourcePayload, text: string): SourcePayload =>
  ({ ...p, body: text, bodyStatus: 'ok' }) as SourcePayload;
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const checkpoint = (db: Db, accountId: string): unknown =>
  (
    db
      .prepare("SELECT checkpoint_json FROM source_checkpoints WHERE account_id=? AND stream_id='main'")
      .get(accountId) as { checkpoint_json: string } | undefined
  )?.checkpoint_json;

describe('Delete from Brief', () => {
  it('purges every retained version, denies reads and stays purged across reopen and redelivery', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const old = h.deliver('a', 'old secret');
    const latest = h.deliver('a', 'new secret');
    h.deliver('b', 'other secret');
    await h.drainProjection();
    expect((await h.search('secret')).map((x) => x.id).sort()).toEqual([latest.recordId, h.recordId('b')].sort());

    await h.purge(latest);

    expect(h.versionText(old)).toBeNull();
    expect(h.versionText(latest)).toBeNull();
    expect(h.versionCount(latest.recordId)).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', latest.recordId)).toBe(0);
    expect(h.status(latest.recordId)?.state).toBe('deleted-from-brief');
    expect((await h.search('secret')).map((x) => x.id)).toEqual([h.recordId('b')]);
    // Content-free status only: the lifecycle row keeps no version pointer, the suppression no text.
    expect(
      h.db
        .prepare('SELECT current_version_id,purge_state FROM source_record_lifecycle WHERE record_id=?')
        .get(latest.recordId),
    ).toEqual({ current_version_id: null, purge_state: 'complete' });

    h.reopen();
    const before = checkpoint(h.db, h.accountId);
    h.send([{ type: 'upsert', payload: withBody(h.payload('a'), 'new secret') }]);
    // Progress advanced, nothing recreated.
    expect(checkpoint(h.db, h.accountId)).not.toEqual(before);
    expect(getSourceRecord(h.db, latest.recordId)?.state).toBe('deleted');
    expect(h.versionCount(latest.recordId)).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', latest.recordId)).toBe(0);
    expect(h.status(latest.recordId)?.state).toBe('deleted-from-brief');
    // A repeated source deletion of the purged identity is also only progress.
    h.send([{ type: 'delete', nativeKey: h.payload('a').nativeKey }]);
    expect(h.status(latest.recordId)?.state).toBe('deleted-from-brief');
    await h.drainProjection();
    expect((await h.search('secret')).map((x) => x.id)).toEqual([h.recordId('b')]);
    // The unrelated record is untouched.
    h.deliver('b', 'other secret edited');
    expect(h.versionCount(h.recordId('b'))).toBe(2);
  });

  it('purges a record retained Deleted at source, typed rows included', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'kept after deletion');
    h.proveDeletion('a');
    await h.drainProjection();
    expect((await h.search('deletion')).map((x) => x.id)).toEqual([ref.recordId]);
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', ref.recordId)).toBe(1);

    await h.purge(ref);

    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', ref.recordId)).toBe(0);
    expect(h.versionCount(ref.recordId)).toBe(0);
    expect(await h.search('deletion')).toEqual([]);
    expect(h.status(ref.recordId)?.state).toBe('deleted-from-brief');
  });

  // Value: protects=Delete from Brief removes the record's exact-message star and its record-keyed Brief mail star in
  // the accepting transaction, never another record's (message-stars D9; the old inbox_mail_stars leak); fails_when=
  // acceptRecordDeletion leaves either row or removes a sibling's; why_new=WS-03 3.3; seam=none
  it('accepting Delete from Brief removes message_stars and record-keyed inbox_mail_stars rows for that record', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const a = h.deliver('a', 'starred twice');
    h.deliver('b', 'kept star');
    const b = h.recordId('b');
    // A threadless message's conversation star is keyed by its record (dec-mail-star-record-key).
    h.send([{ type: 'upsert', payload: { ...h.payload('a'), threadId: null } as SourcePayload }]);
    for (const id of [a.recordId, b]) {
      setMailStar(h.db, { source: 'gmail', accountId: h.accountId, identity: { kind: 'record', id } }, true, NOW);
      setMessageStar(h.db, id, true, false, NOW);
    }
    const stars = (id: string) => ({
      message: count(h!.db, 'SELECT count(*) n FROM message_stars WHERE record_id=?', id),
      mail: count(h!.db, "SELECT count(*) n FROM inbox_mail_stars WHERE identity_kind='record' AND identity_id=?", id),
    });
    expect(stars(a.recordId)).toEqual({ message: 1, mail: 1 });
    acceptRecordDeletion(h.db, previewRecordDeletion(h.db, a.recordId)!, NOW);
    expect(stars(a.recordId)).toEqual({ message: 0, mail: 0 });
    expect(stars(b)).toEqual({ message: 1, mail: 1 });
    // An ordinary reimport does not restore it.
    h.send([{ type: 'upsert', payload: h.payload('a') }]);
    expect(stars(a.recordId)).toEqual({ message: 0, mail: 0 });
  });

  // Value: protects=Delete from Brief keeps no priority answer of the purged record (add-inbox-priorities D5): the
  // registry keeps a tombstone row, so the answers' cascade on source_records never fires; fails_when=acceptance
  // leaves the record's answers, removes a sibling's, a late answer lands on the tombstone, or the account's attention
  // revision does not move (open Inbox lists keep the old groups); why_new=fix-A; seam=acceptRecordDeletion
  it('accepting Delete from Brief removes the record’s priority answers and refuses a late answer for it', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const a = h.deliver('a', 'offsite plan');
    const b = h.deliver('b', 'kept answer');
    const priority = addPriority(h.db, 1, 'Plan the team offsite', NOW);
    const answer = (recordId: string) => ({
      recordId,
      priorityId: priority.id,
      textUpdatedAt: priority.textUpdatedAt,
      probability: 0.9,
    });
    writePriorityAnswers(h.db, [answer(a.recordId), answer(b.recordId)], NOW);
    const answers = (id: string): number =>
      count(h!.db, 'SELECT count(*) n FROM inbox_priority_answers WHERE record_id=?', id);
    const revision = (): number =>
      count(h!.db, 'SELECT revision n FROM inbox_attention_accounts WHERE account_id=?', h!.accountId);
    expect([answers(a.recordId), answers(b.recordId)]).toEqual([1, 1]);
    const before = revision();

    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, a.recordId)!, NOW);
    expect([answers(a.recordId), answers(b.recordId)]).toEqual([0, 1]);
    // The tombstone write moves the account's attention revision in the same transaction: open lists refresh.
    expect(revision()).toBeGreaterThan(before);
    // A matcher request still in flight at acceptance writes nothing for the tombstone.
    expect(writePriorityAnswers(h.db, [answer(a.recordId)], NOW + 1)).toEqual({ written: 0, matchesChanged: false });
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete' });
    expect([answers(a.recordId), answers(b.recordId)]).toEqual([0, 1]);
  });

  it('rejects a stale preview without deleting anything', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'first');
    const preview = previewRecordDeletion(h.db, ref.recordId)!;
    expect(preview).toMatchObject({ recordId: ref.recordId, versionCount: 1, ownedFileCount: 0 });
    h.deliver('a', 'second');

    expect(() => acceptRecordDeletion(h!.db, preview, NOW)).toThrow('stale-delete-preview');
    expect(h.versionCount(ref.recordId)).toBe(2);
    expect(h.status(ref.recordId)?.state).toBe('current');
    expect(getSourceRecord(h.db, ref.recordId)?.state).toBe('live');
    expect(count(h.db, 'SELECT count(*) n FROM source_record_suppressions')).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM source_record_purges')).toBe(0);
    // A forged token is refused the same way; a fresh preview is accepted.
    expect(() => acceptRecordDeletion(h!.db, { recordId: ref.recordId, token: 'forged' }, NOW)).toThrow(
      'stale-delete-preview',
    );
    expect(previewRecordDeletion(h.db, ref.recordId)?.versionCount).toBe(2);
    expect(previewRecordDeletion(h.db, 'unknown-record')).toBeNull();
  });

  it('denies reads, Search and active views at acceptance, before any cleanup page runs', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'secret words');
    await h.drainProjection();
    expect(h.activeIds()).toContain(ref.recordId);

    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);

    expect(job).toMatchObject({ recordId: ref.recordId, epoch: 1 });
    expect(recordPurgeStatus(h.db, job.id)).toMatchObject({ status: 'pending', phase: 'records' });
    // Typed storage still exists: cleanup has not run, yet nothing reads it.
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', ref.recordId)).toBe(1);
    expect(h.versionText(ref)).toBeNull();
    expect(getCurrentSourceVersion(h.db, ref.recordId)).toBeNull();
    expect(await h.search('secret')).toEqual([]);
    expect(h.activeIds()).not.toContain(ref.recordId);
    expect(inspectContent(h.db, ref.recordId)).toBeNull();
    expect(getSourceRecord(h.db, ref.recordId)?.state).toBe('deleted');
    // The projection withdraws the search document once it runs.
    await h.drainProjection();
    expect(count(h.db, 'SELECT count(*) n FROM rag_documents WHERE record_id=?', ref.recordId)).toBe(0);
    // A second acceptance of the same record is refused: there is nothing left to preview.
    expect(previewRecordDeletion(h.db, ref.recordId)).toBeNull();
  });

  it('resumes after a crash at every stage and completes idempotently', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'secret');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    // Crash after acceptance: the job, suppression and fence are durable.
    h.reopen();
    expect(recordPurgeStatus(h.db, job.id)).toMatchObject({ status: 'pending', phase: 'records' });
    expect(h.status(ref.recordId)?.state).toBe('deleted-from-brief');
    expect(purgeSourceRecordsPage(h.db, job.id, 1)).toEqual({ processed: 1, done: true });
    // Repeated pages after completion change nothing.
    expect(purgeSourceRecordsPage(h.db, job.id, 50)).toEqual({ processed: 0, done: true });
    h.reopen();
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete' });
    expect(h.db.prepare('SELECT purge_state FROM source_record_lifecycle WHERE record_id=?').get(ref.recordId)).toEqual(
      {
        purge_state: 'complete',
      },
    );
  });

  it('accepts only page limits from 1 to 50', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'secret');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(PURGE_PAGE_LIMIT).toBe(50);
    for (const limit of [0, 51, 1.5, -1, Number.NaN])
      expect(() => purgeSourceRecordsPage(h!.db, job.id, limit)).toThrow('invalid-purge-page-limit');
    expect(recordPurgeStatus(h.db, job.id)?.status).toBe('pending');
    expect(purgeSourceRecordsPage(h.db, job.id, 50).done).toBe(true);
    expect(() => purgeSourceRecordsPage(h!.db, 'unknown', 1)).toThrow('unknown-purge-job');
  });

  it('stamps pages and Retry with the injected clock', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'secret');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    const stamps = () =>
      h!.db
        .prepare(
          `SELECT p.updated_at job, l.updated_at lifecycle FROM source_record_purges p
           JOIN source_record_lifecycle l ON l.record_id=p.record_id WHERE p.id=?`,
        )
        .get(job.id);
    expect(runRecordPurgePages(h.db, job.id, {}, () => NOW + 5)).toMatchObject({ status: 'complete' });
    expect(stamps()).toMatchObject({ job: NOW + 5 });
    h.db.prepare("UPDATE source_record_purges SET status='failed' WHERE id=?").run(job.id);
    retryRecordPurge(h.db, job.id, NOW + 9);
    expect(stamps()).toEqual({ job: NOW + 9, lifecycle: NOW + 9 });
  });
});

describe('Suppression', () => {
  /** A second Gmail account in the fixture's profile, with the same native message IDs. */
  function secondAccount(f: RetentionFixture, key: string) {
    const db = f.db;
    const accountId = ensureSourceAccount(db, 'gmail', key).id;
    setSourceEnabled(db, accountId, true);
    beginSourceOperation(db, accountId, 'main');
    const ingest = new SourceIngestion(
      db,
      { gmail: RETRIEVAL_REPOSITORIES.gmail },
      { limits: { records: 100, bytes: 1_000_000 }, now: clock },
    );
    let n = 0;
    const send = (mutations: SourceMutation[]): void => {
      const c = getSourceConnection(db, accountId);
      ingest.accept(
        {
          contractVersion: 1,
          source: 'gmail',
          accountId,
          streamId: 'main',
          ingestionOperationId: c.ingestion_operation_id!,
          generation: c.generation,
          batchId: `o-${n}`,
          sequence: n,
          checkpoint: { cursor: n++ },
          type: 'batch',
          terminal: false,
          mutations,
        },
        'available',
      );
    };
    const payload = (k: string, text: string): SourcePayload =>
      withBody({ ...fixturePayload(k, 'gmail'), accountKey: key } as SourcePayload, text);
    const recordId = (k: string): string => {
      const native = fixturePayload(k, 'gmail').nativeKey;
      return readSourceRecords(db, accountId, [native]).get(native)!.id;
    };
    return { accountId, send, payload, recordId };
  }

  it('purges one account’s record and leaves the other account’s record with the same native ID', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'shared secret');
    const other = secondAccount(h, 'other@example.com');
    other.send([{ type: 'upsert', payload: other.payload('a', 'shared secret') }]);
    const otherId = other.recordId('a');
    expect(fixturePayload('a', 'gmail').nativeKey).toBe(h.payload('a').nativeKey);
    await h.drainProjection();
    // Contact provenance: each record's parties, as Contact histories and row people read them.
    const parties = (id: string) =>
      count(h!.db, 'SELECT count(*) n FROM source_participant_identifiers WHERE record_id=?', id);
    const contactsOf = (id: string) =>
      (recordContacts(h!.db, [id]).get(id)?.parties ?? []).map((p) => p.contact?.id ?? null);
    const otherParties = parties(otherId);
    const otherContacts = contactsOf(otherId);
    expect(parties(ref.recordId)).toBeGreaterThan(0);
    expect(otherContacts.filter(Boolean).length).toBeGreaterThan(0);

    await h.purge(ref);

    expect(parties(ref.recordId)).toBe(0);
    expect(contactsOf(ref.recordId)).toEqual([]);
    expect(parties(otherId)).toBe(otherParties);
    expect(contactsOf(otherId)).toEqual(otherContacts);
    expect(h.versionCount(otherId)).toBe(1);
    expect(getSourceRecord(h.db, otherId)?.state).toBe('live');
    expect((await h.search('shared')).map((x) => x.id)).toEqual([otherId]);
    expect(isSourceIdentitySuppressed(h.db, 'gmail', 'other@example.com', h.payload('a').nativeKey)).toBe(false);
    // The other account still updates its own record.
    other.send([{ type: 'upsert', payload: other.payload('a', 'shared secret, edited') }]);
    expect(h.versionCount(otherId)).toBe(2);
  });

  it('survives account Delete, a recreated account and a fresh reimport of everything else', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const purged = h.deliver('a', 'purged secret');
    h.deliver('b', 'kept body');
    await h.purge(purged);
    const accountKey = (
      h.db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(h.accountId) as {
        account_key: string;
      }
    ).account_key;
    expect(isSourceIdentitySuppressed(h.db, 'gmail', accountKey, h.payload('a').nativeKey)).toBe(true);

    // Account Delete, then the account row itself is removed and recreated (a fresh reconnect).
    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    removeSourceRecords(h.db, 'gmail', h.accountId);
    finishSourceAccountDeletion(h.db, 'gmail', h.accountId);
    h.db.prepare('DELETE FROM source_accounts WHERE id=?').run(h.accountId);
    const again = secondAccount(h, accountKey);
    again.send([
      { type: 'upsert', payload: again.payload('a', 'purged secret') },
      { type: 'upsert', payload: again.payload('b', 'kept body') },
    ]);

    // The ordinary record imports fresh; the individually purged identity stays suppressed.
    expect(readSourceRecords(h.db, again.accountId, [fixturePayload('a', 'gmail').nativeKey]).size).toBe(0);
    expect(getSourceRecord(h.db, again.recordId('b'))?.state).toBe('live');
    expect(isSourceIdentitySuppressed(h.db, 'gmail', accountKey, h.payload('a').nativeKey)).toBe(true);
    await h.drainProjection();
    expect((await h.search('secret')).map((x) => x.id)).toEqual([]);
    expect((await h.search('kept')).map((x) => x.id)).toEqual([again.recordId('b')]);
  });
});

describe('Account retention', () => {
  it('Keep preserves every version; a later Delete purges versions and retained typed rows', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const a = h.deliver('a', 'alpha one');
    h.deliver('a', 'alpha two');
    const b = h.deliver('b', 'beta retained');
    h.proveDeletion('b');
    const c = h.deliver('c', 'gamma purged');
    await h.purge(c);
    await h.drainProjection();
    const versionsBefore = count(h.db, 'SELECT count(*) n FROM source_record_versions WHERE account_id=?', h.accountId);
    expect(versionsBefore).toBe(3);

    // Keep: disabled, nothing removed.
    beginSourceDisconnect(h.db, 'gmail', 'keep', h.accountId);
    expect(count(h.db, 'SELECT count(*) n FROM source_record_versions WHERE account_id=?', h.accountId)).toBe(3);
    expect(h.status(b.recordId)?.state).toBe('deleted-at-source');

    // Later Delete: pages of at most 50 records; finish refuses while retained data remains.
    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    expect(() => finishSourceAccountDeletion(h!.db, 'gmail', h!.accountId)).toThrow('records-remain');
    expect(removeSourceRecordsPage(h.db, 'gmail', h.accountId, 1)).toBe(1);
    expect(() => finishSourceAccountDeletion(h!.db, 'gmail', h!.accountId)).toThrow('records-remain');
    removeSourceRecords(h.db, 'gmail', h.accountId);
    finishSourceAccountDeletion(h.db, 'gmail', h.accountId);

    expect(count(h.db, 'SELECT count(*) n FROM source_record_versions WHERE account_id=?', h.accountId)).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE account_id=?', h.accountId)).toBe(0);
    // Lifecycle rows go, except the individually purged record's content-free status.
    expect(
      h.db
        .prepare('SELECT record_id,state FROM source_record_lifecycle WHERE account_id=? ORDER BY record_id')
        .all(h.accountId),
    ).toEqual([{ record_id: c.recordId, state: 'deleted-from-brief' }]);
    expect(h.status(a.recordId)).toBeNull();
    await h.drainProjection();
    expect(count(h.db, 'SELECT count(*) n FROM rag_documents WHERE account_id=?', h.accountId)).toBe(0);
    expect(await h.search('beta')).toEqual([]);
  });

  // native-email-rendering D8: deletion keeps source_records rows, so the cascade never fires; the owners forget the
  // email original view's last opens and image uses themselves. A record retained Deleted at source stays viewable.
  it('forgets email opens and image uses on Delete from Brief and account Delete, and keeps them for retained records', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const a = h.deliver('a', 'opened then purged');
    const b = h.deliver('b', 'opened then deleted at source');
    const c = h.deliver('c', 'opened then account deleted');
    for (const ref of [a, b, c]) {
      recordEmailOpen(h.db, ref.recordId, NOW);
      recordImageUses(h.db, ref.recordId, [`hash-${ref.recordId}`]);
    }
    const opens = (id: string): number =>
      count(h!.db, 'SELECT count(*) n FROM email_record_opens WHERE record_id=?', id);
    const uses = (id: string): number => count(h!.db, 'SELECT count(*) n FROM email_image_uses WHERE record_id=?', id);

    await h.purge(a);
    expect([opens(a.recordId), uses(a.recordId)]).toEqual([0, 0]);

    h.proveDeletion('b');
    expect([opens(b.recordId), uses(b.recordId)]).toEqual([1, 1]);

    beginSourceDisconnect(h.db, 'gmail', 'keep', h.accountId);
    expect([opens(c.recordId), uses(c.recordId)]).toEqual([1, 1]);

    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    removeSourceRecords(h.db, 'gmail', h.accountId);
    for (const ref of [b, c]) expect([opens(ref.recordId), uses(ref.recordId)]).toEqual([0, 0]);
  });

  it('caps an account deletion page at 50 records', () => {
    h = createRetentionFixture('gmail', { now: clock });
    for (let i = 0; i < 52; i++) h.deliver(`k${i}`, `body ${i}`);
    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    expect(removeSourceRecordsPage(h.db, 'gmail', h.accountId, 500)).toBe(50);
    expect(removeSourceRecordsPage(h.db, 'gmail', h.accountId, 500)).toBe(2);
  });
});

describe('Late work after acceptance', () => {
  /** A fresh ingestion operation on the fixture's account, with an optional seam just before its commit. */
  function operation(f: RetentionFixture, beforeCommit?: () => void) {
    beginSourceOperation(f.db, f.accountId, 'main');
    const ingest = new SourceIngestion(
      f.db,
      { [f.source]: RETRIEVAL_REPOSITORIES[f.source as 'gmail'] },
      { limits: { records: 100, bytes: 1_000_000 }, now: clock, ...(beforeCommit ? { beforeCommit } : {}) },
    );
    let n = 0;
    const identity = () => {
      const c = getSourceConnection(f.db, f.accountId);
      const i = n++;
      return {
        contractVersion: 1 as const,
        source: f.source,
        accountId: f.accountId,
        streamId: 'main',
        ingestionOperationId: c.ingestion_operation_id!,
        generation: c.generation,
        batchId: `late-${i}`,
        sequence: i,
        checkpoint: { cursor: i },
      };
    };
    return { ingest, identity };
  }

  it('a page prepared before acceptance commits as progress without recreating the record', async () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'old secret');
    let accepted = false;
    const late = operation(h, () => {
      if (accepted) return;
      accepted = true;
      acceptRecordDeletion(h!.db, previewRecordDeletion(h!.db, ref.recordId)!, NOW);
    });
    // The page was read and prepared, then Delete from Brief committed, then the page's transaction ran.
    const ack = late.ingest.accept(
      {
        ...late.identity(),
        type: 'batch',
        terminal: false,
        mutations: [{ type: 'upsert', payload: withBody(h.payload('a'), 'late secret') }],
      },
      'available',
    );
    expect(ack.state).toBe('committed');
    expect(accepted).toBe(true);
    expect(getSourceRecord(h.db, ref.recordId)?.state).toBe('deleted');
    expect(h.versionCount(ref.recordId)).toBe(1); // the job has not run yet; nothing new was captured
    expect(getCurrentSourceVersion(h.db, ref.recordId)).toBeNull();
    const [job] = h.db.prepare('SELECT id FROM source_record_purges').all() as { id: string }[];
    expect(runRecordPurgePages(h.db, job!.id).status).toBe('complete');
    expect(h.versionCount(ref.recordId)).toBe(0);
    await h.drainProjection();
    expect(await h.search('secret')).toEqual([]);
  });

  it('a snapshot buffered before acceptance publishes everything but the purged card', async () => {
    h = createRetentionFixture('apple-contacts', { now: clock });
    const purged = h.deliver('a', 'card a');
    const kept = h.deliver('b', 'card b');
    const op = operation(h);
    const begin = { ...op.identity(), snapshotId: 'snap-late', scope: { kind: 'account' as const } };
    op.ingest.accept({ ...begin, type: 'snapshot-begin', policy: 'on-complete' }, 'available');
    const page = {
      ...op.identity(),
      type: 'snapshot-page' as const,
      snapshotId: 'snap-late',
      mutations: [
        { type: 'upsert' as const, payload: h.payload('a') },
        { type: 'upsert' as const, payload: withBody(h.payload('b'), 'card b edited') },
      ],
    };
    expect(op.ingest.accept(page, 'available').state).toBe('received');
    // Delete from Brief lands while the page waits in the buffer.
    await h.purge(purged);
    op.ingest.accept(
      {
        ...op.identity(),
        type: 'snapshot-complete',
        snapshotId: 'snap-late',
        scope: { kind: 'account' },
        pageDigests: [fingerprint(page)],
        authoritative: true,
      },
      'available',
    );
    expect(h.status(purged.recordId)?.state).toBe('deleted-from-brief');
    expect(h.versionCount(purged.recordId)).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM apple_contacts_cards WHERE record_id=?', purged.recordId)).toBe(0);
    expect(h.status(kept.recordId)?.state).toBe('current');
    expect(h.versionCount(kept.recordId)).toBe(2);
  });
});

describe('Review fixes', () => {
  it('previews, accepts and purges a record that has no lifecycle row (imported before retained versions)', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'pre-upgrade body');
    h.db.prepare('DELETE FROM source_record_lifecycle WHERE record_id=?').run(ref.recordId);
    h.db.prepare('DELETE FROM source_record_versions WHERE record_id=?').run(ref.recordId);
    expect(h.status(ref.recordId)).toMatchObject({ state: 'current', epoch: 0 });

    const preview = previewRecordDeletion(h.db, ref.recordId)!;
    expect(preview).toMatchObject({ recordId: ref.recordId, versionCount: 0 });
    const job = acceptRecordDeletion(h.db, preview, NOW);
    expect(job.epoch).toBe(1);
    expect(runRecordPurgePages(h.db, job.id).status).toBe('complete');
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', ref.recordId)).toBe(0);
    expect(h.status(ref.recordId)?.state).toBe('deleted-from-brief');
  });

  it('previews, accepts and purges a freshly imported current record', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'fresh body');
    const preview = previewRecordDeletion(h.db, ref.recordId)!;
    expect(preview).toMatchObject({ versionCount: 1 });
    expect(runRecordPurgePages(h.db, acceptRecordDeletion(h.db, preview, NOW).id).status).toBe('complete');
    expect(h.versionCount(ref.recordId)).toBe(0);
  });

  it('account Delete purges a record whose own Delete from Brief has not run, and settles its job', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const a = h.deliver('a', 'accepted not purged');
    h.deliver('b', 'ordinary');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, a.recordId)!, NOW);
    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    // The live record goes first; the accepted one still holds typed rows and a version, so finish refuses.
    expect(removeSourceRecordsPage(h.db, 'gmail', h.accountId, 50)).toBe(1);
    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE record_id=?', a.recordId)).toBe(1);
    expect(accountRetainsRecords(h.db, h.accountId)).toBe(true);
    expect(() => finishSourceAccountDeletion(h!.db, 'gmail', h!.accountId)).toThrow('records-remain');
    removeSourceRecords(h.db, 'gmail', h.accountId);
    finishSourceAccountDeletion(h.db, 'gmail', h.accountId);

    expect(count(h.db, 'SELECT count(*) n FROM gmail_messages WHERE account_id=?', h.accountId)).toBe(0);
    expect(h.versionCount(a.recordId)).toBe(0);
    expect(recordPurgeStatus(h.db, job.id)).toMatchObject({ status: 'complete', phase: 'complete', errorCode: null });
    expect(
      h.db.prepare('SELECT state,purge_state FROM source_record_lifecycle WHERE record_id=?').get(a.recordId),
    ).toEqual({ state: 'deleted-from-brief', purge_state: 'complete' });
    // Its own job, run later, has nothing left to do.
    expect(runRecordPurgePages(h.db, job.id).status).toBe('complete');
  });

  it('completes a Slack purge with no helper store to wait on', () => {
    h = createRetentionFixture('slack', { now: clock });
    const ref = h.deliver('a', 'slack held secret');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete', errorCode: null });
    expect(count(h.db, 'SELECT count(*) n FROM slack_messages WHERE record_id=?', ref.recordId)).toBe(0);
    expect(h.versionCount(ref.recordId)).toBe(0);
  });

  const PRIVATE_WORK = [
    'chat_drafts',
    'slack_send_attempts',
    'whatsapp_send_batches',
    'whatsapp_send_operations',
    'whatsapp_send_receipts',
    'imessage_send_batches',
    'imessage_send_parts',
  ];
  const snapshot = (db: Db): Record<string, unknown[]> =>
    Object.fromEntries(PRIVATE_WORK.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));

  it.each(['whatsapp', 'slack', 'imessage'] as const)(
    '%s: independent drafts and uncertain sends of a purged message survive untouched',
    async (source) => {
      h = createRetentionFixture(source, { now: clock });
      const ref = h.deliver('a', 'a message I sent');
      const native = h.payload('a').nativeKey;
      const db = h.db;
      db.prepare(
        `INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at)
         VALUES('draft-1',?,?,'conversation-1',?,'my unsent reply',1,0,?,?)`,
      ).run(h.accountId, source, native, NOW, NOW);
      if (source === 'slack')
        db.prepare(
          `INSERT INTO slack_send_attempts(id,account_id,team_id,self_id,generation,draft_id,draft_revision,conversation_id,parent_id,
             body,payload,payload_digest,client_message_id,state,receipt_json,created_at,updated_at)
           VALUES('attempt-1',?,'T1','U1',0,'draft-1',1,'conversation-1',?,'sent text','{}','digest','client-1','uncertain','{"ts":"1"}',?,?)`,
        ).run(h.accountId, native, NOW, NOW);
      if (source === 'whatsapp') {
        db.prepare(
          `INSERT INTO whatsapp_send_batches(id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
             target_jid,snapshot_json,created_at) VALUES('batch-1',?,'draft-1',1,'send','me@s.whatsapp.net',0,'store-1','them@s.whatsapp.net','{}',?)`,
        ).run(h.accountId, NOW);
        db.prepare(
          `INSERT INTO whatsapp_send_operations(id,batch_id,part_index,kind,request_digest,part_json,state,native_message_id,created_at,updated_at)
           VALUES('operation-1','batch-1',0,'text','digest','{}','uncertain',?,?,?)`,
        ).run(native, NOW, NOW);
        db.prepare(
          `INSERT INTO whatsapp_send_receipts(operation_id,receipt_json,received_at) VALUES('operation-1','{"id":"x"}',?)`,
        ).run(NOW);
      }
      if (source === 'imessage') {
        db.prepare(
          `INSERT INTO imessage_send_batches(id,account_id,draft_id,draft_revision,account_generation,store_identity,snapshot_json,
             snapshot_digest,body_digest,created_at) VALUES('batch-1',?,'draft-1',1,0,'store','{}','s','b',?)`,
        ).run(h.accountId, NOW);
        db.prepare(
          `INSERT INTO imessage_send_parts(id,batch_id,part_index,kind,part_json,state,native_guid,created_at,updated_at)
           VALUES('part-1','batch-1',0,'text','{}','uncertain',?,?,?)`,
        ).run(native, NOW, NOW);
      }
      const before = snapshot(db);
      expect(Object.values(before).flat().length).toBeGreaterThanOrEqual(2);

      await h.purge(ref);

      expect(h.versionCount(ref.recordId)).toBe(0);
      expect(snapshot(h.db)).toEqual(before);
    },
  );
});

describe('Helper caches', () => {
  it('names every source and keeps no record-bearing helper cache', () => {
    expect(Object.keys(PURGE_HELPER_CACHES).sort()).toEqual([...SOURCE_KINDS].sort());
    expect(Object.values(PURGE_HELPER_CACHES).every((c) => c.kind === 'none')).toBe(true);
  });

  it('completes a WhatsApp purge with no helper receipt, also while the account folder exists', () => {
    h = createRetentionFixture('whatsapp', { now: clock });
    h.db
      .prepare(
        "INSERT INTO whatsapp_stores(account_id,epoch,own_jid,link_state,created_at) VALUES(?,'e1','1@s.whatsapp.net','linked',?)",
      )
      .run(h.accountId, NOW);
    const ref = h.deliver('a', 'page held text');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete', errorCode: null });
    expect(count(h.db, "SELECT count(*) n FROM source_record_purge_receipts WHERE owner LIKE 'helper-store:%'")).toBe(
      0,
    );
  });

  it.each(['whatsapp', 'slack'] as const)(
    'settles a %s helper-store receipt of an earlier version: that store went with its helper',
    (source) => {
      h = createRetentionFixture(source, { now: clock });
      const ref = h.deliver('s-1', 'erase me');
      const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
      h.db
        .prepare(
          "INSERT INTO source_record_purge_receipts(purge_id,owner,item_id,state,updated_at) VALUES(?,?,?,'pending',?)",
        )
        .run(job.id, `helper-store:${source}`, `${source}-store-1`, NOW);
      expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete', errorCode: null });
    },
  );
});

describe('Record-bearing storage inventory', () => {
  /**
   * Every table that names a source record, and who removes its rows on Delete from Brief. A new table fails here
   * until it is classified (and, if it holds source content, purged).
   */
  const OWNERS: Record<string, string> = {
    // Typed source storage: the repository's `remove`, by FK cascade below the source row.
    ...Object.fromEntries(
      [
        'apple_calendar_event_participants',
        'apple_calendar_events',
        'apple_contacts_card_identifiers',
        'apple_contacts_cards',
        'apple_mail_attachments',
        'apple_mail_message_headers',
        'apple_mail_message_participants',
        'apple_mail_messages',
        'apple_notes_notes',
        'gmail_attachments',
        'gmail_message_headers',
        'gmail_message_labels',
        'gmail_message_participants',
        'gmail_messages',
        'google_calendar_attachments',
        'google_calendar_event_participants',
        'google_calendar_events',
        'google_contacts_card_identifiers',
        'google_contacts_cards',
        'google_drive_files',
        'imessage_attachments',
        'imessage_message_participants',
        'imessage_messages',
        'imessage_reactions',
        'obsidian_note_links',
        'obsidian_note_tags',
        'obsidian_notes',
        'outlook_mail_attachments',
        'outlook_mail_message_headers',
        'outlook_mail_message_participants',
        'outlook_mail_messages',
        'slack_attachments',
        'slack_messages',
        'slack_profiles',
        // Microsoft Teams (unify-teams-shared-surfaces): the message row and its citation go with the record's
        // content (teamsRepository.remove); a tombstone keeps the row without content and drops the citation.
        'teams_citations',
        'teams_messages',
        'whatsapp_attachments',
        'whatsapp_message_participants',
        'whatsapp_messages',
        'whatsapp_reactions',
      ].map((t) => [t, 'repository']),
    ),
    // Retained versions and their representations: the purge page.
    source_record_versions: 'purge',
    // Copies an older version owns (a replaced attachment): journaled into the source's cleanup, then removed.
    source_version_attachment_copies: 'purge',
    // Content-free status kept on purpose (fences): state, epoch, purge state.
    source_record_lifecycle: 'content-free',
    source_record_purges: 'content-free',
    contact_name_suggestion_evidence: 'purge',
    // AI Group suggestions cite record versions by reference only, never text (refresh-people-and-suggest-groups D9).
    // Migration 091's triggers drop the references and clear the generated reason when the record leaves `current`
    // (acceptance), is tombstoned or is removed, whichever owner does it.
    contact_group_suggestion_evidence: 'trigger',
    contact_group_suggestion_run_inputs: 'trigger',
    // Derived outputs the retrieval worker and Contact projection withdraw from the queued tombstone.
    rag_documents: 'projection',
    rag_chunks: 'projection',
    source_participant_identifiers: 'projection',
    contact_source_cards: 'projection',
    contact_card_identifiers: 'projection',
    // Review's card-name keys (review-contact-name-matches): the clustering pass of the same projection step rebuilds
    // them from eligible cards only (refreshContactNameMatchKeys), and a retired Contact or removed record cascades.
    contact_card_match_keys: 'projection',
    source_projection_work: 'projection',
    // Ask evidence and replay: section 5 extends the purge owner (R2).
    ask_source_version_refs: 'ask-evidence',
    ask_tool_result_manifests: 'ask-evidence',
    ask_tool_result_segment_owners: 'ask-evidence',
    chat_context_items: 'ask-evidence',
    // Identifiers and choices only.
    record_read_state: 'content-free',
    chat_mark_read_records: 'content-free',
    slack_chat_mentions: 'content-free',
    contact_projection_progress: 'content-free',
    // The user's reaction requests (add-emoji-reactions-and-picker D1): removed with the record at acceptance in every
    // state, where its stars go (deleteReactionRequestsOfRecord). A writer's late settle then finds no row.
    message_reaction_requests: 'acceptance',
    // The user's exact-message star (complete-uat-ws03 D9): removed with the record at acceptance (removeRecordStars).
    message_stars: 'acceptance',
    // The email original view's last open and image uses (native-email-rendering D8): forgotten at acceptance and by
    // account Delete (forgetEmailRecords); the images themselves expire at the next storage routine.
    email_record_opens: 'acceptance',
    email_image_uses: 'acceptance',
    // The model's priority answers (add-inbox-priorities D5): removed with the record at acceptance
    // (removePriorityAnswersOfRecord). The registry keeps a tombstone row, so their source_records cascade fires only
    // when account Delete removes the account. A late answer for a tombstone is dropped (writePriorityAnswers).
    inbox_priority_answers: 'acceptance',
    // Scores contain no source text. Acceptance removes this row before the registry tombstone remains.
    inbox_priority_decision_cache: 'acceptance',
    // Saved row wording is removed at acceptance and by account Delete before a registry tombstone remains.
    inbox_priority_row_summaries: 'acceptance',
    // The vault walk's file list: the note's row (its vault path is its title) is purged with it.
    obsidian_files: 'purge',
    // The user's own email preparation (unify-email-compose): a Reply or Forward names the message it answers, and its
    // fields are the user's editable draft (seeded with a quote the user may keep, edit or delete, and mirrored as the
    // provider's draft). Independent user drafts are outside Delete from Brief's scope (source-record-lifecycle); the
    // account's Delete removes them with the account.
    email_compose_drafts: 'independent-draft',
  };

  // Value: protects=Teams Delete and a message deleted at the provider leave no citation, priority answer or decision
  // cache row; fails_when=a Teams message change keeps its conversation's decisions, or account Delete keeps a Teams
  // answer; why_new=Teams (migrations 123, 124) added citation-keyed tables, and migration 128 moved the answers to the
  // shared tables under the record; seam=disconnectTeamsAccount
  it('removes Teams citations and their priority answers with the message and with the account Delete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-purge-teams-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const key = 'tenant:ada@contoso.test';
      db.prepare(
        "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
      ).run(key, 'ada@contoso.test', 'tenant');
      connectTeamsAccount(db, key);
      const store = new TeamsStore(db, key);
      const message = (id: string, sentAt: number, body: string, deleted = false) => ({
        id,
        conversation: 'chat',
        author: 'ana',
        body,
        sentAt,
        revision: deleted ? 2 : 1,
        parent: null,
        deleted,
        mentions: [],
        files: [],
        reactions: [],
      });
      store.commit({
        accountKey: key,
        stream: 'chat',
        previous: null,
        next: '1',
        conversations: [{ id: 'chat', kind: 'direct', name: 'Chat' }],
        messages: [message('m1', NOW - 2, 'first'), message('m2', NOW - 1, 'second')],
      });
      const citation = (id: string) =>
        db
          .prepare(
            'SELECT t.citation_id FROM teams_citations t JOIN teams_messages m ON m.record_id=t.record_id WHERE m.message=?',
          )
          .pluck()
          .get(id) as string | undefined;
      const record = (id: string) =>
        db.prepare('SELECT record_id FROM teams_messages WHERE message=?').pluck().get(id) as string;
      const priority = addPriority(db, 1, 'Launch', NOW);
      const answer = (recordId: string) => {
        db.prepare(
          `INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at,mode_revision,evidence_signature,
           evidence_dependencies_json) VALUES(?,?,0.9,?,0,'sig','{"budget":4000,"turns":[]}')`,
        ).run(recordId, priority.id, NOW);
        db.prepare("INSERT INTO inbox_priority_decision_cache(record_id,input_key,scores_json) VALUES(?,'k','{}')").run(
          recordId,
        );
      };
      const rows = (table: string) => count(db, `SELECT count(*) n FROM ${table}`);

      // A message deleted at the provider keeps its row with no payload; its citation and answers go.
      const first = record('m1');
      expect(citation('m1')).toBeDefined();
      answer(first);
      store.commit({
        accountKey: key,
        stream: 'chat',
        previous: '1',
        next: '2',
        conversations: [],
        messages: [message('m1', NOW - 2, '', true)],
      });
      expect(citation('m1')).toBeUndefined();
      expect(count(db, 'SELECT count(*) n FROM inbox_priority_answers WHERE record_id=?', first)).toBe(0);
      expect(count(db, 'SELECT count(*) n FROM inbox_priority_decision_cache WHERE record_id=?', first)).toBe(0);

      // The account's Delete removes every remaining citation and Teams answer.
      answer(record('m2'));
      expect(rows('inbox_priority_answers')).toBe(1);
      disconnectTeamsAccount(db, key, 'delete');
      expect(rows('teams_messages')).toBe(0);
      expect(rows('teams_citations')).toBe(0);
      expect(rows('inbox_priority_answers')).toBe(0);
      expect(rows('inbox_priority_decision_cache')).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Value: protects=Delete from Brief leaves the user's own reply draft as written, while its parent stops resolving
  // for compose; fails_when=a purge rewrites or drops an independent draft, or compose still opens the purged message;
  // why_new=merge of unify-email-compose (078) into retain-deleted-source-records; seam=acceptRecordDeletion
  it('keeps an independent reply draft as the user wrote it, and compose no longer resolves its purged parent', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'quoted source body');
    const fields = {
      to: 'ana@example.test',
      cc: '',
      bcc: '',
      subject: 'Re: a',
      markdown: 'Thanks!\n\n> quoted source body',
    };
    const draft = createEmailDraft(h.db, {
      provider: 'gmail',
      accountId: h.accountId,
      generation: getSourceConnection(h.db, h.accountId).generation,
      kind: 'reply',
      parentRecordId: ref.recordId,
      fields,
      now: NOW,
    });
    expect(emailComposeTarget(h.db, ref.recordId)).not.toBeNull();
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(emailComposeTarget(h.db, ref.recordId)).toBeNull();
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'complete' });
    expect(readEmailDraft(h.db, draft.id)).toMatchObject({ parentRecordId: ref.recordId, revision: 1, fields });
  });

  // Value: protects=Delete from Brief leaves no card name in Review's match keys, also when the Contact stays;
  // fails_when=the projection step withdraws the card but its contact_card_match_keys row survives;
  // why_new=contact_card_match_keys (migration 111) joined the inventory as a projection output; seam=refreshContactNameMatchKeys
  it("withdraws a purged card's name-match key in the projection step", async () => {
    h = createRetentionFixture('apple-contacts', { now: clock });
    const ref = h.deliver('a', 'card');
    await h.drainProjection();
    const { contact_id: contactId } = h.db
      .prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?')
      .get(ref.recordId) as { contact_id: string };
    h.db.prepare('UPDATE contact_source_cards SET projected_name=? WHERE record_id=?').run('Alice Chen', ref.recordId);
    refreshContactNameMatchKeys(h.db);
    const keys = 'SELECT count(*) n FROM contact_card_match_keys WHERE record_id=?';
    expect(count(h.db, keys, ref.recordId)).toBe(1);
    // A Contact the user renamed is theirs, so it stays and no cascade from contacts removes the key.
    h.db.prepare('UPDATE contacts SET display_name=? WHERE id=?').run('Alice', contactId);

    await h.purge(ref);

    expect(count(h.db, 'SELECT count(*) n FROM contact_source_cards WHERE record_id=?', ref.recordId)).toBe(0);
    expect(count(h.db, keys, ref.recordId)).toBe(0);
    expect(count(h.db, 'SELECT count(*) n FROM contacts WHERE id=?', contactId)).toBe(1);
  });

  it('classifies every table that names a source record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-purge-inventory-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
          name: string;
        }[]
      )
        .map((r) => r.name)
        .filter((t) =>
          (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((c) =>
            /(^|_)record_id$/.test(c.name),
          ),
        );
      expect(tables.sort()).toEqual(Object.keys(OWNERS).sort());
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the window’s cleanup readback (section 9)', () => {
  it('reports the record’s newest job: pending at acceptance, complete once purged, nothing for an untouched record', () => {
    h = createRetentionFixture('gmail', { now: clock });
    const ref = h.deliver('a', 'readback body');
    const other = h.deliver('b', 'untouched');
    expect(recordPurgeProgress(h.db, ref.recordId)).toBeNull();
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(recordPurgeProgress(h.db, ref.recordId)).toEqual({
      jobId: job.id,
      source: 'gmail',
      status: 'pending',
      errorCode: null,
    });
    runRecordPurgePages(h.db, job.id);
    expect(recordPurgeProgress(h.db, ref.recordId)).toEqual({
      jobId: job.id,
      source: 'gmail',
      status: 'complete',
      errorCode: null,
    });
    expect(recordPurgeProgress(h.db, other.recordId)).toBeNull();
    // Content-free: identity, status and a fixed code only.
    expect(JSON.stringify(recordPurgeProgress(h.db, ref.recordId))).not.toContain('readback');
  });
});
