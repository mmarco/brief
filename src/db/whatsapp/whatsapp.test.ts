import { describe, expect, it } from 'vitest';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import {
  initialDownload,
  archiveWhatsappReplays,
  whatsappAttachments,
  whatsappRecordStates,
  whatsappRepository,
  whatsappStoredPayload,
  WHATSAPP_MEDIA_EXPIRED,
  WHATSAPP_MEDIA_OVER_LIMIT,
} from './whatsapp';
import { deletedWhatsappPayload } from '../../connectors/whatsapp/source-mapper';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { getCurrentSourceVersion, readSourceVersion } from '../source/sourceVersions';
import { getSourceLifecycle } from '../source/sourceLifecycle';
import { documentText } from '../rag/indexer';
import type { SourceEnvelope, SourceMutation, SourcePayloads, WhatsappParty } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'whatsapp',
  repository: () => whatsappRepository,
  payload: (key) => fixturePayload(key, 'whatsapp'),
  nativeKey: (key) => JSON.stringify(['14155552671@s.whatsapp.net', key]),
});

type Payload = SourcePayloads['whatsapp'];
const GROUP = '120363000000000001@g.us';
const p = (value: string, name: string | null = null): WhatsappParty => ({
  jid: `${value.slice(1)}@s.whatsapp.net`,
  kind: 'phone',
  value,
  name,
});
const ME = p('+14155552699');
const ANA = p('+14155552671', 'Ana');
const BEN = p('+14155552672', 'Ben');
function msg(id: string, over: Partial<Payload> = {}): Payload {
  const base = fixturePayload(id, 'whatsapp') as Payload;
  return {
    ...base,
    nativeKey: JSON.stringify([GROUP, id]),
    chatKey: GROUP,
    messageId: id,
    chat: { kind: 'group', name: 'Family', members: [ANA, BEN] },
    participants: [
      { role: 'sender', self: false, party: ANA },
      { role: 'to', self: true, party: ME },
      { role: 'to', self: false, party: BEN },
    ],
    ...over,
  };
}
function setup() {
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+14155552699').id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'whatsapp-v1');
  const ingest = new SourceIngestion(
    db,
    { whatsapp: whatsappRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  const send = (mutations: SourceMutation[]): void => {
    ingest.accept(
      {
        contractVersion: 1,
        source: 'whatsapp',
        accountId: account,
        streamId: 'whatsapp-v1',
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
  };
  const record = (id: string) =>
    readSourceRecords(db, account, [JSON.stringify([GROUP, id])]).get(JSON.stringify([GROUP, id]))!;
  return { db, account, send, record };
}
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const photo = {
  key: 'media',
  mediaType: 'image',
  mimeType: 'image/jpeg',
  filename: null,
  size: 2048,
  caption: 'beach',
  downloadable: true,
  unavailableAt: null,
};

describe('WhatsApp repository', () => {
  it('archives only corroborated direct replays, retains typed rows and refuses count drift', () => {
    const t = setup();
    try {
      const lid = '12345678901@lid';
      const pair = (id: string, delta: number) => {
        const original = fixturePayload(id, 'whatsapp') as Payload;
        const copy = {
          ...original,
          chatKey: lid,
          nativeKey: JSON.stringify([lid, id]),
          timestamp: original.timestamp! + delta,
        };
        t.send([original, copy].map((payload) => ({ type: 'upsert', payload })));
        return original.nativeKey;
      };
      const first = pair('0123456789abcdef01', 0);
      const chosen = pair('0123456789abcdef02', 1000);
      t.db
        .prepare(
          'INSERT INTO record_read_state(record_id,read,updated_at,choice_revision) SELECT id,1,1,1 FROM source_records WHERE native_key=?',
        )
        .run(chosen);
      pair('0123456789abcdef03', 5000);
      const fuller = pair('0123456789abcdef04', 0);
      pair('0123456789abcdef05', 0);
      const edited = pair('0123456789abcdef06', 0);
      t.db
        .prepare(
          "UPDATE whatsapp_messages SET edited_at=timestamp+1000 WHERE message_id='0123456789abcdef06' AND chat_jid LIKE '%@s.whatsapp.net'",
        )
        .run();
      t.db
        .prepare(
          "UPDATE whatsapp_messages SET body=CASE WHEN chat_jid LIKE '%@lid' THEN 'caption' ELSE 'full caption' END WHERE message_id='0123456789abcdef04'",
        )
        .run();
      t.db
        .prepare(
          "UPDATE whatsapp_messages SET body=CASE WHEN chat_jid LIKE '%@lid' THEN 'first' ELSE 'second' END WHERE message_id='0123456789abcdef05'",
        )
        .run();
      expect(() => archiveWhatsappReplays(t.db, t.account, 5)).toThrow(/count/);
      expect(count(t.db, "SELECT count(*) n FROM source_records WHERE state='live'")).toBe(12);
      expect(archiveWhatsappReplays(t.db, t.account, 4)).toBe(4);
      expect(archiveWhatsappReplays(t.db, t.account, 0)).toBe(0);
      expect(count(t.db, "SELECT count(*) n FROM source_records WHERE state='live'")).toBe(8);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages')).toBe(12);
      expect(whatsappRecordStates(t.db, t.account, [edited]).get(edited)?.deleted).toBe(false);
      expect(whatsappRecordStates(t.db, t.account, [fuller]).get(fuller)?.deleted).toBe(false);
      expect(whatsappRecordStates(t.db, t.account, [first]).get(first)?.deleted).toBe(true);
      expect(whatsappRecordStates(t.db, t.account, [chosen]).get(chosen)?.deleted).toBe(false);
      expect(archiveWhatsappReplays(t.db, t.account, 4, true)).toBe(4);
      expect(count(t.db, "SELECT count(*) n FROM source_records WHERE state='live'")).toBe(12);
    } finally {
      t.db.close();
    }
  });

  it('round-trips a group chat message, stores members once and collects the chat with its last purged message', () => {
    const t = setup();
    try {
      const messages = ['m1', 'm2'].map((id) =>
        msg(id, {
          reactions: [{ emoji: '👍', self: false, sender: BEN, createdAt: 5 }],
          attachments: [photo],
          body: 'beach',
        }),
      );
      t.send(messages.map((payload) => ({ type: 'upsert', payload })));
      expect(whatsappRepository.readStored(t.db, t.record('m1'))?.payload).toEqual(messages[0]);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chat_members')).toBe(2);
      expect(count(t.db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='pending'")).toBe(2);
      // A source deletion retains its message, so the chat stays (retain-deleted-source-records).
      t.send([{ type: 'delete', nativeKey: messages[0]!.nativeKey }]);
      t.send([{ type: 'delete', nativeKey: messages[1]!.nativeKey }]);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chats')).toBe(1);
      // Local purge removes the messages, and the chat with the last of them.
      const records = messages.map((m) => readSourceRecords(t.db, t.account, [m.nativeKey]).get(m.nativeKey)!);
      t.db.transaction(() => {
        whatsappRepository.remove(t.db, records[0]!);
        expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chats')).toBe(1);
        whatsappRepository.remove(t.db, records[1]!);
      })();
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chats')).toBe(0);
      expect(count(t.db, 'SELECT count(*) n FROM contacts')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('revises on a reaction added then removed, not on a replay', () => {
    const t = setup();
    try {
      t.send([{ type: 'upsert', payload: msg('a') }]);
      t.send([{ type: 'upsert', payload: msg('a') }]);
      expect(t.record('a').revision).toBe(1);
      t.send([
        { type: 'upsert', payload: msg('a', { reactions: [{ emoji: '❤️', self: false, sender: BEN, createdAt: 9 }] }) },
      ]);
      expect(t.record('a').revision).toBe(2);
      t.send([{ type: 'upsert', payload: msg('a') }]);
      expect(t.record('a').revision).toBe(3);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_reactions')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  // Value: protects=a link-only revision leaves media state alone (final review Minor 4); fails_when=the album reread
  // queues expired or failed media again in the background; seam=repository write
  it('a link-only revision keeps an unavailable download unavailable', () => {
    const t = setup();
    try {
      const before = msg('a', { attachments: [photo] });
      t.send([{ type: 'upsert', payload: before }]);
      const [file] = whatsappAttachments(t.db, t.record('a').id);
      t.db
        .prepare("UPDATE whatsapp_attachment_downloads SET state='unavailable',error_code=? WHERE attachment_id=?")
        .run(WHATSAPP_MEDIA_EXPIRED, file!.id);
      t.send([{ type: 'upsert', payload: { ...before, album: { key: '3A00000000000000AAAA' } } }]);
      expect(t.record('a').revision).toBe(2);
      expect(
        t.db.prepare('SELECT state,error_code FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(file!.id),
      ).toEqual({ state: 'unavailable', error_code: WHATSAPP_MEDIA_EXPIRED });
    } finally {
      t.db.close();
    }
  });

  it('a reread that adds the key creates a new revision and changes no other field', () => {
    const t = setup();
    try {
      const before = msg('a', { attachments: [photo], body: 'beach' });
      t.send([{ type: 'upsert', payload: before }]);
      t.send([{ type: 'upsert', payload: before }]);
      expect(t.record('a').revision).toBe(1);
      const after = { ...before, album: { key: '3A00000000000000AAAA' }, hdOf: { key: '3A00000000000000BBB1' } };
      t.send([{ type: 'upsert', payload: after }]);
      expect(t.record('a').revision).toBe(2);
      expect(whatsappRepository.readStored(t.db, t.record('a'))?.payload).toEqual(after);
      const {
        album: _album,
        hdOf: _hdOf,
        ...rest
      } = whatsappRepository.readStored(t.db, t.record('a'))!.payload as Payload;
      expect(rest).toEqual(before);
      expect(t.db.prepare('SELECT album_key,hd_of_key FROM whatsapp_messages').get()).toEqual({
        album_key: '3A00000000000000AAAA',
        hd_of_key: '3A00000000000000BBB1',
      });
      // The same link again is a replay; downloads are not queued again.
      t.send([{ type: 'upsert', payload: after }]);
      expect(t.record('a').revision).toBe(2);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_attachment_downloads')).toBe(1);
      // A message without a link round-trips without the fields.
      t.send([{ type: 'upsert', payload: msg('b') }]);
      expect(whatsappRepository.readStored(t.db, t.record('b'))?.payload).toEqual(msg('b'));
      // A link that WhatsApp no longer gives is cleared, as a new revision.
      t.send([{ type: 'upsert', payload: before }]);
      expect(t.record('a').revision).toBe(3);
      expect(whatsappRepository.readStored(t.db, t.record('a'))?.payload).toEqual(before);
      expect(t.db.prepare("SELECT album_key,hd_of_key FROM whatsapp_messages WHERE message_id='a'").get()).toEqual({
        album_key: null,
        hd_of_key: null,
      });
    } finally {
      t.db.close();
    }
  });

  it('a deleted message keeps its row, parties and downloaded copies, loses its text, and cancels pending media', () => {
    const t = setup();
    try {
      const pending = { ...photo, key: 'second', caption: null };
      const original = msg('d', { body: 'secret plan', attachments: [photo, pending] });
      t.send([{ type: 'upsert', payload: original }]);
      const [held, queued] = whatsappAttachments(t.db, t.record('d').id);
      t.db
        .prepare(
          "UPDATE whatsapp_attachment_downloads SET state='downloaded',relative_path='acct/x.jpg',digest='d',byte_count=1 WHERE attachment_id=?",
        )
        .run(held!.id);
      t.send([{ type: 'upsert', payload: deletedWhatsappPayload(original, { at: 50, reason: 'sender-deleted' }) }]);
      const stored = whatsappRepository.readStored(t.db, t.record('d'))!.payload as Payload;
      expect(stored).toMatchObject({
        body: '',
        attachments: [],
        reactions: [],
        deleted: { at: 50, reason: 'sender-deleted' },
      });
      expect(stored.participants).toHaveLength(3);
      // retain-deleted-source-records: the downloaded copy stays owned (its row, download and file are kept, nothing
      // is queued for cleanup); media not yet downloaded is cancelled rather than acquired after the deletion.
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_file_cleanup')).toBe(0);
      expect(whatsappAttachments(t.db, t.record('d').id).map((a) => a.id)).toEqual([held!.id]);
      expect(
        t.db
          .prepare('SELECT state,relative_path FROM whatsapp_attachment_downloads WHERE attachment_id=?')
          .get(held!.id),
      ).toEqual({ state: 'downloaded', relative_path: 'acct/x.jpg' });
      expect(
        count(t.db, `SELECT count(*) n FROM whatsapp_attachment_downloads WHERE attachment_id='${queued!.id}'`),
      ).toBe(0);
      const read = readRetrievalSource(t.db, t.record('d'))!;
      expect(JSON.stringify(read)).not.toContain('secret');
      expect(read.metadata).toMatchObject({ source: 'whatsapp', deleted: true });
      // The search document keeps the chat and parties, never the text.
      expect(documentText(read)).toContain('Family');
      expect(documentText(read)).not.toContain('secret');
      expect(whatsappRecordStates(t.db, t.account, [original.nativeKey]).get(original.nativeKey)).toEqual({
        deleted: true,
        editedAt: null,
      });
      // D89: text never comes back. A late history copy is stale, never restoration: it is ignored, and the
      // retained acquired version keeps the text Brief held before the tombstone.
      t.send([{ type: 'upsert', payload: original }]);
      expect(whatsappStoredPayload(t.db, t.account, original.nativeKey)?.deleted).not.toBeNull();
      const kept = getCurrentSourceVersion(t.db, t.record('d').id)!;
      expect(readSourceVersion(t.db, kept)?.value.payload).toMatchObject({ body: 'secret plan' });
      expect(getSourceLifecycle(t.db, t.record('d').id)).toMatchObject({
        state: 'deleted-at-source',
        reason: 'sender-deleted',
        sourceDeletedAt: 50,
      });
    } finally {
      t.db.close();
    }
  });

  it('rolls back the whole message when a child write fails, and replays once', () => {
    const t = setup();
    try {
      const payload = msg('x', {
        reactions: [{ emoji: '🔥', self: false, sender: BEN, createdAt: 3 }],
        attachments: [photo],
      });
      t.db.exec(
        "CREATE TRIGGER fail_reaction BEFORE INSERT ON whatsapp_reactions BEGIN SELECT RAISE(ABORT, 'injected'); END",
      );
      expect(() => t.send([{ type: 'upsert', payload }])).toThrow('injected');
      for (const table of [
        'whatsapp_messages',
        'whatsapp_chats',
        'whatsapp_message_participants',
        'whatsapp_attachments',
        'source_records',
      ])
        expect(count(t.db, `SELECT count(*) n FROM ${table}`), table).toBe(0);
      t.db.exec('DROP TRIGGER fail_reaction');
      t.send([{ type: 'upsert', payload }]);
      t.send([{ type: 'upsert', payload }]);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_reactions')).toBe(1);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_message_participants')).toBe(3);
      expect(count(t.db, 'SELECT count(*) n FROM whatsapp_attachments')).toBe(1);
      expect(t.record('x').revision).toBe(1);
    } finally {
      t.db.close();
    }
  });

  it('starts downloads only for media WhatsApp will serve and the helper can fetch', () => {
    expect(initialDownload({ size: 1, downloadable: true, unavailableAt: null })).toEqual({
      state: 'pending',
      error_code: null,
    });
    expect(initialDownload({ size: 200 * 1024 * 1024, downloadable: true, unavailableAt: null })).toEqual({
      state: 'unavailable',
      error_code: WHATSAPP_MEDIA_OVER_LIMIT,
    });
    expect(initialDownload({ size: 1, downloadable: true, unavailableAt: 5 }).error_code).toBe(
      'whatsapp-media-expired',
    );
    expect(initialDownload({ size: 1, downloadable: false, unavailableAt: null }).error_code).toBe(
      'whatsapp-media-not-downloadable',
    );
    const t = setup();
    try {
      t.send([
        {
          type: 'upsert',
          payload: msg('big', { attachments: [{ ...photo, mediaType: 'video', size: 300 * 1024 * 1024 }] }),
        },
      ]);
      expect(t.db.prepare('SELECT state,error_code FROM whatsapp_attachment_downloads').get()).toEqual({
        state: 'unavailable',
        error_code: WHATSAPP_MEDIA_OVER_LIMIT,
      });
      expect(whatsappAttachments(t.db, t.record('big').id)).toHaveLength(1);
    } finally {
      t.db.close();
    }
  });
});
