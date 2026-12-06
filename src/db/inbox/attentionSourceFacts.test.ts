import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { getSourceConnection } from '../source/sourceAccounts';
import { inboxConversationOfRecord } from './inboxConversations';
import { sourceAttentionFacts, sourceAttentionSql } from './attentionSourceFacts';
import { INBOX_TABLE } from './inboxMembership';
import { setMailStar } from './inboxMailStars';
import { setMessageStar } from '../stars/messageStars';
import { setConversationStarOptOut } from '../chat/chatLocalState';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

describe('source attention facts preserve target scope', () => {
  it.each(['gmail', 'apple-mail', 'slack', 'imessage', 'whatsapp'] as const)(
    'keeps %s corpus facts equivalent to the bounded record adapter',
    (source) => {
      const record = seedRecord(db, source, `parity-${source}`);
      const ref = inboxConversationOfRecord(db, record.id)!;
      const sql = sourceAttentionSql(source);
      const row = db
        .prepare(
          `SELECT ${sql.messageStar} messageStar,${sql.conversationStar} conversationStar,
      ${sql.muteActive} muteActive,${sql.nextChangeAt} nextChangeAt FROM ${INBOX_TABLE[source]} m
      WHERE m.record_id=@recordId AND @attentionNow>=0`,
        )
        .get({ recordId: record.id, attentionNow: 100 }) as {
        messageStar: number | null;
        conversationStar: number | null;
        muteActive: number | null;
        nextChangeAt: number | null;
      };
      expect({
        ...row,
        messageStar: row.messageStar === null ? null : !!row.messageStar,
        conversationStar: row.conversationStar === null ? null : !!row.conversationStar,
        muteActive: row.muteActive === null ? null : !!row.muteActive,
      }).toMatchObject(
        Object.fromEntries(
          Object.entries(sourceAttentionFacts(db, ref, record.id, 100)).filter(([key]) =>
            ['messageStar', 'conversationStar', 'muteActive', 'nextChangeAt'].includes(key),
          ),
        ),
      );
    },
  );
  it('retains a local record star after native thread discovery without starring siblings', () => {
    const first = seedRecord(db, 'gmail', 'local', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = null;
          p.labels = [];
        }
      },
    });
    setMailStar(db, inboxConversationOfRecord(db, first.id)!, true, 10);
    seedRecord(db, 'gmail', 'local', {
      revision: 2,
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'later';
          p.labels = [];
        }
      },
    });
    const sibling = seedRecord(db, 'gmail', 'later-sibling', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'later';
          p.labels = [];
        }
      },
    });
    const ref = inboxConversationOfRecord(db, first.id)!;
    expect(sourceAttentionFacts(db, ref, first.id, 100)).toMatchObject({ messageStar: true, origins: ['brief'] });
    expect(sourceAttentionFacts(db, ref, sibling.id, 100).messageStar).toBe(false);
  });

  it('seeks exact local conversation favorites for Unicode and escaped native IDs', () => {
    const record = seedRecord(db, 'imessage', 'favorite-key');
    const accountId = record.account_id;
    const sql = sourceAttentionSql('imessage');
    for (const [index, nativeId] of ['plain', 'é/汉', 'quote"\\\ncontrol\u0001'].entries()) {
      db.prepare('UPDATE imessage_messages SET chat_guid=? WHERE record_id=?').run(nativeId, record.id);
      db.prepare('DELETE FROM chat_favorites').run();
      db.prepare(
        `INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,created_at)
         VALUES(?,?,'conversation',?,'imessage',?,10)`,
      ).run(
        `favorite-${index}`,
        JSON.stringify(['conversation', 'imessage', accountId, nativeId]),
        accountId,
        nativeId,
      );
      const row = db
        .prepare(`SELECT ${sql.localStar} AS starred FROM imessage_messages m WHERE m.record_id=?`)
        .get(record.id) as { starred: number };
      expect(row.starred, nativeId).toBe(1);
      const detail = db
        .prepare(`EXPLAIN QUERY PLAN SELECT ${sql.localStar} FROM imessage_messages m WHERE m.record_id=?`)
        .all(record.id) as Array<{ detail: string }>;
      expect(detail.map((part) => part.detail).filter((line) => line.includes('chat_favorites'))).toEqual([
        expect.stringMatching(/SEARCH cf USING (?:COVERING )?INDEX .* \(target_key=\?\)/),
      ]);
    }
  });

  it('reads Apple Mail flags at exact-message scope and leaves native mute unavailable', () => {
    const record = seedRecord(db, 'apple-mail', 'flag');
    db.prepare('UPDATE apple_mail_messages SET flagged=1 WHERE record_id=?').run(record.id);
    expect(sourceAttentionFacts(db, inboxConversationOfRecord(db, record.id)!, record.id, 100)).toMatchObject({
      messageStar: true,
      muteActive: null,
      origins: ['apple-mail'],
      capabilities: { messageStar: 'known', mute: 'unsupported' },
    });
  });

  it('distinguishes unacquired WhatsApp stars from a confirmed empty snapshot', () => {
    const record = seedRecord(db, 'whatsapp', 'stars');
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: null,
      capabilities: { messageStar: 'unknown' },
    });
    db.prepare('INSERT INTO whatsapp_starred_state(account_id,acquired_at) VALUES(?,10)').run(ref.accountId);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: false,
      capabilities: { messageStar: 'known' },
    });
    db.prepare(
      `INSERT INTO whatsapp_starred_messages(account_id,chat_jid,msg_id,starred_at)
      SELECT account_id,chat_jid,message_id,10 FROM whatsapp_messages WHERE record_id=?`,
    ).run(record.id);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({ messageStar: true, origins: ['whatsapp'] });
  });

  it('does not expose source facts after an account starts removing', () => {
    const record = seedRecord(db, 'gmail', 'removing');
    const ref = inboxConversationOfRecord(db, record.id)!;
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(ref.accountId);
    expect(sourceAttentionFacts(db, ref, record.id, 100).messageStar).toBeNull();
  });
  it('does not lend one Gmail message star to an unstarred sibling', () => {
    const starred = seedRecord(db, 'gmail', 'starred', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'thread';
          p.labels = ['STARRED'];
        }
      },
    });
    const sibling = seedRecord(db, 'gmail', 'sibling', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'thread';
          p.labels = [];
        }
      },
    });
    const ref = inboxConversationOfRecord(db, starred.id)!;
    expect(sourceAttentionFacts(db, ref, starred.id, 100)).toMatchObject({ messageStar: true, conversationStar: null });
    expect(sourceAttentionFacts(db, ref, sibling.id, 100)).toMatchObject({
      messageStar: false,
      conversationStar: null,
    });
  });

  it('keeps Slack preference unknown until acquired and retains simultaneous star and mute', () => {
    const record = seedRecord(db, 'slack', 'slack');
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      conversationStar: null,
      muteActive: null,
      capabilities: { messageStar: 'unsupported', conversationStar: 'unknown', mute: 'unknown' },
    });
    db.prepare(
      `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,starred,muted,updated_at,preferences_acquired_at)
      VALUES(?,?,'channel','channel',1,1,10,10)`,
    ).run(ref.accountId, ref.identity.id);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: null,
      conversationStar: true,
      muteActive: true,
      capabilities: { messageStar: 'unsupported', conversationStar: 'known', mute: 'known' },
    });
  });

  it('expires WhatsApp mute at the exact boundary using the supplied clock', () => {
    const record = seedRecord(db, 'whatsapp', 'wa');
    const ref = inboxConversationOfRecord(db, record.id)!;
    db.prepare(
      `UPDATE whatsapp_chats SET mute_state='until',mute_until=200,preferences_acquired_at=10
      WHERE account_id=? AND chat_jid=?`,
    ).run(ref.accountId, ref.identity.id);
    expect(sourceAttentionFacts(db, ref, record.id, 199)).toMatchObject({ muteActive: true, nextChangeAt: 200 });
    expect(sourceAttentionFacts(db, ref, record.id, 200)).toMatchObject({ muteActive: false, nextChangeAt: null });
  });

  it('reports unsupported iMessage preferences without inventing false values', () => {
    const record = seedRecord(db, 'imessage', 'im');
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: null,
      conversationStar: null,
      muteActive: null,
      capabilities: { messageStar: 'unsupported', conversationStar: 'unsupported', mute: 'unsupported' },
    });
  });

  it('keeps permanent WhatsApp mute active without a timer', () => {
    const record = seedRecord(db, 'whatsapp', 'permanent');
    const ref = inboxConversationOfRecord(db, record.id)!;
    db.prepare(
      "UPDATE whatsapp_chats SET mute_state='permanent',mute_until=NULL WHERE account_id=? AND chat_jid=?",
    ).run(ref.accountId, ref.identity.id);
    expect(sourceAttentionFacts(db, ref, record.id, 999999)).toMatchObject({
      muteActive: true,
      nextChangeAt: null,
      capabilities: { mute: 'known' },
    });
  });

  it('reads only acquired Gmail thread mutes and never infers mute from archived mail', () => {
    const record = seedRecord(db, 'gmail', 'archived', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.labels = [];
          p.threadId = 'muted-thread';
        }
      },
    });
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      muteActive: null,
      capabilities: { mute: 'unknown' },
    });
    db.prepare('INSERT INTO gmail_mute_state(account_id,generation,acquired_at) VALUES(?,?,100)').run(
      ref.accountId,
      String(getSourceConnection(db, ref.accountId).generation),
    );
    db.prepare('INSERT INTO gmail_muted_threads(account_id,native_thread_id,observed_at) VALUES(?,?,100)').run(
      ref.accountId,
      ref.identity.id,
    );
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      muteActive: true,
      capabilities: { mute: 'known' },
    });
    db.prepare('DELETE FROM gmail_muted_threads WHERE account_id=?').run(ref.accountId);
    expect(sourceAttentionFacts(db, ref, record.id, 100).muteActive).toBe(false);
  });

  it('refuses to credit a message from a different source account or conversation', () => {
    const first = seedRecord(db, 'gmail', 'a', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['STARRED'];
      },
    });
    const second = seedRecord(db, 'gmail', 'b', { accountKey: 'other' });
    expect(sourceAttentionFacts(db, inboxConversationOfRecord(db, second.id)!, first.id, 100).messageStar).toBeNull();
  });
});

// unify-inbox-stars D1, D2, D3: attention reads the same effective star as Starred, in the corpus SQL and the adapter.
describe('a Brief-local "not starred" choice', () => {
  const corpus = (source: 'apple-mail' | 'whatsapp' | 'slack', recordId: string) => {
    const sql = sourceAttentionSql(source);
    const row = db
      .prepare(
        `SELECT ${sql.messageStar} messageStar,${sql.conversationStar} conversationStar FROM ${INBOX_TABLE[source]} m
        WHERE m.record_id=@recordId AND @attentionNow>=0`,
      )
      .get({ recordId, attentionNow: 100 }) as { messageStar: number | null; conversationStar: number | null };
    return {
      messageStar: row.messageStar === null ? null : !!row.messageStar,
      conversationStar: row.conversationStar === null ? null : !!row.conversationStar,
    };
  };

  it('gives a known false Apple Mail message star', () => {
    const record = seedRecord(db, 'apple-mail', 'flag-off');
    db.prepare('UPDATE apple_mail_messages SET flagged=1 WHERE record_id=?').run(record.id);
    const ref = inboxConversationOfRecord(db, record.id)!;
    setMessageStar(db, record.id, false, false, 10);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: false,
      origins: [],
      capabilities: { messageStar: 'known' },
    });
    expect(corpus('apple-mail', record.id).messageStar).toBe(false);
    // A Brief star again is the Brief origin.
    setMessageStar(db, record.id, true, false, 20);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({ messageStar: true, origins: ['brief'] });
    expect(corpus('apple-mail', record.id).messageStar).toBe(true);
  });

  it('gives a known false WhatsApp message star, and an unacquired one stays unknown', () => {
    const record = seedRecord(db, 'whatsapp', 'star-off');
    const ref = inboxConversationOfRecord(db, record.id)!;
    expect(sourceAttentionFacts(db, ref, record.id, 100).messageStar).toBeNull();
    expect(corpus('whatsapp', record.id).messageStar).toBeNull();
    db.prepare('INSERT INTO whatsapp_starred_state(account_id,acquired_at) VALUES(?,10)').run(ref.accountId);
    db.prepare(
      `INSERT INTO whatsapp_starred_messages(account_id,chat_jid,msg_id,starred_at)
      SELECT account_id,chat_jid,message_id,10 FROM whatsapp_messages WHERE record_id=?`,
    ).run(record.id);
    setMessageStar(db, record.id, false, false, 10);
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      messageStar: false,
      origins: [],
      capabilities: { messageStar: 'known' },
    });
    expect(corpus('whatsapp', record.id).messageStar).toBe(false);
  });

  it('gives a known false Slack conversation star, and unacquired preferences stay unknown', () => {
    const record = seedRecord(db, 'slack', 'slack-off');
    const ref = inboxConversationOfRecord(db, record.id)!;
    db.prepare(
      `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,starred,muted,updated_at,preferences_acquired_at)
      VALUES(?,?,'channel','channel',1,0,10,NULL)`,
    ).run(ref.accountId, ref.identity.id);
    // An opt-out of another conversation of the account changes nothing.
    db.prepare(
      `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,starred,muted,updated_at,preferences_acquired_at)
      VALUES(?,'C0OTHER','channel','other',1,0,10,10)`,
    ).run(ref.accountId);
    setConversationStarOptOut(
      db,
      { source: 'slack', accountId: ref.accountId, nativeConversationId: 'C0OTHER' },
      true,
      5,
    );
    db.prepare('UPDATE slack_conversations SET preferences_acquired_at=10').run();
    expect(sourceAttentionFacts(db, ref, record.id, 100).conversationStar).toBe(true);
    expect(corpus('slack', record.id).conversationStar).toBe(true);
    db.prepare('UPDATE slack_conversations SET preferences_acquired_at=NULL').run();
    setConversationStarOptOut(
      db,
      { source: 'slack', accountId: ref.accountId, nativeConversationId: ref.identity.id },
      true,
      10,
    );
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      conversationStar: null,
      capabilities: { conversationStar: 'unknown' },
    });
    expect(corpus('slack', record.id).conversationStar).toBeNull();
    db.prepare('UPDATE slack_conversations SET preferences_acquired_at=10').run();
    expect(sourceAttentionFacts(db, ref, record.id, 100)).toMatchObject({
      conversationStar: false,
      origins: [],
      capabilities: { conversationStar: 'known' },
    });
    expect(corpus('slack', record.id).conversationStar).toBe(false);
  });
});
