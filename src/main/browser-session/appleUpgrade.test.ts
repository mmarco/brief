import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { settleAppleContactsDeletion } from '../../db/apple/appleContactsLifecycle';
import { stepContactProjection } from '../../db/contacts/contactProjection';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { gmailRepository } from '../../db/gmail/gmail';
import { appleCalendarRepository } from '../../db/apple/appleCalendar';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { putSourceRecord } from '../../db/source/sourceRecords';
import { enqueueProjection } from '../../db/source/sourceProjection';
import { removeSourceRecords, type MigratedSource } from '../../db/source/sourceRetention';
import { setMessageStar } from '../../db/stars/messageStars';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import {
  disconnectSources,
  replaySourceRetention,
  retrySourceRetention,
  type RetentionPorts,
} from '../sourceRetention';
import { seedLocalAppleMail } from '../testing/appleMailSeed';
import { seedLocalAppleContacts } from '../testing/appleContactsSeed';
import { seedLocalAppleNotes } from '../testing/appleNotesSeed';
import {
  APPLE_SOURCES,
  appleImportAllowed,
  appleUpgradeNotice,
  markAppleNoticeShown,
  runAppleLocalRemoval,
  type AppleLocalRemovalDeps,
} from './appleUpgrade';

const roots: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const signal = new AbortController().signal;

/** A profile with earlier local data of all 4 Apple sources, a Gmail account, and stars on 2 records. */
async function world(): Promise<Db> {
  const root = mkdtempSync(join(tmpdir(), 'brief-apple-upgrade-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  dbs.push(db);
  await seedLocalAppleMail(db, join(root, 'source-files', 'apple-mail'));
  seedLocalAppleNotes(db);
  seedLocalAppleContacts(db);
  const calendar = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:fixture');
  const payload = fixturePayload('event-1', 'apple-calendar');
  const event = {
    id: `apple-calendar:${payload.nativeKey}`,
    account_id: calendar.id,
    native_key: payload.nativeKey,
    kind: 'apple-calendar' as const,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live' as const,
  };
  db.transaction(() => {
    putSourceRecord(db, event);
    appleCalendarRepository.write(db, event, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, event, getSourceConnection(db, calendar.id).generation);
  })();

  const gmail = activateGmail(db, 'ada@example.com', 0);
  const op = beginSourceOperation(db, gmail.id, 'test');
  new SourceIngestion(db, { gmail: gmailRepository }, { limits: { records: 100, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source: 'gmail',
      accountId: gmail.id,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: [{ type: 'upsert', payload: fixturePayload('g-1', 'gmail') }],
    },
    'available',
  );
  for (const source of ['apple-mail', 'gmail'] as const) {
    const id = db.prepare('SELECT id FROM source_records WHERE kind=? AND state=? LIMIT 1').pluck().get(source, 'live');
    setMessageStar(db, id as string, true, false, 10);
  }
  return db;
}

/** The existing source-scoped deletion, in-process: records page by page, then the Contacts projection settles. */
function ports(db: Db, failDeletes = 0): RetentionPorts {
  let fail = failDeletes;
  return {
    quiesce: async () => undefined,
    release: async () => undefined,
    deleteRecords: async (source: MigratedSource, accountId: string) => {
      if (fail-- > 0) throw new Error('Brief stopped');
      removeSourceRecords(db, source, accountId);
    },
    cleanupFiles: async () => undefined,
    settle: async (source, accountId) => {
      if (source === 'apple-contacts')
        await settleAppleContactsDeletion(db, accountId, async () => ({
          status: (await stepContactProjection(db, 'US', signal)) ? 'more' : 'done',
        }));
    },
  };
}

const live = (db: Db, source: string): number =>
  db.prepare("SELECT count(*) FROM source_records WHERE kind=? AND state='live'").pluck().get(source) as number;

/** Every row count but the upgrade's own bookkeeping, so the removal can be compared with an explicit Delete. */
function counts(db: Db): Record<string, number> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'browser_%' AND name NOT LIKE 'sqlite_%'",
    )
    .pluck()
    .all() as string[];
  return Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT count(*) FROM "${t}"`).pluck().get() as number]));
}

function deps(db: Db, extra: Partial<AppleLocalRemovalDeps> = {}): AppleLocalRemovalDeps {
  const retention = ports(db);
  return {
    db,
    now: () => 50,
    noticeShown: async () => undefined,
    retry: (operationId) => retrySourceRetention(db, operationId, retention).then((r) => r.cleanup),
    ...extra,
  };
}

describe('runAppleLocalRemoval', () => {
  it('removes nothing before the notice shows, then removes the earlier local Apple data only', async () => {
    // Spec: "Earlier local Apple data is removed at the upgrade", scenarios "Notice before removal" and
    // "Other sources keep their records".
    const db = await world();
    for (const source of APPLE_SOURCES) expect(live(db, source), source).toBeGreaterThan(0);
    expect(appleUpgradeNotice(db)).toEqual({ sources: [...APPLE_SOURCES] });
    const before = counts(db);

    let showNotice!: () => void;
    const shown = new Promise<void>((resolve) => (showNotice = resolve));
    const run = runAppleLocalRemoval(deps(db, { noticeShown: () => shown }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counts(db)).toEqual(before);
    for (const source of APPLE_SOURCES) expect(appleImportAllowed(db, source), source).toBe(false);

    markAppleNoticeShown(db, 40);
    showNotice();
    await run;
    for (const source of APPLE_SOURCES) {
      expect(live(db, source), source).toBe(0);
      expect(appleImportAllowed(db, source), source).toBe(true);
    }
    expect(live(db, 'gmail')).toBe(1);
    expect(
      db
        .prepare("SELECT count(*) FROM message_stars s JOIN source_records r ON r.id=s.record_id WHERE r.kind='gmail'")
        .pluck()
        .get(),
    ).toBe(1);
    expect(appleUpgradeNotice(db)).toBeNull();
  }, 60_000);

  it('follows the record-lifecycle rules of an explicit Delete', async () => {
    // Spec: Brief-owned state such as stars, attention choices and drafts follows the existing rules.
    const upgraded = await world();
    markAppleNoticeShown(upgraded, 40);
    await runAppleLocalRemoval(deps(upgraded));
    const deleted = await world();
    const retention = ports(deleted);
    for (const source of APPLE_SOURCES)
      expect((await disconnectSources(deleted, [source], 'delete', retention)).cleanup).toBe('complete');
    expect(counts(upgraded)).toEqual(counts(deleted));
  }, 60_000);

  it('resumes at the next start after a stop, and no removed record becomes visible again', async () => {
    // Spec: scenario "Brief stops during the removal".
    const db = await world();
    markAppleNoticeShown(db, 40);
    await runAppleLocalRemoval(
      deps(db, { retry: (id) => retrySourceRetention(db, id, ports(db, 1)).then((r) => r.cleanup) }),
    );
    expect(APPLE_SOURCES.some((source) => !appleImportAllowed(db, source))).toBe(true);
    const enabled = db.prepare('SELECT count(*) FROM source_connections WHERE enabled=1').pluck().get();

    // The next start: boot replays every accepted deletion, then the upgrade finishes.
    await replaySourceRetention(db, ports(db));
    await runAppleLocalRemoval(deps(db));
    for (const source of APPLE_SOURCES) {
      expect(live(db, source), source).toBe(0);
      expect(appleImportAllowed(db, source), source).toBe(true);
    }
    expect(db.prepare('SELECT count(*) FROM source_connections WHERE enabled=1').pluck().get()).toBe(enabled);
    expect(live(db, 'gmail')).toBe(1);
  }, 60_000);
});
