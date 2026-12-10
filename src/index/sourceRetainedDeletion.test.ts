/**
 * retain-deleted-source-records, task 2: a deletion accepted by a source's own
 * authority (design Decision 2) keeps every acquired version and marks the
 * record Deleted at source; nothing else marks it. Driven through the real
 * SourceIngestion and each source's production repository
 * (`createRetentionFixture`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from './testing/retainedSourceFixture';
import { fixturePayload } from './testing/sourceFixture';
import { SourceIngestion } from './sourceIngestion';
import { RETRIEVAL_REPOSITORIES } from '../db/source/sourceRetrieval';
import { readSourceRecords } from '../db/source/sourceRecords';
import { getSourceLifecycle } from '../db/source/sourceLifecycle';
import { getCurrentSourceVersion, readSourceVersion } from '../db/source/sourceVersions';
import { beginSourceOperation, getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import { canonical } from '../source/fingerprint';
import { OBSIDIAN_MISSING_REASON, SNAPSHOT_ABSENCE_REASON, SOURCE_DELETION_REASON } from '../source/sourceDeletion';
import { deletedWhatsappPayload } from '../connectors/whatsapp/source-mapper';
import { ICLOUD_CONTACTS_STREAM, IcloudContactsSourceConnector } from '../connectors/apple-contacts/browser/connector';
import type { SourceKind, SourcePayloads } from '../source/contract';

const NOW = 1_800_000_000_000;
let fixtures: RetentionFixture[] = [];
function fixture(source?: SourceKind): RetentionFixture {
  const h = createRetentionFixture(source, { now: () => NOW });
  fixtures.push(h);
  return h;
}
afterEach(() => {
  for (const h of fixtures) h.close();
  fixtures = [];
});

/** Every source whose acquisition has deletion authority, with the reason it records. */
const AUTHORITATIVE: Array<[SourceKind, string]> = [
  ['gmail', SOURCE_DELETION_REASON],
  ['apple-mail', SOURCE_DELETION_REASON],
  ['apple-notes', SOURCE_DELETION_REASON],
  ['outlook-mail', SOURCE_DELETION_REASON],
  ['google-contacts', SOURCE_DELETION_REASON],
  ['google-drive', SOURCE_DELETION_REASON],
  ['apple-contacts', SNAPSHOT_ABSENCE_REASON],
  ['whatsapp', 'sender-deleted'],
  ['obsidian', OBSIDIAN_MISSING_REASON],
];

describe('proven source deletion retains every acquired version', () => {
  it.each(AUTHORITATIVE)(
    '%s: old and current versions survive deletion, marked Deleted at source',
    (source, reason) => {
      const h = fixture(source);
      const v1 = h.deliver('a', 'original');
      const v2 = h.deliver('a', 'edited');
      expect(v2.versionId).not.toBe(v1.versionId);
      // An unchanged replay adds no version.
      expect(h.deliver('a', 'edited')).toEqual(v2);
      expect(h.versionCount(v2.recordId)).toBe(2);
      expect(h.status(v2.recordId)).toMatchObject({ state: 'current', epoch: 0 });

      h.proveDeletion('a');
      expect(h.versionText(v1)).toBe('original');
      expect(h.versionText(v2)).toBe('edited');
      expect(h.versionCount(v2.recordId)).toBe(2);
      expect(h.status(v2.recordId)).toEqual({
        state: 'deleted-at-source',
        epoch: 1,
        reason,
        sourceDeletedAt: source === 'whatsapp' ? NOW : null,
        observedAt: NOW,
      });
      // The record keeps its identity: the current version pointer is the last acquired one.
      expect(getCurrentSourceVersion(h.db, v2.recordId)).toEqual(v2);

      // Restart: everything retained is durable.
      h.reopen();
      expect(h.versionText(v1)).toBe('original');
      expect(h.status(v2.recordId)?.state).toBe('deleted-at-source');
    },
  );

  it.each(AUTHORITATIVE.filter(([s]) => s !== 'whatsapp' && s !== 'obsidian'))(
    '%s: the repository keeps its typed, sanitized storage instead of removing it',
    (source) => {
      const h = fixture(source);
      h.deliver('a', 'original');
      const v2 = h.deliver('a', 'edited');
      h.proveDeletion('a');
      const record = readSourceRecords(h.db, h.accountId, [h.payload('a').nativeKey]).get(h.payload('a').nativeKey)!;
      // The registry still answers "not current" to every active consumer, exactly as before.
      expect(record.state).toBe('deleted');
      const kept = RETRIEVAL_REPOSITORIES[source].readStored(h.db, record);
      expect(kept && canonical(kept)).toBe(canonical(readSourceVersion(h.db, v2)!.value));
    },
  );

  it('repeated deletion is harmless and leaves another account with the same native key untouched', () => {
    const h = fixture('gmail');
    const other = fixture('gmail');
    const mine = h.deliver('a', 'mine');
    const theirs = other.deliver('a', 'theirs');
    h.proveDeletion('a');
    h.proveDeletion('a');
    expect(h.status(mine.recordId)).toMatchObject({ state: 'deleted-at-source', epoch: 1 });
    expect(other.status(theirs.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    expect(other.versionText(theirs)).toBe('theirs');
  });

  it('valid reappearance restores the record as current and advances the epoch; a version alone does not', () => {
    const h = fixture('gmail');
    const v1 = h.deliver('a', 'original');
    h.proveDeletion('a');
    const back = h.deliver('a', 'original');
    expect(back).toEqual(v1);
    expect(h.status(v1.recordId)).toMatchObject({ state: 'current', epoch: 2, reason: null, observedAt: null });
    h.deliver('a', 'edited again');
    expect(h.status(v1.recordId)?.epoch).toBe(2);
    expect(readSourceRecords(h.db, h.accountId, ['a']).get('a')?.state).toBe('live');
  });

  it('a deletion for a key Brief never imported fabricates nothing', () => {
    const h = fixture('gmail');
    h.send([{ type: 'delete', nativeKey: 'never-seen' }]);
    expect(readSourceRecords(h.db, h.accountId, ['never-seen']).size).toBe(0);
    expect(h.db.prepare('SELECT count(*) n FROM source_record_lifecycle').get()).toEqual({ n: 0 });
  });
});

describe('WhatsApp: the explicit tombstone is a lifecycle transition, never content', () => {
  it('retains the acquired text, then a late history copy neither clears deletion nor replaces the version', () => {
    const h = fixture('whatsapp');
    const v1 = h.deliver('a', 'original');
    const v2 = h.deliver('a', 'edited');
    h.proveDeletion('a', 'deleted-for-me');
    expect(h.versionText(v1)).toBe('original');
    expect(h.versionText(v2)).toBe('edited');
    expect(h.status(v2.recordId)).toMatchObject({ state: 'deleted-at-source', reason: 'deleted-for-me' });

    // The helper's tombstone blanks the typed row (D89); the blank is never retained as a version.
    const record = readSourceRecords(h.db, h.accountId, [h.payload('a').nativeKey]).get(h.payload('a').nativeKey)!;
    expect(RETRIEVAL_REPOSITORIES.whatsapp.readStored(h.db, record)?.payload).toMatchObject({ body: '' });
    expect(h.versionCount(v2.recordId)).toBe(2);

    // A late older-history page delivers the original text again.
    expect(h.deliver('a', 'stale history')).toEqual(v2);
    expect(h.status(v2.recordId)?.state).toBe('deleted-at-source');
    expect(h.versionText(v2)).toBe('edited');
    expect(h.versionCount(v2.recordId)).toBe(2);
  });

  it('preserves content acquired before this upgrade before the tombstone can blank it', () => {
    const h = fixture('whatsapp');
    const ref = h.deliver('b', 'acquired before the upgrade');
    // A pre-upgrade profile: the message is stored, but no version or lifecycle row exists.
    h.db.prepare('DELETE FROM source_record_lifecycle').run();
    h.db.prepare('DELETE FROM source_record_versions').run();
    h.proveDeletion('b');
    const kept = getCurrentSourceVersion(h.db, ref.recordId);
    expect(kept && h.versionText(kept)).toBe('acquired before the upgrade');
    expect(h.status(ref.recordId)?.state).toBe('deleted-at-source');
  });

  it('a tombstone for a message Brief never imported creates no record', () => {
    const h = fixture('whatsapp');
    const ghost = fixturePayload('ghost', 'whatsapp') as SourcePayloads['whatsapp'];
    h.send([{ type: 'upsert', payload: deletedWhatsappPayload(ghost, { at: NOW, reason: 'sender-deleted' }) }]);
    expect(readSourceRecords(h.db, h.accountId, [ghost.nativeKey]).size).toBe(0);
    expect(h.db.prepare('SELECT count(*) n FROM source_record_versions').get()).toEqual({ n: 0 });
  });
});

describe('Obsidian: only an authorized missing note is deleted at source', () => {
  it('an excluded note keeps its exclusion and is never labelled deleted; reappearance restores a missing one', () => {
    const h = fixture('obsidian');
    const v1 = h.deliver('a', 'note body');
    const excluded = { ...h.payload('a'), removedAt: NOW, removedReason: 'excluded' } as SourcePayloads['obsidian'];
    h.send([{ type: 'upsert', payload: excluded }]);
    expect(h.status(v1.recordId)).toMatchObject({ state: 'current', reason: null });
    expect(h.versionCount(v1.recordId)).toBe(1);

    h.proveDeletion('a');
    expect(h.status(v1.recordId)).toMatchObject({ state: 'deleted-at-source', reason: OBSIDIAN_MISSING_REASON });
    expect(h.versionCount(v1.recordId)).toBe(1);

    // The file is seen at its path again.
    expect(h.deliver('a', 'note body')).toEqual(v1);
    expect(h.status(v1.recordId)).toMatchObject({ state: 'current', epoch: 2 });
  });
});

describe('distinct source semantics are not deletion', () => {
  it('Outlook: a move out of held folders keeps the record current; Microsoft proof later retains the held content', () => {
    const h = fixture('outlook-mail');
    const held = h.deliver('a', 'held message');
    const moved = {
      ...h.payload('a'),
      folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
    } as SourcePayloads['outlook-mail'];
    h.send([{ type: 'upsert', payload: moved }]);
    expect(h.status(held.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    h.proveDeletion('a');
    expect(h.status(held.recordId)?.state).toBe('deleted-at-source');
    expect(h.versionText(held)).toBe('held message');
  });

  it('Gmail: a move to trash is a label change, not deletion', () => {
    const h = fixture('gmail');
    const ref = h.deliver('a', 'mail');
    h.send([{ type: 'upsert', payload: { ...h.payload('a'), labels: ['TRASH'] } as SourcePayloads['gmail'] }]);
    expect(h.status(ref.recordId)).toMatchObject({ state: 'current', epoch: 0 });
  });

  it.each(['google-calendar', 'apple-calendar'] as const)('%s: a cancellation keeps its own semantics', (source) => {
    const h = fixture(source);
    const ref = h.deliver('a', 'event');
    // Each calendar spells its own cancellation (Google 'cancelled', Apple 'canceled').
    const status = source === 'google-calendar' ? 'cancelled' : 'canceled';
    h.send([{ type: 'upsert', payload: { ...h.payload('a'), status, cancelledAt: 150 } as never }]);
    expect(h.status(ref.recordId)).toMatchObject({ state: 'current', epoch: 0, reason: null });
  });

  it.each(['gmail', 'slack', 'imessage'] as const)('%s: absence from an incremental batch proves nothing', (source) => {
    const h = fixture(source);
    const a = h.deliver('a', 'kept');
    h.deliver('b', 'other');
    h.deliver('b', 'other edited');
    expect(h.status(a.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    expect(h.versionText(a)).toBe('kept');
  });

  it('an unavailable delivery proves nothing', () => {
    const h = fixture('gmail');
    const a = h.deliver('a', 'mail');
    const c = getSourceConnection(h.db, h.accountId);
    const ingest = new SourceIngestion(
      h.db,
      { gmail: RETRIEVAL_REPOSITORIES.gmail },
      { limits: { records: 100, bytes: 1_000_000 }, now: () => NOW },
    );
    expect(() =>
      ingest.accept(
        {
          contractVersion: 1,
          source: 'gmail',
          accountId: h.accountId,
          streamId: 'main',
          ingestionOperationId: c.ingestion_operation_id!,
          generation: c.generation,
          batchId: 'x',
          sequence: 1,
          checkpoint: null,
          type: 'batch',
          terminal: false,
          mutations: [{ type: 'delete', nativeKey: 'a' }],
        },
        'permission-denied',
      ),
    ).toThrow('permission-denied');
    expect(h.status(a.recordId)).toMatchObject({ state: 'current', epoch: 0 });
  });

  it('an interrupted snapshot and a snapshot with missing pages change nothing', () => {
    const h = fixture('apple-contacts');
    const a = h.deliver('a', 'card');
    const c = getSourceConnection(h.db, h.accountId);
    const base = {
      contractVersion: 1 as const,
      source: 'apple-contacts' as const,
      accountId: h.accountId,
      streamId: 'main',
      ingestionOperationId: c.ingestion_operation_id!,
      generation: c.generation,
      checkpoint: null,
    };
    const ingest = new SourceIngestion(
      h.db,
      { 'apple-contacts': RETRIEVAL_REPOSITORIES['apple-contacts'] },
      { limits: { records: 100, bytes: 1_000_000 }, now: () => NOW },
    );
    const scope = { kind: 'account' as const };
    // Begun but never completed: unseen cards stay.
    ingest.accept(
      { ...base, type: 'snapshot-begin', batchId: 's0', sequence: 1, snapshotId: 's', scope, policy: 'on-complete' },
      'available',
    );
    expect(h.status(a.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    // A completion naming pages the snapshot never delivered is rejected.
    expect(() =>
      ingest.accept(
        {
          ...base,
          type: 'snapshot-complete',
          batchId: 's1',
          sequence: 2,
          snapshotId: 's',
          scope,
          pageDigests: ['missing'],
          authoritative: true,
        },
        'available',
      ),
    ).toThrow();
    expect(h.status(a.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    expect(h.versionText(a)).toBe('card');
  });
});

describe('an empty snapshot proves nothing', () => {
  it('Apple Contacts: an empty iCloud read deletes no card', async () => {
    const h = fixture('apple-contacts');
    const card = h.deliver('a', 'card');
    const key = getSourceAccount(h.db, h.accountId).account_key;
    const c = beginSourceOperation(h.db, h.accountId, ICLOUD_CONTACTS_STREAM);
    const tokens = { syncToken: 's1', prefToken: 'p1' };
    const connector = new IcloudContactsSourceConnector({
      client: {
        account: async () => key,
        cards: async () => ({ cards: [], listed: 0, ...tokens }),
        removedSince: async () => ({ removed: [], ...tokens }),
      },
      accountId: h.accountId,
      accountKey: key,
      generation: c.generation,
      operationId: c.ingestion_operation_id!,
      phoneRegion: 'US',
      signal: new AbortController().signal,
      ports: { progress: () => ({ checkpoint: null, sequence: c.last_sequence }), held: () => new Set() },
    });
    const ingest = new SourceIngestion(
      h.db,
      { 'apple-contacts': RETRIEVAL_REPOSITORIES['apple-contacts'] },
      { limits: { records: 100, bytes: 1_000_000 }, now: () => NOW },
    );
    await connector.initialize();
    for await (const envelope of connector.backfill()) ingest.accept(envelope, 'available');
    expect(h.status(card.recordId)).toMatchObject({ state: 'current', epoch: 0 });
    expect(h.versionText(card)).toBe('card');
  });
  // Obsidian's empty walk: src/main/obsidianSourceDriver.test.ts ('marks nothing after an empty, cancelled, blocked
  // or replaced walk') asserts every note stays current through the real driver.
});

describe('versions record what changed', () => {
  it('a normalization-only change is retained as a normalized representation, not a provider edit', () => {
    const h = fixture('gmail');
    const first = h.deliver('a', 'Hello');
    const renormalize = new SourceIngestion(
      h.db,
      { gmail: RETRIEVAL_REPOSITORIES.gmail },
      {
        limits: { records: 100, bytes: 1_000_000 },
        normalizationVersion: 999,
        normalize: (p) => ({ title: p.title, body: `${p.body} (renormalized)`, preview: '', bodyStatus: 'ok' }),
        now: () => NOW,
      },
    );
    const c = getSourceConnection(h.db, h.accountId);
    renormalize.accept(
      {
        contractVersion: 1,
        source: 'gmail',
        accountId: h.accountId,
        streamId: 'main',
        ingestionOperationId: c.ingestion_operation_id!,
        generation: c.generation,
        batchId: 'renormalize',
        sequence: 1,
        checkpoint: null,
        type: 'batch',
        terminal: false,
        mutations: [{ type: 'upsert', payload: h.payload('a') }],
      },
      'available',
    );
    const second = getCurrentSourceVersion(h.db, first.recordId)!;
    expect(second.versionId).not.toBe(first.versionId);
    const provenance = (id: string) =>
      (h.db.prepare('SELECT provenance FROM source_record_versions WHERE id=?').get(id) as { provenance: string })
        .provenance;
    expect(provenance(first.versionId)).toBe('acquired');
    expect(provenance(second.versionId)).toBe('normalized');
    expect(h.versionText(second)).toBe('Hello (renormalized)');
    expect(h.versionText(first)).toBe('Hello');
  });
});

describe('records deleted before this upgrade', () => {
  it('a registry tombstone with no lifecycle row reads as unknown, never current', () => {
    const h = fixture('gmail');
    const ref = h.deliver('a', 'mail');
    // A pre-upgrade tombstone: the registry says deleted, nothing was retained.
    h.db.prepare('DELETE FROM source_record_lifecycle').run();
    h.db.prepare('DELETE FROM source_record_versions').run();
    h.db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(ref.recordId);
    expect(getSourceLifecycle(h.db, ref.recordId)).toBeNull();
    expect(readSourceVersion(h.db, ref)).toBeNull();
  });
});
