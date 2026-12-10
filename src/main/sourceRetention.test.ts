import { retentionOperations } from '../db/source/sourceRetentionOperations';
import { acceptSourceRetention } from '../db/source/sourceRetention';
import { retrySourceRetention } from './sourceRetention';
import { describe, it, expect, vi } from 'vitest';
import { open, type Db } from '../db';
import { beginSourceOperation, getSourceConnection } from '../db/source/sourceAccounts';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../db/imessage/imessageAccounts';
import { gmailRepository } from '../db/gmail/gmail';
import { imessageRepository } from '../db/imessage/imessage';
import {
  finishSourceAccountDeletion,
  removeSourceRecords,
  retainedSourceData,
  type MigratedSource,
} from '../db/source/sourceRetention';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload } from '../index/testing/sourceFixture';
import {
  disconnectSource,
  disconnectSources,
  deleteRetainedSourceData,
  replaySourceRetention,
  googleSiblingEnabled,
  type RetentionPorts,
  type RetentionScope,
} from './sourceRetention';
import { activateGoogleCalendar } from '../db/google/googleCalendarAccounts';
import { googleCalendarRepository } from '../db/google/googleCalendar';
import { activateGoogleContacts } from '../db/google/googleContactsAccounts';
import { activateGoogleDrive } from '../db/google/googleDriveAccounts';
import { googleContactsRepository } from '../db/google/googleContactsRepository';
import { outlookMailRepository } from '../db/outlook-mail/outlookMail';
import { activateOutlookMail } from '../db/outlook-mail/outlookMailAccounts';
import { microsoftAccountKey, MICROSOFT_CONSUMER_TENANT } from '../source/accountKeys';
import { setLaunchLocation } from '../db/launchLocation';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Context = 'personal' | 'work' | 'ambiguous';
function ingest(
  db: Db,
  source: MigratedSource,
  accountId: string,
  keys: string[],
  contexts: Record<string, Context> = {},
): void {
  const op = beginSourceOperation(db, accountId, 'test');
  const payload = (k: string) => ({ ...fixturePayload(k, source), ...(contexts[k] ? { context: contexts[k] } : {}) });
  new SourceIngestion(
    db,
    {
      gmail: gmailRepository,
      imessage: imessageRepository,
      'google-calendar': googleCalendarRepository,
      'google-contacts': googleContactsRepository,
      'outlook-mail': outlookMailRepository,
    },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source,
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: keys.map((k) => ({ type: 'upsert' as const, payload: payload(k) })),
    },
    'available',
  );
}
/** Real record removal in-process; every other stage recorded, with an optional failure. */
function ports(
  db: Db,
  fail: Partial<Record<keyof RetentionPorts, number>> = {},
): RetentionPorts & { calls: string[]; bySource: string[]; scopes: Array<[MigratedSource, RetentionScope]> } {
  const calls: string[] = [];
  /** The quiesce and release steps with their source, in order. */
  const bySource: string[] = [];
  const scopes: Array<[MigratedSource, RetentionScope]> = [];
  const left = { ...fail };
  const step = (name: keyof RetentionPorts): void => {
    calls.push(name);
    if ((left[name] ?? 0) > 0) {
      left[name]!--;
      throw new Error(`${name}-failed`);
    }
  };
  return {
    calls,
    bySource,
    scopes,
    quiesce: vi.fn(async (source: MigratedSource) => {
      step('quiesce');
      bySource.push(`quiesce:${source}`);
    }),
    release: vi.fn(async (source: MigratedSource, _mode, _replay, scope: RetentionScope) => {
      step('release');
      bySource.push(`release:${source}`);
      scopes.push([source, scope]);
    }),
    deleteRecords: vi.fn(async (source, account) => {
      step('deleteRecords');
      removeSourceRecords(db, source, account);
    }),
    cleanupFiles: vi.fn(async () => step('cleanupFiles')),
  };
}
const count = (db: Db, table: string): number =>
  (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;

describe('migrated-source Disconnect', () => {
  it('fences the generation before removing queued work, then replays deletion from a second connection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-retention-restart-'));
    const first = open(join(dir, 'brief.db'));
    try {
      const account = activateGmail(first, 'me@example.test', 0);
      ingest(first, 'gmail', account.id, ['g1']);
      const generation = getSourceConnection(first, account.id).generation;
      const observed: string[] = [];
      const failing = ports(first, { deleteRecords: 1 });
      failing.removeScheduled = (source, ids) => {
        observed.push(`${source}:${ids.join(',')}`);
        expect(getSourceConnection(first, account.id)).toMatchObject({ enabled: 0, generation: generation + 1 });
      };
      expect(await disconnectSource(first, 'gmail', 'delete', failing)).toMatchObject({ cleanup: 'pending' });
      expect(observed).toEqual([`gmail:${account.id}`]);
      first.close();
      const second = open(join(dir, 'brief.db'));
      try {
        expect(await replaySourceRetention(second, ports(second))).toMatchObject({ gmail: { cleanup: 'complete' } });
        expect(count(second, 'gmail_messages')).toBe(0);
        expect(getSourceConnection(second, account.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      } finally {
        second.close();
      }
    } finally {
      if (first.open) first.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('keeps everything by default: acquisition stops, records stay, nothing is cleaned', async () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', a.id, ['m1']);
      const p = ports(db);
      expect(await disconnectSource(db, 'imessage', 'keep', p)).toEqual({ cleanup: 'complete' });
      expect(p.calls).toEqual(['quiesce', 'release']);
      expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(count(db, 'imessage_messages')).toBe(1);
      expect(retainedSourceData(db, 'imessage')).toBe(true);
      // Retained data can be deleted later, without reconnecting.
      const later = ports(db);
      expect(await deleteRetainedSourceData(db, 'imessage', later)).toEqual({ cleanup: 'complete' });
      expect(later.calls).toEqual(['quiesce', 'release', 'deleteRecords', 'cleanupFiles']);
      expect(count(db, 'imessage_messages')).toBe(0);
      expect(retainedSourceData(db, 'imessage')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('never deletes on an omitted or unknown choice, and deletes retained data only once disconnected', async () => {
    const db = open(':memory:');
    try {
      const a = activateGmail(db, 'me@example.test', 0);
      ingest(db, 'gmail', a.id, ['g1']);
      for (const mode of [undefined, 'erase', ['delete'], 'Delete'])
        await expect(disconnectSource(db, 'gmail', mode, ports(db))).rejects.toThrow('retention-choice-required');
      await expect(disconnectSource(db, 'outlook', 'delete', ports(db))).rejects.toThrow('invalid-retention-source');
      await expect(deleteRetainedSourceData(db, 'gmail', ports(db))).rejects.toThrow('disconnect-first');
      expect(getSourceConnection(db, a.id).enabled).toBe(1);
      expect(count(db, 'gmail_messages')).toBe(1);
    } finally {
      db.close();
    }
  });

  for (const stage of ['deleteRecords', 'cleanupFiles'] as const)
    it(`a failure at ${stage} leaves the source disabled and pending, and boot finishes it`, async () => {
      const db = open(':memory:');
      try {
        const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
        ingest(db, 'imessage', a.id, ['m1', 'm2']);
        const result = await disconnectSource(db, 'imessage', 'delete', ports(db, { [stage]: 1 }));
        expect(result).toMatchObject({ cleanup: 'pending', error: 'retention-pending' });
        expect(getSourceConnection(db, a.id).enabled).toBe(0);
        expect(getSourceConnection(db, a.id).phase).toBe('deleting');
        expect(() => activateImessage(db, IMESSAGE_FIXTURE_STORE, 0)).toThrow(/disconnect-pending/);
        expect(await replaySourceRetention(db, ports(db))).toMatchObject({
          imessage: { cleanup: 'complete' },
          gmail: { cleanup: 'complete' },
        });
        expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle' });
        expect(count(db, 'imessage_messages')).toBe(0);
        // Reconnect after deletion starts fresh: no checkpoint remains.
        expect(count(db, 'source_checkpoints')).toBe(0);
        expect(activateImessage(db, IMESSAGE_FIXTURE_STORE, 0).id).toBe(a.id);
      } finally {
        db.close();
      }
    });

  it('completes an interrupted Gmail deletion at boot, refusing reconnect until then', async () => {
    const db = open(':memory:');
    try {
      const a = activateGmail(db, 'me@example.test', 0);
      ingest(db, 'gmail', a.id, ['g1', 'g2']);
      db.prepare("UPDATE source_connections SET enabled=0,phase='deleting' WHERE account_id=?").run(a.id);
      expect(() => activateGmail(db, 'me@example.test', 0)).toThrow('Gmail cleanup pending');
      expect(await replaySourceRetention(db, ports(db))).toMatchObject({ gmail: { cleanup: 'complete' } });
      expect(count(db, 'gmail_messages')).toBe(0);
    } finally {
      db.close();
    }
  });

  it('finishes offline or without Full Disk Access, and kept records and saved-chat copies keep their context', async () => {
    const db = open(':memory:');
    try {
      const g = activateGmail(db, 'me@example.test', 0);
      const i = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'gmail', g.id, ['g1', 'g2', 'g3'], { g1: 'personal', g2: 'work', g3: 'ambiguous' });
      ingest(db, 'imessage', i.id, ['m1'], { m1: 'personal' });
      db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat','Saved',1,1)").run();
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at) VALUES('msg','chat',0,'user','q','complete',1,1)",
      ).run();
      db.prepare(
        "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,attached_at) VALUES('item','chat','msg','g3','gmail','ambiguous',1,'{}','copied','manual',1)",
      ).run();
      const contexts = () =>
        db
          .prepare(
            'SELECT nativeKey, context FROM (SELECT message_id nativeKey, context FROM gmail_messages UNION ALL SELECT guid, context FROM imessage_messages) ORDER BY nativeKey',
          )
          .all();
      const before = contexts();
      // No stage reads the source: Google revocation is fire-and-forget in the
      // release port, and every other stage touches only Brief's own storage.
      for (const source of ['gmail', 'imessage'] as const) {
        const p = ports(db);
        expect(await disconnectSource(db, source, 'keep', p)).toEqual({ cleanup: 'complete' });
        expect(p.calls).toEqual(['quiesce', 'release']);
      }
      expect(contexts()).toEqual(before);
      expect(db.prepare("SELECT context FROM chat_context_items WHERE id='item'").get()).toEqual({
        context: 'ambiguous',
      });
      expect(await deleteRetainedSourceData(db, 'gmail', ports(db))).toEqual({ cleanup: 'complete' });
      expect(contexts()).toEqual([{ nativeKey: 'm1', context: 'personal' }]);
      expect(db.prepare("SELECT context, body_snapshot FROM chat_context_items WHERE id='item'").get()).toEqual({
        context: 'ambiguous',
        body_snapshot: 'copied',
      });
    } finally {
      db.close();
    }
  });

  it('Gmail keep leaves messages browsable while Gmail delete removes them, other sources untouched', async () => {
    const db = open(':memory:');
    try {
      const g = activateGmail(db, 'me@example.test', 0);
      const i = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'gmail', g.id, ['g1']);
      ingest(db, 'imessage', i.id, ['m1']);
      await disconnectSource(db, 'gmail', 'keep', ports(db));
      expect(count(db, 'gmail_messages')).toBe(1);
      await disconnectSource(db, 'gmail', 'delete', ports(db));
      expect(count(db, 'gmail_messages')).toBe(0);
      expect(count(db, 'imessage_messages')).toBe(1);
      expect(getSourceConnection(db, i.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('the Google group: Gmail, Calendar and Contacts share one sign-in', () => {
  // Value: protects=deleting retained Gmail keeps the live row state of live Drive on the same Google account; fails_when=Drive is omitted from the sibling guard; why_new=existing sibling tests cover Calendar and Contacts only; seam=none
  it('counts a live Drive as an enabled sibling while deleting retained Gmail', async () => {
    const db = open(':memory:');
    try {
      const gmail = activateGmail(db, 'me@example.com', 0);
      ingest(db, 'gmail', gmail.id, ['old-mail']);
      await disconnectSource(db, 'gmail', 'keep', ports(db), gmail.id);
      const drive = activateGoogleDrive(db, 'me@example.com');
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
      expect(await deleteRetainedSourceData(db, 'gmail', ports(db), gmail.id)).toEqual({ cleanup: 'complete' });
      expect(getSourceConnection(db, drive.id).enabled).toBe(1);
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
    } finally {
      db.close();
    }
  });
  function google(db: Db) {
    const gmail = activateGmail(db, 'me@example.com', 0);
    const cal = activateGoogleCalendar(db, 'me@example.com');
    const contacts = activateGoogleContacts(db, 'me@example.com');
    ingest(db, 'gmail', gmail.id, ['g1']);
    ingest(db, 'google-calendar', cal.id, ['e1', 'e2']);
    ingest(db, 'google-contacts', contacts.id, ['c1', 'c2']);
    return { gmail, cal, contacts };
  }
  const events = (db: Db) => count(db, 'google_calendar_events');

  it('disables all three before any run stops or the account is released, and keep retains all', async () => {
    const db = open(':memory:');
    try {
      const { gmail, cal, contacts } = google(db);
      const p = ports(db);
      const seen: Array<[number, number, number]> = [];
      p.quiesce = vi.fn(async (source: MigratedSource) => {
        seen.push([
          getSourceConnection(db, gmail.id).enabled,
          getSourceConnection(db, cal.id).enabled,
          getSourceConnection(db, contacts.id).enabled,
        ]);
        p.bySource.push(`quiesce:${source}`);
      });
      expect(await disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], 'keep', p)).toEqual({
        cleanup: 'complete',
      });
      expect(seen).toEqual([
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ]);
      expect(p.bySource).toEqual([
        'quiesce:gmail',
        'quiesce:google-calendar',
        'quiesce:google-contacts',
        'release:gmail',
        'release:google-calendar',
        'release:google-contacts',
      ]);
      expect(count(db, 'gmail_messages')).toBe(1);
      expect(events(db)).toBe(2);
      expect(count(db, 'google_contacts_cards')).toBe(2);
      expect(retainedSourceData(db, 'google-calendar')).toBe(true);
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(false);
    } finally {
      db.close();
    }
  });

  it("delete removes all three sources' data, each journaled on its own, and a failure leaves cleanup pending for boot", async () => {
    const db = open(':memory:');
    try {
      const { cal, contacts } = google(db);
      const failing = ports(db, { deleteRecords: 3 });
      expect(
        await disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], 'delete', failing),
      ).toMatchObject({ cleanup: 'pending' });
      expect(getSourceConnection(db, cal.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(getSourceConnection(db, contacts.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      const results = await replaySourceRetention(db, ports(db));
      expect(results['gmail']).toEqual({ cleanup: 'complete' });
      expect(results['google-calendar']).toEqual({ cleanup: 'complete' });
      expect(results['google-contacts']).toEqual({ cleanup: 'complete' });
      expect(count(db, 'gmail_messages')).toBe(0);
      expect(events(db)).toBe(0);
      expect(count(db, 'google_contacts_cards')).toBe(0);
      expect(getSourceConnection(db, cal.id).phase).toBe('idle');
    } finally {
      db.close();
    }
  });

  it("deletes Google Calendar's retained data alone, releasing nothing of Gmail's", async () => {
    const db = open(':memory:');
    try {
      const { gmail } = google(db);
      await disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], 'keep', ports(db));
      const later = ports(db);
      expect(await deleteRetainedSourceData(db, 'google-calendar', later)).toEqual({ cleanup: 'complete' });
      expect(later.bySource).toEqual(['quiesce:google-calendar', 'release:google-calendar']);
      expect(events(db)).toBe(0);
      expect(count(db, 'google_contacts_cards')).toBe(2);
      expect(count(db, 'gmail_messages')).toBe(1);
      expect(getSourceConnection(db, gmail.id).phase).toBe('idle');
    } finally {
      db.close();
    }
  });

  it('deletes retained Contacts alone without releasing a new sibling sign-in', async () => {
    const db = open(':memory:');
    try {
      const { gmail, cal } = google(db);
      await disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], 'keep', ports(db));
      // A new sign-in has since enabled sibling sources again.
      activateGmail(db, 'me@example.com', 0);
      activateGoogleCalendar(db, 'me@example.com');
      const later = ports(db);
      expect(await deleteRetainedSourceData(db, 'google-contacts', later)).toEqual({ cleanup: 'complete' });
      expect(later.bySource).toEqual(['quiesce:google-contacts', 'release:google-contacts']);
      expect(count(db, 'google_contacts_cards')).toBe(0);
      expect(count(db, 'gmail_messages')).toBe(1);
      expect(events(db)).toBe(2);
      expect(getSourceConnection(db, gmail.id).enabled).toBe(1);
      expect(getSourceConnection(db, cal.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });

  it('deletes old retained Gmail while a newer Calendar/Contacts sign-in stays enabled', async () => {
    const db = open(':memory:');
    try {
      const { gmail, cal, contacts } = google(db);
      await disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], 'keep', ports(db));
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(false);
      activateGoogleCalendar(db, 'me@example.com');
      activateGoogleContacts(db, 'me@example.com');
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
      expect(googleSiblingEnabled(db, 'other@example.com')).toBe(false);
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
      const later = ports(db);
      expect(await deleteRetainedSourceData(db, 'gmail', later)).toEqual({ cleanup: 'complete' });
      expect(later.bySource).toEqual(['quiesce:gmail', 'release:gmail']);
      expect(count(db, 'gmail_messages')).toBe(0);
      expect(events(db)).toBe(2);
      expect(count(db, 'google_contacts_cards')).toBe(2);
      expect(getSourceConnection(db, gmail.id).enabled).toBe(0);
      expect(getSourceConnection(db, cal.id).enabled).toBe(1);
      expect(getSourceConnection(db, contacts.id).enabled).toBe(1);
      expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
    } finally {
      db.close();
    }
  });

  describe('two Google accounts (add-multiple-google-accounts)', () => {
    const GROUP = ['gmail', 'google-calendar', 'google-contacts'] as const;
    function work(db: Db) {
      const gmail = activateGmail(db, 'me@work.com', 0);
      const cal = activateGoogleCalendar(db, 'me@work.com');
      ingest(db, 'gmail', gmail.id, ['w1', 'w2']);
      ingest(db, 'google-calendar', cal.id, ['we1']);
      return { gmail, cal };
    }

    it('delete of one Google account removes only its records and releases only that account', async () => {
      const db = open(':memory:');
      try {
        const me = google(db);
        const w = work(db);
        const before = [me.gmail.id, me.cal.id, me.contacts.id].map((id) => getSourceConnection(db, id));
        const p = ports(db);
        expect(await disconnectSources(db, GROUP, 'delete', p, { accountKey: 'me@work.com' })).toEqual({
          cleanup: 'complete',
        });
        expect([me.gmail.id, me.cal.id, me.contacts.id].map((id) => getSourceConnection(db, id))).toEqual(before);
        expect(getSourceConnection(db, w.gmail.id).enabled).toBe(0);
        expect(getSourceConnection(db, w.cal.id).enabled).toBe(0);
        expect(count(db, 'gmail_messages')).toBe(1);
        expect(events(db)).toBe(2);
        expect(count(db, 'google_contacts_cards')).toBe(2);
        // The work account has no Contacts account: its Contacts member is journaled empty, and every member names the account's key.
        expect(
          p.scopes.map(([source, scope]) => [source, scope.accountIds.length, scope.allAccounts, scope.accountKeys]),
        ).toEqual([
          ['gmail', 1, false, ['me@work.com']],
          ['google-calendar', 1, false, ['me@work.com']],
          ['google-contacts', 0, false, ['me@work.com']],
        ]);
        expect(p.quiesce).toHaveBeenCalledWith('gmail', w.gmail.id);
        expect(p.quiesce).not.toHaveBeenCalledWith('gmail', me.gmail.id);
        expect(googleSiblingEnabled(db, 'me@example.com')).toBe(true);
        expect(googleSiblingEnabled(db, 'me@work.com')).toBe(false);
      } finally {
        db.close();
      }
    });

    it('a Calendar-only Google account still hands its key to the Gmail member, which owns the account release', async () => {
      const db = open(':memory:');
      try {
        google(db);
        activateGoogleCalendar(db, 'cal-only@example.com');
        const p = ports(db);
        await disconnectSources(db, GROUP, 'keep', p, { accountKey: 'cal-only@example.com' });
        expect(p.scopes.find(([source]) => source === 'gmail')?.[1]).toEqual({
          accountIds: [],
          allAccounts: false,
          accountKeys: ['cal-only@example.com'],
        });
      } finally {
        db.close();
      }
    });

    it('a pending Disconnect of one account replays at boot without touching the other', async () => {
      const db = open(':memory:');
      try {
        const me = google(db);
        work(db);
        await disconnectSources(db, GROUP, 'delete', ports(db, { deleteRecords: 1 }), { accountKey: 'me@work.com' });
        expect(retentionOperations(db).length).toBeGreaterThan(0);
        expect(() => activateGmail(db, 'me@example.com', 0)).not.toThrow();
        expect(() => activateGmail(db, 'me@work.com', 0)).toThrow('disconnect-pending');
        const replay = ports(db);
        await replaySourceRetention(db, replay);
        expect(
          replay.scopes.every(([, scope]) => scope.accountKeys.length === 1 && scope.accountKeys[0] === 'me@work.com'),
        ).toBe(true);
        expect(getSourceConnection(db, me.gmail.id).enabled).toBe(1);
        expect(count(db, 'gmail_messages')).toBe(1);
      } finally {
        db.close();
      }
    });

    it('rejects a Google account Brief does not hold, changing nothing', async () => {
      const db = open(':memory:');
      try {
        const me = google(db);
        await expect(
          disconnectSources(db, GROUP, 'keep', ports(db), { accountKey: 'nobody@example.com' }),
        ).rejects.toThrow('invalid-retention-scope');
        expect(getSourceConnection(db, me.gmail.id).enabled).toBe(1);
        expect(retentionOperations(db)).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  it('never deletes on an omitted or unknown choice', async () => {
    const db = open(':memory:');
    try {
      google(db);
      for (const mode of [undefined, 'maybe', ''])
        await expect(
          disconnectSources(db, ['gmail', 'google-calendar', 'google-contacts'], mode, ports(db)),
        ).rejects.toThrow('retention-choice-required');
      expect(events(db)).toBe(2);
      expect(count(db, 'gmail_messages')).toBe(1);
      expect(count(db, 'google_contacts_cards')).toBe(2);
    } finally {
      db.close();
    }
  });
});

describe('two Microsoft accounts (add-microsoft-outlook-mail)', () => {
  const PERSONAL = microsoftAccountKey(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com');
  const WORK = microsoftAccountKey('11111111-1111-1111-1111-111111111111', 'me@contoso.com');
  function outlook(db: Db) {
    const personal = activateOutlookMail(db, PERSONAL, 'me@outlook.com', 0);
    const work = activateOutlookMail(db, WORK, 'me@contoso.com', 0);
    ingest(db, 'outlook-mail', personal.id, ['p1', 'p2']);
    ingest(db, 'outlook-mail', work.id, ['w1']);
    return { personal, work };
  }
  const messagesOf = (db: Db, accountId: string): number =>
    (db.prepare('SELECT count(*) n FROM outlook_mail_messages WHERE account_id=?').get(accountId) as { n: number }).n;

  it('delete of me@contoso.com removes only its records and releases only its key', async () => {
    const db = open(':memory:');
    try {
      const { personal, work } = outlook(db);
      const before = getSourceConnection(db, personal.id);
      const p = ports(db);
      expect(await disconnectSource(db, 'outlook-mail', 'delete', p, work.id)).toEqual({ cleanup: 'complete' });
      expect(messagesOf(db, work.id)).toBe(0);
      expect(messagesOf(db, personal.id)).toBe(2);
      expect(getSourceConnection(db, personal.id)).toEqual(before);
      expect(getSourceConnection(db, work.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(p.scopes).toEqual([['outlook-mail', { accountIds: [work.id], allAccounts: false, accountKeys: [WORK] }]]);
      expect(p.quiesce).toHaveBeenCalledWith('outlook-mail', work.id);
      expect(p.quiesce).not.toHaveBeenCalledWith('outlook-mail', personal.id);
    } finally {
      db.close();
    }
  });

  it("a pending Disconnect fences only its own account's activation and replays at boot", async () => {
    const db = open(':memory:');
    try {
      const { personal, work } = outlook(db);
      expect(
        await disconnectSource(db, 'outlook-mail', 'delete', ports(db, { cleanupFiles: 1 }), work.id),
      ).toMatchObject({ cleanup: 'pending' });
      expect(() => activateOutlookMail(db, WORK, 'me@contoso.com', 0)).toThrow('disconnect-pending');
      expect(() => activateOutlookMail(db, PERSONAL, 'me@outlook.com', 0)).not.toThrow();
      // A Microsoft account Brief does not hold yet can still be added.
      expect(() =>
        activateOutlookMail(db, microsoftAccountKey(MICROSOFT_CONSUMER_TENANT, 'new@outlook.com'), 'new', 0),
      ).not.toThrow();
      const replay = ports(db);
      expect((await replaySourceRetention(db, replay))['outlook-mail']).toEqual({ cleanup: 'complete' });
      // Its release already ran; the replay finishes the deletion of that account alone.
      expect(replay.release).not.toHaveBeenCalled();
      expect(replay.cleanupFiles).toHaveBeenCalledOnce();
      expect(replay.cleanupFiles).toHaveBeenCalledWith('outlook-mail', work.id);
      expect(retentionOperations(db)).toEqual([]);
      expect(messagesOf(db, personal.id)).toBe(2);
      expect(getSourceConnection(db, personal.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });

  it('rejects an account Brief does not hold, disabling nothing', async () => {
    const db = open(':memory:');
    try {
      const { personal, work } = outlook(db);
      await expect(disconnectSource(db, 'outlook-mail', 'delete', ports(db), 'no-such-account')).rejects.toThrow(
        'unknown-account',
      );
      expect(getSourceConnection(db, personal.id).enabled).toBe(1);
      expect(getSourceConnection(db, work.id).enabled).toBe(1);
      expect(retentionOperations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('release recovery', () => {
  for (const stage of ['quiesce', 'release', 'deleteRecords', 'cleanupFiles', 'settle'] as const) {
    it(`contains ${stage} failure and resumes the original operation`, async () => {
      const db = open(':memory:');
      try {
        const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
        ingest(db, 'imessage', a.id, ['m1']);
        const p = ports(db, { [stage]: 1 });
        if (stage === 'settle') p.settle = vi.fn().mockRejectedValueOnce(new Error('private/path'));
        expect(await disconnectSource(db, 'imessage', 'delete', p)).toMatchObject({ cleanup: 'pending' });
        const op = retentionOperations(db)[0]!;
        expect(op.errorCode).not.toContain('private');
        const retry = ports(db);
        retry.settle = vi.fn(async () => {});
        expect(await retrySourceRetention(db, op.operationId, retry)).toEqual({ cleanup: 'complete' });
        expect(retentionOperations(db)).toEqual([]);
        expect(count(db, 'imessage_messages')).toBe(0);
        expect(retry.settle).toHaveBeenCalledWith('imessage', a.id);
      } finally {
        db.close();
      }
    });
  }
  it('finishes a deletion a memory-era build left at delete with memory-cleanup-pending (park-hindsight-memory P4)', async () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', a.id, ['m1']);
      acceptSourceRetention(db, ['imessage'], 'delete');
      // That build deleted the records, then waited on its memory cleanup.
      removeSourceRecords(db, 'imessage', a.id);
      finishSourceAccountDeletion(db, 'imessage', a.id);
      db.prepare("UPDATE source_retention_operations SET stage='delete',error_code='memory-cleanup-pending'").run();
      expect(retentionOperations(db)[0]).toMatchObject({ stage: 'delete', errorCode: 'memory-cleanup-pending' });
      const p = ports(db);
      expect(await replaySourceRetention(db, p)).toMatchObject({ imessage: { cleanup: 'complete' } });
      expect(retentionOperations(db)).toEqual([]);
      expect(p.deleteRecords).not.toHaveBeenCalled();
      expect(count(db, 'imessage_messages')).toBe(0);
    } finally {
      db.close();
    }
  });
  it('replays failed keep without deleting records and continues unrelated cleanup', async () => {
    const db = open(':memory:');
    try {
      const g = activateGmail(db, 'me@example.test', 0);
      const i = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'gmail', g.id, ['g1']);
      ingest(db, 'imessage', i.id, ['m1']);
      expect(await disconnectSource(db, 'gmail', 'keep', ports(db, { release: 1 }))).toMatchObject({
        cleanup: 'pending',
      });
      acceptSourceRetention(db, ['imessage'], 'delete');
      const p = ports(db);
      p.release = vi.fn(async (source) => {
        if (source === 'gmail') throw new Error('EACCES private/path');
      });
      const result = await replaySourceRetention(db, p);
      expect(result.gmail.cleanup).toBe('pending');
      expect(result.imessage.cleanup).toBe('complete');
      expect(count(db, 'gmail_messages')).toBe(1);
      expect(count(db, 'imessage_messages')).toBe(0);
      const final = ports(db);
      await replaySourceRetention(db, final);
      expect(final.deleteRecords).not.toHaveBeenCalled();
      expect(final.cleanupFiles).not.toHaveBeenCalled();
      expect(count(db, 'gmail_messages')).toBe(1);
    } finally {
      db.close();
    }
  });
  it('settles waiting purges right after a successful release, never after a failed one (erase-helper-cached-records)', async () => {
    const db = open(':memory:');
    try {
      const g = activateGmail(db, 'me@example.test', 0);
      ingest(db, 'gmail', g.id, ['g1']);
      const failing = ports(db, { release: 1 });
      const settledAfterFailure: string[][] = [];
      failing.afterRelease = vi.fn(async (_source, scope) => {
        settledAfterFailure.push([...scope.accountIds]);
      });
      expect(await disconnectSource(db, 'gmail', 'keep', failing)).toMatchObject({ cleanup: 'pending' });
      expect(failing.afterRelease).not.toHaveBeenCalled();
      const p = ports(db);
      const order: string[] = [];
      p.release = vi.fn(async () => {
        order.push('release');
      });
      p.afterRelease = vi.fn(async (source, scope) => {
        order.push(`afterRelease:${source}:${scope.accountIds.join(',')}`);
      });
      expect((await replaySourceRetention(db, p)).gmail.cleanup).toBe('complete');
      expect(order).toEqual(['release', `afterRelease:gmail:${g.id}`]);
      // A failing settle never fails the Disconnect: the purge says what remains.
      const q = ports(db);
      q.afterRelease = vi.fn(async () => {
        throw new Error('settle-failed');
      });
      expect(await disconnectSource(db, 'gmail', 'keep', q)).toMatchObject({ cleanup: 'complete' });
    } finally {
      db.close();
    }
  });
  it('joins simultaneous retries, including a source with no accounts', async () => {
    const db = open(':memory:');
    try {
      const id = acceptSourceRetention(db, ['gmail'], 'keep');
      let release!: () => void;
      const p = ports(db);
      p.release = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const first = retrySourceRetention(db, id, p),
        second = retrySourceRetention(db, id, p);
      expect(first).toBe(second);
      await vi.waitFor(() => expect(p.release).toHaveBeenCalledOnce());
      release();
      await expect(first).resolves.toEqual({ cleanup: 'complete' });
      await expect(retrySourceRetention(db, id, p)).resolves.toEqual({
        cleanup: 'complete',
        error: 'operation-unavailable',
      });
      expect(p.release).toHaveBeenCalledOnce();
    } finally {
      db.close();
    }
  });
});

// complete-uat-ws10-navigation-recovery D7: a saved launch location that names a deleted account is replaced with
// Priorities, so no identifier from the account stays behind; Keep leaves it (the launch check decides availability).
describe('the launch location', () => {
  const saved = (db: Db): string | undefined =>
    (db.prepare('SELECT href FROM app_launch_location').get() as { href: string } | undefined)?.href;
  it('Delete clears a saved location naming the account in the fencing transaction, and Keep leaves it', async () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', a.id, ['m1']);
      const record = (db.prepare('SELECT record_id FROM imessage_messages LIMIT 1').get() as { record_id: string })
        .record_id;
      const href = `/inbox?record=${encodeURIComponent(record)}`;
      setLaunchLocation(db, href, 1);
      await disconnectSource(db, 'imessage', 'keep', ports(db));
      expect(saved(db)).toBe(href);
      let seen: string | undefined;
      const p = ports(db);
      p.quiesce = vi.fn(async () => {
        // Cleared before acquisition stops and before any record is removed.
        seen = saved(db);
      });
      await deleteRetainedSourceData(db, 'imessage', p);
      expect(seen).toBe('/');
      expect(saved(db)).toBe('/');
    } finally {
      db.close();
    }
  });
  it('a Disconnect of every account of a source clears it too', async () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', a.id, ['m1']);
      setLaunchLocation(db, `/chat/conversation/${encodeURIComponent(a.id)}/chat-1`, 1);
      await disconnectSource(db, 'imessage', 'delete', ports(db));
      expect(saved(db)).toBe('/');
    } finally {
      db.close();
    }
  });
});

// Value: protects=Disconnect releases the account's browser session after its sources stop, in both retention modes,
// and never while another source of that account still imports; fails_when=a Drive-only Disconnect drops the Google
// session, or Keep leaves it bound; why_new=add-browser-session-sources task 3.7; seam=RetentionPorts.releaseBrowserSession
describe('browser session release at Disconnect', () => {
  for (const mode of ['keep', 'delete'] as const)
    it(`releases the browser account after the release stage (${mode})`, async () => {
      const db = open(':memory:');
      try {
        const account = activateGmail(db, 'ada@example.com', 0);
        ingest(db, 'gmail', account.id, ['g1']);
        const p = ports(db);
        const released: string[] = [];
        p.releaseBrowserSession = async (key) => {
          released.push(`${key.provider}:${key.accountKey}`);
          expect(p.calls).toContain('release');
        };
        expect(await disconnectSource(db, 'gmail', mode, p)).toEqual({ cleanup: 'complete' });
        expect(released).toEqual(['google:ada@example.com']);
        expect(count(db, 'gmail_messages')).toBe(mode === 'keep' ? 1 : 0);
      } finally {
        db.close();
      }
    });

  it('keeps the browser account while another source of that Google account is enabled', async () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'ada@example.com', 0);
      activateGoogleDrive(db, 'ada@example.com');
      const p = ports(db);
      const released: string[] = [];
      p.releaseBrowserSession = async (key) => void released.push(key.accountKey);
      expect(await disconnectSource(db, 'google-drive', 'keep', p)).toEqual({ cleanup: 'complete' });
      expect(released).toEqual([]);
    } finally {
      db.close();
    }
  });
});
