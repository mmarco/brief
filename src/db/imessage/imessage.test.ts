import { describe, it, expect } from 'vitest';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { imessageRepository, imessageAttachments, imessageChatTips, imessageChatReactionTips } from './imessage';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SourceEnvelope, SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'imessage',
  repository: () => imessageRepository,
  payload: (key) => fixturePayload(key, 'imessage'),
});

type Payload = SourcePayloads['imessage'];
function base(key: string, over: Partial<Payload> = {}): Payload {
  const p = fixturePayload(key, 'imessage') as Payload;
  return {
    ...p,
    chatKey: 'iMessage;+;group',
    chat: {
      rowId: 3,
      identifier: 'group',
      name: 'Family',
      isGroup: true,
      service: 'iMessage',
      members: ['+14155551234', 'bob@example.com', '+15085551234'].map((v) => ({
        handle: v,
        kind: v.includes('@') ? ('email' as const) : ('phone' as const),
        value: v,
      })),
    },
    ...over,
  };
}
function setup(): {
  db: Db;
  account: string;
  ingest: SourceIngestion;
  send(mutations: SourceEnvelope extends infer E ? (E extends { mutations: infer M } ? M : never) : never): void;
} {
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'imessage', 'fixture:imsg-stub').id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'imessage-v1');
  const ingest = new SourceIngestion(
    db,
    { imessage: imessageRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  return {
    db,
    account,
    ingest,
    send(mutations) {
      ingest.accept(
        {
          contractVersion: 1,
          source: 'imessage',
          accountId: account,
          streamId: 'imessage-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: `b${sequence}`,
          sequence,
          checkpoint: sequence,
          type: 'batch',
          terminal: false,
          mutations,
        } as SourceEnvelope,
        'available',
      );
      sequence++;
    },
  };
}
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

describe('iMessage repository', () => {
  it('stores members once per chat, round-trips the payload and removes a chat with its last message', () => {
    const t = setup();
    try {
      const messages = ['m1', 'm2', 'm3', 'm4', 'm5'].map((k) => base(k));
      t.send(messages.map((payload) => ({ type: 'upsert', payload })));
      expect(count(t.db, 'SELECT count(*) n FROM imessage_chat_members')).toBe(3);
      const record = readSourceRecords(t.db, t.account, ['m1']).get('m1')!;
      expect(imessageRepository.readStored(t.db, record)?.payload).toEqual(messages[0]);
      purgeKeys(t.db, t.account, ['m1', 'm2', 'm3', 'm4']);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_chats')).toBe(1);
      purgeKeys(t.db, t.account, ['m5']);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_chats')).toBe(0);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_chat_members')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('revises on a reaction change, not on an identical replay, and never writes Contacts', () => {
    const t = setup();
    try {
      const reaction = {
        rowId: 9,
        type: 'love',
        emoji: '❤️',
        sender: { handle: 'bob@example.com', kind: 'email' as const, value: 'bob@example.com' },
        direction: 'incoming' as const,
        createdAt: 200,
      };
      t.send([{ type: 'upsert', payload: base('a') }]);
      t.send([{ type: 'upsert', payload: base('a') }]);
      expect(readSourceRecords(t.db, t.account, ['a']).get('a')!.revision).toBe(1);
      t.send([{ type: 'upsert', payload: base('a', { reactions: [reaction] }) }]);
      expect(readSourceRecords(t.db, t.account, ['a']).get('a')!.revision).toBe(2);
      t.send([{ type: 'upsert', payload: base('a', { reactions: [] }) }]);
      expect(readSourceRecords(t.db, t.account, ['a']).get('a')!.revision).toBe(3);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_reactions')).toBe(0);
      expect(count(t.db, 'SELECT count(*) n FROM contacts')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('stores sender and recipient roles per message; a recipient change revises it and a removal drops them', () => {
    const t = setup();
    try {
      const me = {
        role: 'sender' as const,
        self: true,
        handle: { handle: 'me@icloud.com', kind: 'email' as const, value: 'me@icloud.com' },
      };
      const to = (value: string) => ({
        role: 'to' as const,
        self: false,
        handle: { handle: value, kind: 'phone' as const, value },
      });
      const sent = base('s', { direction: 'outgoing', participants: [me, to('+14155551234'), to('+15085551234')] });
      t.send([{ type: 'upsert', payload: sent }]);
      const roles = () =>
        t.db.prepare('SELECT role, is_self, value FROM imessage_message_participants ORDER BY ordinal').all();
      expect(roles()).toEqual([
        { role: 'sender', is_self: 1, value: 'me@icloud.com' },
        { role: 'to', is_self: 0, value: '+14155551234' },
        { role: 'to', is_self: 0, value: '+15085551234' },
      ]);
      const record = readSourceRecords(t.db, t.account, ['s']).get('s')!;
      expect(imessageRepository.readStored(t.db, record)?.payload).toEqual(sent);
      // Someone left the group before a re-read inside the catch-up overlap.
      t.send([{ type: 'upsert', payload: { ...sent, participants: [me, to('+14155551234')] } }]);
      expect(readSourceRecords(t.db, t.account, ['s']).get('s')!.revision).toBe(2);
      expect(roles()).toHaveLength(2);
      purgeKeys(t.db, t.account, ['s']);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_message_participants')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('keeps one record per store when two stores report the same GUID, and updating one leaves the other', () => {
    const db = open(':memory:');
    try {
      const ingest = new SourceIngestion(
        db,
        { imessage: imessageRepository },
        { limits: { records: 100, bytes: 1_000_000 } },
      );
      const feed = (storeKey: string) => {
        const account = ensureSourceAccount(db, 'imessage', storeKey).id;
        setSourceEnabled(db, account, true);
        const op = beginSourceOperation(db, account, 'imessage-v1');
        let sequence = 0;
        return {
          account,
          send: (payload: Payload) =>
            ingest.accept(
              {
                contractVersion: 1,
                source: 'imessage',
                accountId: account,
                streamId: 'imessage-v1',
                ingestionOperationId: op.ingestion_operation_id!,
                generation: op.generation,
                batchId: `b${sequence}`,
                sequence: sequence++,
                checkpoint: sequence,
                type: 'batch',
                terminal: false,
                mutations: [{ type: 'upsert', payload }],
              } as SourceEnvelope,
              'available',
            ),
        };
      };
      const fixture = feed('fixture:imsg-stub');
      fixture.send(base('SHARED-GUID'));
      const real = feed('messages-store:/Users/test/Library/Messages/chat.db');
      real.send(base('SHARED-GUID'));
      const a = readSourceRecords(db, fixture.account, ['SHARED-GUID']).get('SHARED-GUID')!;
      const b = readSourceRecords(db, real.account, ['SHARED-GUID']).get('SHARED-GUID')!;
      expect(a.id).not.toBe(b.id);
      expect(count(db, "SELECT count(*) n FROM imessage_messages WHERE guid='SHARED-GUID'")).toBe(2);
      real.send(base('SHARED-GUID', { body: 'edited in the other store' }));
      expect(readSourceRecords(db, real.account, ['SHARED-GUID']).get('SHARED-GUID')!.revision).toBe(2);
      expect(readSourceRecords(db, fixture.account, ['SHARED-GUID']).get('SHARED-GUID')).toEqual(a);
      expect(imessageRepository.readStored(db, a)?.payload).toEqual(base('SHARED-GUID'));
    } finally {
      db.close();
    }
  });

  it('rolls back a message whose child write fails and replays it once without duplicates', () => {
    const t = setup();
    try {
      const reaction = {
        rowId: 9,
        type: 'like',
        emoji: '👍',
        sender: null,
        direction: 'outgoing' as const,
        createdAt: 200,
      };
      const attachment = {
        key: 'path:1',
        filename: 'a.jpg',
        transferName: 'a.jpg',
        uti: null,
        mimeType: 'image/jpeg',
        size: 3,
        sticker: false,
        originalPath: '/x/a.jpg',
        missing: false,
      };
      t.send([{ type: 'upsert', payload: base('a') }]);
      t.db.exec(
        "CREATE TEMP TRIGGER fail_reaction BEFORE INSERT ON imessage_reactions BEGIN SELECT RAISE(ABORT,'reaction-failure'); END",
      );
      const changed = base('a', { body: 'changed', reactions: [reaction], attachments: [attachment] });
      expect(() => t.send([{ type: 'upsert', payload: changed }])).toThrow('reaction-failure');
      const record = readSourceRecords(t.db, t.account, ['a']).get('a')!;
      expect(record.revision).toBe(1);
      expect(imessageRepository.readStored(t.db, record)?.payload.body).toBe('Hello world');
      expect(imessageAttachments(t.db, record.id)).toEqual([]);
      t.db.exec('DROP TRIGGER fail_reaction');
      t.send([{ type: 'upsert', payload: changed }]);
      t.send([{ type: 'upsert', payload: changed }]);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_reactions')).toBe(1);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_attachments')).toBe(1);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_chat_members')).toBe(3);
    } finally {
      t.db.close();
    }
  });

  it('keeps same-named attachments distinct, keeps a copy when the original disappears, and journals removal', () => {
    const t = setup();
    try {
      const a = {
        key: 'path:1',
        filename: '~/A/IMG.heic',
        transferName: 'IMG.heic',
        uti: 'public.heic',
        mimeType: 'image/heic',
        size: 10,
        sticker: false,
        originalPath: '/A/IMG.heic',
        missing: false,
      };
      const b = { ...a, key: 'path:2', filename: '~/B/IMG.heic', originalPath: '/B/IMG.heic', missing: true };
      t.send([{ type: 'upsert', payload: base('a', { attachments: [a, b] }) }]);
      const record = readSourceRecords(t.db, t.account, ['a']).get('a')!;
      const rows = imessageAttachments(t.db, record.id);
      expect(new Set(rows.map((r) => r.id)).size).toBe(2);
      const state = (id: string) =>
        t.db.prepare('SELECT state,error_code FROM imessage_attachment_copies WHERE attachment_id=?').get(id);
      expect(state(rows[0]!.id)).toEqual({ state: 'pending', error_code: null });
      expect(state(rows[1]!.id)).toEqual({ state: 'unavailable', error_code: 'source-file-unavailable' });
      t.db
        .prepare(
          "UPDATE imessage_attachment_copies SET state='copied',phase='ready',relative_path='acct/copy' WHERE attachment_id=?",
        )
        .run(rows[0]!.id);
      // Messages offloads A and brings B back: A's copy survives, B becomes eligible.
      t.send([
        {
          type: 'upsert',
          payload: base('a', {
            attachments: [
              { ...a, missing: true },
              { ...b, missing: false },
            ],
          }),
        },
      ]);
      expect(state(rows[0]!.id)).toEqual({ state: 'copied', error_code: null });
      expect(state(rows[1]!.id)).toEqual({ state: 'pending', error_code: null });
      purgeKeys(t.db, t.account, ['a']);
      expect(t.db.prepare('SELECT relative_path FROM imessage_file_cleanup').all()).toEqual([
        { relative_path: 'acct/copy' },
      ]);
      expect(count(t.db, 'SELECT count(*) n FROM imessage_attachment_copies')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('reads per-chat tips from committed rows only', () => {
    const t = setup();
    try {
      t.send([
        { type: 'upsert', payload: base('a', { timestamp: 100 }) },
        { type: 'upsert', payload: base('b', { timestamp: 300 }) },
        {
          type: 'upsert',
          payload: base('c', {
            timestamp: 50,
            chatKey: 'other',
            chat: { rowId: 4, identifier: 'x', name: '', isGroup: false, service: 'SMS', members: [] },
          }),
        },
      ]);
      expect([...imessageChatTips(t.db, t.account, ['iMessage;+;group', 'other', 'none'])]).toEqual([
        ['iMessage;+;group', 300],
        ['other', 50],
      ]);
    } finally {
      t.db.close();
    }
  });

  it('reads the newest stored reaction per chat, for this account only, in one plan driven from reactions', () => {
    const t = setup();
    try {
      const reaction = (rowId: number, createdAt: number): Payload['reactions'][number] => ({
        rowId,
        type: 'love',
        emoji: '❤️',
        sender: null,
        direction: 'outgoing',
        createdAt,
      });
      t.send([
        { type: 'upsert', payload: base('a', { timestamp: 100, reactions: [reaction(1, 500), reaction(2, 700)] }) },
        { type: 'upsert', payload: base('b', { timestamp: 300, reactions: [reaction(3, 400)] }) },
        {
          type: 'upsert',
          payload: base('c', {
            timestamp: 50,
            chatKey: 'other',
            chat: { rowId: 4, identifier: 'x', name: '', isGroup: false, service: 'SMS', members: [] },
          }),
        },
      ]);
      expect([...imessageChatReactionTips(t.db, t.account)]).toEqual([['iMessage;+;group', 700]]);
      expect(imessageChatReactionTips(t.db, 'another-account').size).toBe(0);
      const plan = (
        t.db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT m.chat_guid guid, max(r.created_at) at FROM imessage_reactions r
             CROSS JOIN imessage_messages m ON m.record_id=r.record_id
             WHERE m.account_id=? GROUP BY m.chat_guid`,
          )
          .all(t.account) as { detail: string }[]
      ).map((r) => r.detail);
      expect(plan.find((d) => d.startsWith('SCAN'))).toMatch(/^SCAN r\b/);
      expect(plan.some((d) => /SEARCH m USING INDEX sqlite_autoindex_imessage_messages_1/.test(d))).toBe(true);
    } finally {
      t.db.close();
    }
  });
});

/**
 * Local purge (retain-deleted-source-records): a source's deletion now retains its record, so the repository's own
 * removal and collection run only through `remove`.
 */
function purgeKeys(db: Db, account: string, nativeKeys: readonly string[]): void {
  db.transaction(() => {
    for (const key of nativeKeys) imessageRepository.remove(db, readSourceRecords(db, account, [key]).get(key)!);
  })();
}
