import { it, expect } from 'vitest';
import { open } from '../index';
import { seedRecord } from '../rag/testing';
import { setRecordRead } from './recordReadState';
import { expireChatReads, observeChatRead } from './chatReadObservations';

it('rejects expired observations and keeps source content', () => {
  const db = open(':memory:');
  try {
    const now = Date.now();
    const item = seedRecord(db, 'whatsapp', 'expired', {
      edit: (p) => {
        if (p.source === 'whatsapp') p.timestamp = now - 32 * 86400000;
      },
    });
    expect(observeChatRead(db, item.account_id, item.id, false, now)).toBe(false);
    expect(db.prepare('select count(*) from source_records').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

it('keeps the newest evidence and expires derived rows without removing a local choice', () => {
  const db = open(':memory:');
  try {
    const now = new Date(2026, 11, 19, 12).getTime();
    const item = seedRecord(db, 'whatsapp', 'observed', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = now;
          p.direction = 'incoming';
        }
      },
    });
    expect(observeChatRead(db, item.account_id, item.id, true, now, now)).toBe(true);
    expect(observeChatRead(db, item.account_id, item.id, false, now - 1, now)).toBe(false);
    expect(setRecordRead(db, item.id, false, now)).toBe(true);
    const evidence = () => db.prepare('SELECT read FROM chat_read_observations WHERE record_id=?').pluck().get(item.id);
    const expired = new Date(2027, 0, 18, 12).getTime();
    expireChatReads(db, item.account_id, now);
    expect(evidence()).toBe(1);
    expireChatReads(db, item.account_id, expired);
    expect(evidence()).toBeUndefined();
    expect(observeChatRead(db, item.account_id, item.id, false, expired, expired)).toBe(false);
    expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(item.id)).toBe(0);
    expect(db.prepare('SELECT timestamp FROM whatsapp_messages WHERE record_id=?').pluck().get(item.id)).toBe(now);
  } finally {
    db.close();
  }
});
