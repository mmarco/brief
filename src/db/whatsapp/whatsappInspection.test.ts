import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { deletedWhatsappPayload } from '../../connectors/whatsapp/source-mapper';
import { open } from '../index';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { whatsappRepository } from './whatsapp';
import { activateWhatsapp, setChatCoverage } from './whatsappAccounts';
import { inspectWhatsapp, listWhatsappContent, whatsappSummaries } from './whatsappInspection';
import { setSourceEnabled } from '../source/sourceAccounts';
import type { SourcePayloads } from '../../source/contract';

/** A store of an earlier version that WhatsApp logged out (the producer went with its helper; task 17.11 drops the column). */
const markLoggedOut = (db: Database.Database, accountId: string, storeEpoch: string): void => {
  db.prepare("UPDATE whatsapp_stores SET link_state='logged-out' WHERE account_id=? AND epoch=?").run(
    accountId,
    storeEpoch,
  );
};

type Payload = SourcePayloads['whatsapp'];
const NOW = 1_790_000_000_000;
function seed() {
  const db = open(':memory:');
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: NOW - 1,
    now: NOW,
  });
  let n = 0;
  const put = (p: Payload): SourceRecord => {
    const record: SourceRecord = {
      id: `wa-${++n}`,
      account_id: account.id,
      native_key: p.nativeKey,
      kind: 'whatsapp',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    db.transaction(() => {
      putSourceRecord(db, record);
      whatsappRepository.write(db, record, { payload: p, normalized: normalizeContent(p) });
    })();
    return record;
  };
  return { db, account, put };
}
const base = (id: string, over: Partial<Payload> = {}): Payload => ({
  ...(fixturePayload(id, 'whatsapp') as Payload),
  timestamp: NOW + Number(id.replace(/\D/g, '') || 0),
  ...over,
});

describe('WhatsApp in Content', () => {
  it('summarizes one row per account with link state and older-history coverage', () => {
    const { db, account, put } = seed();
    try {
      expect(whatsappSummaries(open(':memory:'))[0]).toMatchObject({
        source: 'whatsapp',
        accountId: null,
        phase: 'not-imported',
      });
      put(
        base('m1', {
          attachments: [
            {
              key: 'media',
              mediaType: 'video',
              mimeType: 'video/mp4',
              filename: null,
              size: 500 * 1024 * 1024,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ],
        }),
      );
      setChatCoverage(db, account.id, '14155552671@s.whatsapp.net', 'pending', { oldestAt: NOW, now: NOW });
      markLoggedOut(
        db,
        account.id,
        (db.prepare('SELECT epoch e FROM whatsapp_stores WHERE account_id=?').get(account.id) as { e: string }).e,
      );
      expect(whatsappSummaries(db)).toEqual([
        expect.objectContaining({
          accountId: account.id,
          label: '+14155552699',
          count: 1,
          unavailableAttachments: 1,
          phase: 'importing',
          history: { chats: 1, reached: 0, exhausted: 0, pending: 1, unanswered: 0, failed: 0, unread: 0 },
        }),
      ]);
      setSourceEnabled(db, account.id, false);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(whatsappSummaries(db)[0]).toMatchObject({ phase: 'cleanup-pending', count: 0 });
    } finally {
      db.close();
    }
  });

  it('lists newest first and shows a deleted message without text', () => {
    const { db, account, put } = seed();
    try {
      put(base('m1', { body: 'first' }));
      put(deletedWhatsappPayload(base('m2', { body: 'gone for good' }), { at: NOW, reason: 'sender-deleted' }));
      const page = listWhatsappContent(db, { source: 'whatsapp', accountId: account.id, limit: 10 });
      expect(page.rows.map((r) => [r.preview, r.deleted, r.label, r.direction])).toEqual([
        ['', true, 'Ana', 'incoming'],
        ['first', false, 'Ana', 'incoming'],
      ]);
      expect(JSON.stringify(page)).not.toContain('gone for good');
    } finally {
      db.close();
    }
  });

  it('opens a message with parties, quote, reactions and attachment state; a deleted one has no text', () => {
    const { db, put } = seed();
    try {
      put(base('q1', { body: 'Dinner at 8?' }));
      const r = put(
        base('m2', {
          body: 'yes!',
          quotedMessageId: 'q1',
          forwarded: true,
          editedAt: NOW + 5,
          reactions: [
            {
              emoji: '👍',
              self: true,
              sender: { jid: '14155552699@s.whatsapp.net', kind: 'phone', value: '+14155552699', name: null },
              createdAt: NOW,
            },
          ],
          attachments: [
            {
              key: 'media',
              mediaType: 'image',
              mimeType: 'image/jpeg',
              filename: null,
              size: 10,
              caption: 'yes!',
              downloadable: true,
              unavailableAt: null,
            },
          ],
        }),
      );
      const d = inspectWhatsapp(db, r.id)!;
      expect(d).toMatchObject({
        source: 'whatsapp',
        bodyFormat: 'text',
        direction: 'incoming',
        chat: { name: 'Ana', kind: 'direct' },
        forwarded: true,
        editedAt: NOW + 5,
        deleted: null,
        quoted: { messageId: 'q1', sender: 'Ana', senderAddress: '+14155552671', preview: 'Dinner at 8?' },
        reactions: [{ emoji: '👍', sender: 'Me', self: true }],
        attachments: [expect.objectContaining({ mediaType: 'image', state: 'pending' })],
      });
      expect(d.participants).toEqual([
        { role: 'sender', self: false, name: 'Ana', address: '+14155552671', contact: null },
        { role: 'to', self: true, name: null, address: '+14155552699', contact: null },
      ]);
      expect(d.fields.map((f) => f.label)).toEqual([
        'Stored ID',
        'Chat JID',
        'Message ID',
        'Source revision',
        'Sent',
        'Edited',
        'Reply to',
      ]);
      expect(JSON.stringify(d)).not.toMatch(/stores|session|helper/);
      const gone = put(
        deletedWhatsappPayload(base('m3', { body: 'secret' }), { at: NOW + 9, reason: 'deleted-for-me' }),
      );
      const dd = inspectWhatsapp(db, gone.id)!;
      expect(dd).toMatchObject({
        deleted: { at: NOW + 9, reason: 'deleted-for-me' },
        bodyMd: null,
        reactions: [],
        attachments: [],
      });
      expect(JSON.stringify(dd)).not.toContain('secret');
    } finally {
      db.close();
    }
  });
});
