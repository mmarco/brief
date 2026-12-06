import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { publishGmailThreadMutes } from './gmailThreadMutes';
import { seedRecord } from '../rag/testing';
import { inboxConversationOfRecord } from '../inbox/inboxConversations';
import { sourceAttentionFacts, sourceAttentionSql } from '../inbox/attentionSourceFacts';
import { beginSourceDisconnect, finishSourceAccountDeletion } from '../source/sourceRetention';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const held = () =>
  db.prepare('SELECT native_thread_id FROM gmail_muted_threads ORDER BY native_thread_id').pluck().all();
const account = () => {
  const value = ensureSourceAccount(db, 'gmail', 'owned-test-account');
  db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(value.id);
  return { id: value.id, generation: String(getSourceConnection(db, value.id).generation) };
};

describe('complete Gmail mute snapshots', () => {
  it('retains mute facts on Keep and deletes source facts while preserving dormant choices on Delete', () => {
    const a = account();
    publishGmailThreadMutes(db, a.id, a.generation, ['kept'], true);
    db.prepare(
      `INSERT INTO attention_conversation_overrides
      (source,account_key,identity_kind,native_conversation_id,attention,updated_at)
      VALUES('gmail','owned-test-account','native','kept','always',1)`,
    ).run();
    beginSourceDisconnect(db, 'gmail', 'keep', a.id);
    expect(held()).toEqual(['kept']);
    expect(db.prepare('SELECT count(*) n FROM gmail_mute_state').get()).toEqual({ n: 1 });
    beginSourceDisconnect(db, 'gmail', 'delete', a.id);
    finishSourceAccountDeletion(db, 'gmail', a.id);
    expect(held()).toEqual([]);
    expect(db.prepare('SELECT count(*) n FROM gmail_mute_state').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT attention FROM attention_conversation_overrides').all()).toEqual([
      { attention: 'always' },
    ]);
    expect(() => publishGmailThreadMutes(db, a.id, a.generation, ['late'], true)).toThrow('stale-gmail-request');
  });
  it('leaves archived message data intact and requires a verified mute fact', () => {
    const mail = seedRecord(db, 'gmail', 'archived', {
      edit: (payload) => {
        if (payload.source === 'gmail') {
          payload.threadId = 'native-thread';
          payload.labels = [];
        }
      },
    });
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(mail.account_id);
    const ref = inboxConversationOfRecord(db, mail.id)!;
    const before = db.prepare('SELECT * FROM gmail_messages WHERE record_id=?').get(mail.id);
    expect(sourceAttentionFacts(db, ref, mail.id, 10).muteActive).toBeNull();
    const generation = String(getSourceConnection(db, mail.account_id).generation);
    publishGmailThreadMutes(db, mail.account_id, generation, [], true);
    expect(sourceAttentionFacts(db, ref, mail.id, 10).muteActive).toBe(false);
    publishGmailThreadMutes(db, mail.account_id, generation, ['native-thread'], true);
    expect(sourceAttentionFacts(db, ref, mail.id, 10).muteActive).toBe(true);
    expect(db.prepare('SELECT * FROM gmail_messages WHERE record_id=?').get(mail.id)).toEqual(before);
  });
  it('replaces a verified native thread set and leaves repeated checks unchanged', () => {
    const a = account();
    expect(publishGmailThreadMutes(db, a.id, a.generation, ['t1', 't2'], true)).toBe(true);
    expect(held()).toEqual(['t1', 't2']);
    expect(publishGmailThreadMutes(db, a.id, a.generation, ['t2', 't1'], true)).toBe(false);
    expect(publishGmailThreadMutes(db, a.id, a.generation, ['t2', 't3'], true)).toBe(true);
    expect(held()).toEqual(['t2', 't3']);
    expect(publishGmailThreadMutes(db, a.id, a.generation, [], true)).toBe(true);
    expect(held()).toEqual([]);
    expect(db.prepare('SELECT 1 FROM gmail_mute_state WHERE account_id=?').get(a.id)).toBeTruthy();
  });

  it('does not turn a partial first walk into known false or remove prior mutes', () => {
    const a = account();
    expect(publishGmailThreadMutes(db, a.id, a.generation, [], false)).toBe(false);
    expect(db.prepare('SELECT 1 FROM gmail_mute_state WHERE account_id=?').get(a.id)).toBeUndefined();
    publishGmailThreadMutes(db, a.id, a.generation, ['kept'], true);
    expect(publishGmailThreadMutes(db, a.id, a.generation, ['partial'], false)).toBe(true);
    expect(db.prepare('SELECT 1 FROM gmail_mute_state WHERE account_id=?').get(a.id)).toBeUndefined();
    expect(held()).toEqual(['kept']);
  });

  it('keeps positive mute facts but makes absent threads unknown after a later partial walk or generation change', () => {
    const a = seedRecord(db, 'gmail', 'thread-a-record', {
      edit: (payload) => {
        if (payload.source === 'gmail') payload.threadId = 'thread-a';
      },
    });
    const b = seedRecord(db, 'gmail', 'thread-b-record', {
      edit: (payload) => {
        if (payload.source === 'gmail') payload.threadId = 'thread-b';
      },
    });
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(a.account_id);
    const generation = String(getSourceConnection(db, a.account_id).generation);
    const read = (recordId: string) => sourceAttentionFacts(db, inboxConversationOfRecord(db, recordId)!, recordId, 10);
    const sql = (recordId: string) =>
      (
        db
          .prepare(`SELECT ${sourceAttentionSql('gmail').muteActive} mute FROM gmail_messages m WHERE m.record_id=?`)
          .get(recordId) as { mute: number | null }
      ).mute;
    expect(publishGmailThreadMutes(db, a.account_id, generation, ['thread-a'], true)).toBe(true);
    expect(read(a.id)).toMatchObject({ muteActive: true, capabilities: { mute: 'known' } });
    expect(read(b.id)).toMatchObject({ muteActive: false, capabilities: { mute: 'known' } });
    expect(sql(b.id)).toBe(0);

    expect(publishGmailThreadMutes(db, a.account_id, generation, ['thread-b'], false)).toBe(true);
    expect(held()).toEqual(['thread-a']);
    expect(read(a.id)).toMatchObject({ muteActive: true, capabilities: { mute: 'known' } });
    expect(read(b.id)).toMatchObject({ muteActive: null, capabilities: { mute: 'unknown' } });
    expect(sql(a.id)).toBe(1);
    expect(sql(b.id)).toBeNull();

    expect(publishGmailThreadMutes(db, a.account_id, generation, ['thread-a'], true)).toBe(true);
    db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(a.account_id);
    expect(read(b.id)).toMatchObject({ muteActive: null, capabilities: { mute: 'unknown' } });
    expect(sql(b.id)).toBeNull();
    expect(() => publishGmailThreadMutes(db, a.account_id, generation, ['thread-b'], true)).toThrow(
      'stale-gmail-request',
    );
  });

  it('refuses stale or removing accounts before any replacement', () => {
    const a = account();
    publishGmailThreadMutes(db, a.id, a.generation, ['kept'], true);
    expect(() => publishGmailThreadMutes(db, a.id, 'stale', [], true)).toThrow('stale-gmail-request');
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.id);
    expect(() => publishGmailThreadMutes(db, a.id, a.generation, [], true)).toThrow('stale-gmail-request');
    expect(held()).toEqual(['kept']);
  });

  it('rejects malformed or duplicate native IDs atomically', () => {
    const a = account();
    publishGmailThreadMutes(db, a.id, a.generation, ['kept'], true);
    for (const ids of [['good', 'bad\nkey'], ['duplicate', 'duplicate'], ['']]) {
      expect(() => publishGmailThreadMutes(db, a.id, a.generation, ids, true)).toThrow('invalid-gmail-muted-threads');
      expect(held()).toEqual(['kept']);
    }
  });
});
