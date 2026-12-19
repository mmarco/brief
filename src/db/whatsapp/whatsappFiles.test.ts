import { describe, expect, it } from 'vitest';
import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { whatsappRepository } from './whatsapp';
import {
  changeWhatsappFile,
  deferOlderWhatsappFiles,
  pendingWhatsappFile,
  requestWhatsappFile,
  whatsappFileEngine,
} from './whatsappFiles';
import { sentWhatsappAttachmentJob } from './whatsappFiles';
import { inspectionSummaries } from '../source/sourceInspection';
import { open, type Db } from '../index';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SourceEnvelope, SourcePayloads } from '../../source/contract';

type Payload = SourcePayloads['whatsapp'];
const CHAT = '14155552671@s.whatsapp.net';
const DAY = 24 * 60 * 60_000;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 8, 26, 12);
const photo = {
  key: 'media',
  mediaType: 'image',
  mimeType: 'image/jpeg',
  filename: null,
  size: 2048,
  caption: null,
  downloadable: true,
  unavailableAt: null,
};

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
  /** One message with one photo, sent `age` ms before NOW; returns the attachment id. */
  const message = (id: string, age: number, size: number | null = photo.size): string => {
    const payload: Payload = {
      ...(fixturePayload(id, 'whatsapp') as Payload),
      nativeKey: JSON.stringify([CHAT, id]),
      chatKey: CHAT,
      messageId: id,
      timestamp: NOW - age,
      attachments: [{ ...photo, size }],
    };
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
        mutations: [{ type: 'upsert', payload }],
      } as SourceEnvelope,
      'available',
    );
    sequence++;
    return (
      db
        .prepare(
          `SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
        )
        .get(id) as { id: string }
    ).id;
  };
  return { db, account, message };
}
const updatedAt = (db: Db, id: string): number =>
  (
    db.prepare('SELECT updated_at FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id) as {
      updated_at: number;
    }
  ).updated_at;
const state = (db: Db, id: string): string =>
  (db.prepare('SELECT state FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id) as { state: string })
    .state;

it('queues historical media below 25 MB and defers the boundary and unknown sizes', () => {
  const t = setup();
  try {
    const eligible = t.message('eligible-old', 400 * DAY, 24_999_999);
    const boundary = t.message('boundary', DAY, 25_000_000);
    const unknown = t.message('unknown', DAY, null);
    expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(0);
    expect([state(t.db, eligible), state(t.db, boundary), state(t.db, unknown)]).toEqual([
      'pending',
      'on-demand',
      'on-demand',
    ]);
    expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(eligible);
    expect(requestWhatsappFile(t.db, unknown, NOW + 1)).toBe(true);
    expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(unknown);
  } finally {
    t.db.close();
  }
});

it('defers over-limit work without reviving historical on-demand or cancelled transfers', () => {
  const t = setup();
  try {
    const small = t.message('old-small', 400 * DAY, 100);
    const large = t.message('old-large', DAY, 25_000_000);
    const cancelled = t.message('cancelled-small', DAY, 100);
    t.db.prepare("UPDATE whatsapp_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(small);
    t.db.prepare("UPDATE whatsapp_attachment_downloads SET state='pending' WHERE attachment_id=?").run(large);
    changeWhatsappFile(t.db, cancelled, 'cancel');
    expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(1);
    expect([state(t.db, small), state(t.db, large), state(t.db, cancelled)]).toEqual([
      'on-demand',
      'on-demand',
      'cancelled',
    ]);
    expect(requestWhatsappFile(t.db, large, NOW)).toBe(true);
    expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(large);
  } finally {
    t.db.close();
  }
});

it('does not revive historical on-demand media after raising the limit', () => {
  const t = setup();
  try {
    const id = t.message('older-manual', DAY, 40_000_000);
    expect(state(t.db, id)).toBe('on-demand');
    setAutomaticDownloadPolicy({ whatsapp: 100 });
    expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(0);
    expect(state(t.db, id)).toBe('on-demand');
  } finally {
    setAutomaticDownloadPolicy({});
    t.db.close();
  }
});

it('does not queue new media for a message deleted at source', () => {
  const t = setup();
  try {
    const id = t.message('deleted', DAY, 25_000_000);
    t.db
      .prepare("UPDATE whatsapp_messages SET deleted_at=?,deletion_reason='sender-deleted' WHERE message_id=?")
      .run(NOW, 'deleted');
    expect(() => requestWhatsappFile(t.db, id, NOW)).toThrow('whatsapp-message-deleted');
    expect(state(t.db, id)).toBe('on-demand');
  } finally {
    t.db.close();
  }
});

it('selects only the exact account/chat/native outbound attachment', () => {
  const t = setup();
  const id = t.message('native-send-1', 0);
  expect(sentWhatsappAttachmentJob(t.db, t.account, CHAT, 'native-send-1')?.id).toBe(id);
  expect(sentWhatsappAttachmentJob(t.db, t.account, CHAT, 'other')).toBeUndefined();
  expect(sentWhatsappAttachmentJob(t.db, 'other-account', CHAT, 'native-send-1')).toBeUndefined();
  expect(sentWhatsappAttachmentJob(t.db, t.account, 'other@s.whatsapp.net', 'native-send-1')).toBeUndefined();
  t.db.close();
});

describe('WhatsApp media: automatic small files and explicit large files', () => {
  it('keeps cancellation and explicit Download when reported sizes change', () => {
    const t = setup();
    try {
      const a = t.message('cancel', 0, 100);
      const b = t.message('explicit', 0, 25_000_001);
      changeWhatsappFile(t.db, a, 'cancel');
      requestWhatsappFile(t.db, b, NOW);
      t.message('cancel', 0, 80);
      t.message('explicit', 0, 25_000_002);
      expect(state(t.db, a)).toBe('cancelled');
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(b);
    } finally {
      t.db.close();
    }
  });
  it('queues small media independently of message age, newest first', () => {
    const t = setup();
    try {
      const week = t.message('week', 7 * DAY),
        day = t.message('day', DAY),
        old = t.message('old', 200 * DAY);
      const edge = t.message('edge', 90 * DAY + 1);
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(day);
      expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(0);
      expect([state(t.db, day), state(t.db, week), state(t.db, old)]).toEqual(['pending', 'pending', 'pending']);
      expect(inspectionSummaries(t.db).find((s) => s.source === 'whatsapp')).toMatchObject({
        pendingAttachments: 4,
        onDemandAttachments: 0,
      });
      changeWhatsappFile(t.db, day, 'cancel');
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(week);
      changeWhatsappFile(t.db, week, 'cancel');
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(edge);
    } finally {
      t.db.close();
    }
  });

  it('leaves cancelled and failed small files alone', () => {
    const t = setup();
    try {
      const boundary = t.message('boundary', 90 * DAY);
      const older = t.message('one-ms-older', 90 * DAY + 1);
      const cancelled = t.message('cancelled', DAY),
        failed = t.message('failed', DAY);
      changeWhatsappFile(t.db, cancelled, 'cancel');
      t.db.prepare("UPDATE whatsapp_attachment_downloads SET state='failed' WHERE attachment_id=?").run(failed);
      expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(0);
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(boundary);
      expect([state(t.db, boundary), state(t.db, older), state(t.db, cancelled), state(t.db, failed)]).toEqual([
        'pending',
        'pending',
        'cancelled',
        'failed',
      ]);
      expect(requestWhatsappFile(t.db, cancelled, NOW)).toBe(false);
      expect(requestWhatsappFile(t.db, failed, NOW)).toBe(false);
    } finally {
      t.db.close();
    }
  });

  it('explicit requests queue large media ahead of automatic files, latest request first', () => {
    const t = setup();
    try {
      const recent = t.message('recent', DAY),
        old = t.message('old', 400 * DAY, 25_000_000),
        older = t.message('older', 500 * DAY, 25_000_000);
      deferOlderWhatsappFiles(t.db, t.account, NOW);
      expect(requestWhatsappFile(t.db, old, NOW + 1)).toBe(true);
      expect(requestWhatsappFile(t.db, older, NOW + 2)).toBe(true);
      expect(state(t.db, old)).toBe('pending');
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(older);
      // A later import does not send requested media back to on-demand.
      expect(deferOlderWhatsappFiles(t.db, t.account, NOW)).toBe(0);
      // Opening a recent message moves its waiting media to the front too.
      expect(requestWhatsappFile(t.db, recent, NOW + 3)).toBe(true);
      expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(recent);
    } finally {
      t.db.close();
    }
  });

  it('asks nothing of stored or unavailable media, and refuses while the account is disconnected', () => {
    const t = setup();
    try {
      const old = t.message('old', 200 * DAY);
      deferOlderWhatsappFiles(t.db, t.account, NOW);
      t.db.prepare("UPDATE whatsapp_attachment_downloads SET state='unavailable' WHERE attachment_id=?").run(old);
      expect(requestWhatsappFile(t.db, old, NOW)).toBe(false);
      t.db.prepare("UPDATE whatsapp_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(old);
      setSourceEnabled(t.db, t.account, false);
      expect(() => requestWhatsappFile(t.db, old, NOW)).toThrow('reconnect-required');
      expect(state(t.db, old)).toBe('on-demand');
      expect(() => requestWhatsappFile(t.db, 'f'.repeat(64), NOW)).toThrow('missing-whatsapp-file');
    } finally {
      t.db.close();
    }
  });
});

// Value: protects=1 media file that the page cannot read goes behind the waiting files and is tried again by itself
// after the wait of D6; fails_when=the failed file stays failed for ever, or comes before a waiting file;
// why_new=make-source-imports-resilient 16.1 (D9); seam=none
it('puts a file that failed with an item code behind the waiting files, and gives it its next try after the wait', () => {
  const t = setup();
  try {
    const newest = t.message('newest', DAY),
      older = t.message('older', 7 * DAY);
    const generation = getSourceConnection(t.db, t.account).generation;
    const claim = (id: string, tag: string) =>
      whatsappFileEngine.claim(t.db, id, generation, `${t.account}/${tag}.tmp`, `${t.account}/${tag}`);
    expect(pendingWhatsappFile(t.db, t.account, NOW)?.id).toBe(newest);
    whatsappFileEngine.fail(t.db, claim(newest, 'one'), 'whatsapp-media-read-failed');
    const failedAt = updatedAt(t.db, newest);
    expect(state(t.db, newest)).toBe('failed');
    expect(pendingWhatsappFile(t.db, t.account, failedAt)?.id).toBe(older);
    expect(pendingWhatsappFile(t.db, t.account, failedAt + HOUR)?.id).toBe(older);
    changeWhatsappFile(t.db, older, 'cancel');
    expect(pendingWhatsappFile(t.db, t.account, failedAt + HOUR - 1)).toBeUndefined();
    expect(pendingWhatsappFile(t.db, t.account, failedAt + HOUR)?.id).toBe(newest);
    whatsappFileEngine.fail(t.db, claim(newest, 'two'), 'whatsapp-media-read-failed');
    const again = updatedAt(t.db, newest);
    expect(pendingWhatsappFile(t.db, t.account, again + 2 * HOUR - 1)).toBeUndefined();
    expect(pendingWhatsappFile(t.db, t.account, again + 2 * HOUR)?.id).toBe(newest);
  } finally {
    t.db.close();
  }
});
