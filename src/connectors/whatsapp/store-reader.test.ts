import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { WacliStoreReader, WhatsappStoreError } from './store-reader';
import { addChat, addContact, addGroup, addMessage, createWacliDb } from './testing/wacliDb';

const dirs: string[] = [];

it('reads a private helper operation receipt by exact ID without changing its store', () => {
  const dir = store();
  createWacliDb(dir).close();
  const db = new Database(join(dir, 'wacli.db'));
  db.prepare(
    `INSERT INTO brief_operations(operation_id,authorization_id,account_jid,store_binding,
    request_digest,kind,state,native_id,envelope) VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    'op-1',
    'auth-1',
    '14155552699@s.whatsapp.net',
    'epoch-1',
    'a'.repeat(64),
    'text',
    'acknowledged',
    'native-1',
    Buffer.from('{"kind":"text"}'),
  );
  db.close();
  const reader = WacliStoreReader.open(dir);
  try {
    expect(reader.briefOperation('op-1')).toMatchObject({ operationId: 'op-1', nativeId: 'native-1' });
    expect(reader.briefOperation('missing')).toBeNull();
  } finally {
    reader.close();
  }
});
function store(): string {
  const d = mkdtempSync(join(tmpdir(), 'wacli-reader-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ANA = '15550000001@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';

function seeded(): string {
  const dir = store();
  const db = createWacliDb(dir);
  addChat(db, ANA, 'dm', 'Ana');
  addGroup(db, GROUP, 'Family', [ANA, '15550000002@s.whatsapp.net']);
  addChat(db, '120363999@newsletter', 'newsletter', 'Channel');
  addContact(db, ANA, { full: 'Ana Silva', push: 'ana' });
  addMessage(db, { chat: ANA, id: 'a1', ts: 1000, sender: ANA, text: 'hello' });
  addMessage(db, { chat: GROUP, id: 'g1', ts: 1001, sender: ANA, text: 'hi all' });
  addMessage(db, { chat: '120363999@newsletter', id: 'n1', ts: 1002, text: 'news' });
  addMessage(db, { chat: ANA, id: 'a2', ts: 1003, fromMe: true, text: 'yo', edited: true, editedTs: 1010 });
  addMessage(db, { chat: ANA, id: 'r1', ts: 1004, sender: ANA, reactionTo: 'a2', emoji: '👍' });
  addMessage(db, {
    chat: ANA,
    id: 'a3',
    ts: 1005,
    sender: ANA,
    text: '',
    revoked: true,
    deletedAt: 1006,
    deletionReason: 'whatsapp-revoke',
  });
  db.prepare("INSERT INTO message_payload_purges VALUES(?, 'gone', 1, 900, 'whatsapp-delete-for-me')").run(ANA);
  db.prepare('INSERT INTO polls(chat_jid,msg_id,question,options_json,created_ts) VALUES(?,?,?,?,?)').run(
    GROUP,
    'p1',
    'Lunch?',
    '[]',
    1007,
  );
  addMessage(db, { chat: GROUP, id: 'p1', ts: 1007, sender: ANA, text: 'Poll: Lunch?' });
  db.close();
  return dir;
}

describe('WacliStoreReader', () => {
  it('validates the send extension separately from acquisition and never creates it during a read', () => {
    const dir = store();
    const db = createWacliDb(dir);
    db.exec('DROP TABLE brief_operations; DROP TABLE brief_store_binding; DROP TABLE brief_schema_migrations;');
    db.close();
    const reader = WacliStoreReader.open(dir);
    try {
      expect(() => reader.probe()).not.toThrow();
      expect(() => reader.probeBriefOperations()).toThrowError(WhatsappStoreError);
    } finally {
      reader.close();
    }
    const check = WacliStoreReader.open(dir);
    try {
      expect(() => check.probeBriefOperations()).toThrowError(WhatsappStoreError);
    } finally {
      check.close();
    }
  });

  it('pages native mute facts using pinned seconds/forever encoding and retains unknown malformed values', () => {
    const dir = store(),
      db = createWacliDb(dir);
    const values = [0, -1, 1_790_000_000, -2, 'bad', 1.25];
    values.forEach((value, index) => {
      addChat(db, `chat-${index}`, 'dm', `Chat ${index}`);
      db.prepare('UPDATE chats SET muted_until=? WHERE jid=?').run(value, `chat-${index}`);
    });
    addChat(db, 'excluded', 'newsletter', 'Not a chat');
    db.close();
    const reader = WacliStoreReader.open(dir);
    try {
      const first = reader.chatPreferences('', 2),
        rest = reader.chatPreferences(first.at(-1)!.jid, 500);
      expect(first).toEqual([
        { jid: 'chat-0', state: 'unmuted', until: null },
        { jid: 'chat-1', state: 'permanent', until: null },
      ]);
      expect(rest).toEqual([
        { jid: 'chat-2', state: 'until', until: 1_790_000_000_000 },
        ...[3, 4, 5].map((index) => ({ jid: `chat-${index}`, state: null, until: null })),
      ]);
      expect(() => reader.chatPreferences('', 501)).toThrow('invalid-whatsapp-preferences-limit');
    } finally {
      reader.close();
    }
  });

  it('refuses a pinned store without native mute metadata', () => {
    const dir = store(),
      db = createWacliDb(dir);
    db.exec('ALTER TABLE chats DROP COLUMN muted_until');
    db.close();
    expect(() => WacliStoreReader.open(dir)).toThrow(expect.objectContaining({ code: 'whatsapp-schema-drift' }));
  });
  it('refuses a missing store and a schema from another wacli version before reading', () => {
    expect(() => WacliStoreReader.open(store())).toThrow(WhatsappStoreError);
    const dir = store();
    const db = createWacliDb(dir);
    db.prepare("INSERT INTO schema_migrations(version,name,applied_at) VALUES(28,'future',0)").run();
    db.close();
    expect(() => WacliStoreReader.open(dir)).toThrow(expect.objectContaining({ code: 'whatsapp-schema-drift' }));
  });

  it('refuses a store missing a column the reader names', () => {
    const dir = store();
    const db = createWacliDb(dir);
    db.exec('ALTER TABLE messages DROP COLUMN edited_ts');
    db.close();
    expect(() => WacliStoreReader.open(dir)).toThrow(expect.objectContaining({ code: 'whatsapp-schema-drift' }));
  });

  it("names a group chat only by its groups row, never by chats.name or the message's chat_name", () => {
    const dir = store(),
      db = createWacliDb(dir);
    const blank = '120363000000000002@g.us',
      missing = '120363000000000003@g.us';
    addChat(db, ANA, 'dm', 'Ana');
    addGroup(db, GROUP, 'Artemas Residents', [ANA], 'Kathryn');
    addGroup(db, blank, '  ', [ANA], blank);
    addChat(db, missing, 'group', 'Neha');
    addMessage(db, { chat: ANA, id: 'd1', ts: 1, sender: ANA, text: 'hi' });
    addMessage(db, { chat: GROUP, id: 'g1', ts: 2, sender: ANA, text: 'bins', chatName: 'Kathryn' });
    addMessage(db, { chat: blank, id: 'g2', ts: 3, sender: ANA, text: 'x', chatName: blank });
    addMessage(db, { chat: missing, id: 'g3', ts: 4, sender: ANA, text: 'y', chatName: 'Kathryn' });
    db.close();
    const r = WacliStoreReader.open(dir);
    try {
      const names = Object.fromEntries(r.rowsAfter(0, 10).map((x) => [x.msg_id, x.chat_name]));
      expect(names).toEqual({ d1: 'Ana', g1: 'Artemas Residents', g2: null, g3: null });
    } finally {
      r.close();
    }
  });

  it('pages group chat subjects in JID order, null when blank or missing', () => {
    const dir = store(),
      db = createWacliDb(dir);
    addChat(db, ANA, 'dm', 'Ana');
    addGroup(db, '1@g.us', 'Artemas Residents', [ANA], 'Kathryn');
    addGroup(db, '2@g.us', ' ', [ANA]);
    addChat(db, '3@g.us', 'group', '3@g.us');
    db.close();
    const r = WacliStoreReader.open(dir);
    try {
      const first = r.groupNames('', 2);
      expect(first).toEqual([
        { jid: '1@g.us', name: 'Artemas Residents' },
        { jid: '2@g.us', name: null },
      ]);
      expect(r.groupNames(first.at(-1)!.jid, 500)).toEqual([{ jid: '3@g.us', name: null }]);
      expect(() => r.groupNames('', 0)).toThrow('invalid-whatsapp-group-names-limit');
      expect(() => r.groupNames('', 501)).toThrow('invalid-whatsapp-group-names-limit');
    } finally {
      r.close();
    }
  });

  it('refuses a store whose groups table lacks the subject column', () => {
    const dir = store(),
      db = createWacliDb(dir);
    db.exec('ALTER TABLE groups DROP COLUMN name');
    db.close();
    expect(() => WacliStoreReader.open(dir)).toThrow(expect.objectContaining({ code: 'whatsapp-schema-drift' }));
  });

  it('walks rows in row order with their chat kind, reactions and poll marks', () => {
    const r = WacliStoreReader.open(seeded());
    const rows = r.rowsAfter(0, 100);
    expect(rows.map((x) => x.msg_id)).toEqual(['a1', 'g1', 'n1', 'a2', 'r1', 'a3', 'p1']);
    expect(rows.find((x) => x.msg_id === 'n1')?.chat_kind).toBe('newsletter');
    expect(rows.find((x) => x.msg_id === 'p1')?.is_poll).toBe(1);
    expect(rows.find((x) => x.msg_id === 'a1')?.is_poll).toBe(0);
    expect(r.rowsAfter(rows[2]!.rowid, 2).map((x) => x.msg_id)).toEqual(['a2', 'r1']);
    expect(r.reactions(ANA)).toEqual([expect.objectContaining({ reaction_to_id: 'a2', emoji: '👍', sender_jid: ANA })]);
    r.close();
  });

  it('pages the window by (ts, rowid) from the lower bound', () => {
    const r = WacliStoreReader.open(seeded());
    const first = r.windowAfter(1002, null, 2);
    expect(first.map((x) => x.msg_id)).toEqual(['n1', 'a2']);
    const last = first[first.length - 1]!;
    expect(r.windowAfter(1002, { ts: last.ts, rowid: last.rowid }, 10).map((x) => x.msg_id)).toEqual([
      'r1',
      'a3',
      'p1',
    ]);
    r.close();
  });

  // erase-helper-cached-records: Brief's own local erase is not a deletion at source and is never read back.
  it('never reads a message Brief erased locally, nor its suppression rows, as source evidence', () => {
    const dir = seeded();
    const db = new Database(join(dir, 'wacli.db'));
    db.prepare(
      "UPDATE messages SET text='', deleted_at=1100, deletion_reason='brief-local-erase' WHERE chat_jid=? AND msg_id='a1'",
    ).run(ANA);
    db.prepare("INSERT INTO message_payload_purges VALUES(?, 'a1', 1, 1100, 'brief-local-erase')").run(ANA);
    db.prepare(
      "INSERT INTO message_payload_purges VALUES('15550000001@lid', 'a1', 1, 1100, 'brief-local-erase')",
    ).run();
    db.close();
    const r = WacliStoreReader.open(dir);
    try {
      expect(r.tombstones().map((t) => t.msg_id)).toEqual(['a3', 'gone']);
      expect(r.rowsAfter(0, 100).map((m) => m.msg_id)).not.toContain('a1');
      expect(r.windowAfter(0, null, 100).map((m) => m.msg_id)).not.toContain('a1');
      expect(r.message(ANA, 'a1')).toBeUndefined();
    } finally {
      r.close();
    }
  });

  it('lists every tombstone including the purge ledger, and every live edit', () => {
    const r = WacliStoreReader.open(seeded());
    expect(r.tombstones()).toEqual([
      { chat_jid: ANA, msg_id: 'a3', deleted_at: 1006, deletion_reason: 'whatsapp-revoke' },
      { chat_jid: ANA, msg_id: 'gone', deleted_at: 900, deletion_reason: 'whatsapp-delete-for-me' },
    ]);
    expect(r.edited()).toEqual([{ chat_jid: ANA, msg_id: 'a2', edited_ts: 1010 }]);
    expect(r.contactName(ANA)).toMatchObject({ full_name: 'Ana Silva', push_name: 'ana' });
    expect(r.groupMembers(GROUP)).toEqual([ANA, '15550000002@s.whatsapp.net']);
    expect(
      r
        .chatSpans()
        .map((s) => s.chat_jid)
        .sort(),
    ).toEqual([GROUP, ANA].sort());
    r.close();
  });

  it('plans a phone re-upload that reaches the opened message: same UTC day, newest first, skipping copies wacli holds', () => {
    const dir = store();
    const db = createWacliDb(dir);
    addChat(db, ANA, 'dm', 'Ana');
    addGroup(db, GROUP, 'Family', [ANA]);
    const day = Math.floor(1_790_000_000 / 86_400) * 86_400;
    const photo = (chat: string, id: string, ts: number) =>
      addMessage(db, {
        chat,
        id,
        ts,
        sender: ANA,
        mediaType: 'image',
        mime: 'image/jpeg',
        directPath: `/v/${id}`,
        mediaKey: Buffer.from('k'),
        fileLength: 10,
      });
    photo(ANA, 'target', day + 3600);
    addMessage(db, { chat: ANA, id: 'text', ts: day + 3630, sender: ANA, text: 'no media' });
    photo(ANA, 'later', day + 3660);
    photo(ANA, 'held', day + 3720);
    db.prepare("UPDATE messages SET local_path='/store/media/held' WHERE msg_id='held'").run();
    photo(ANA, 'tomorrow', day + 86_400 + 10);
    photo(GROUP, 'elsewhere', day + 3700);
    db.close();
    const reader = WacliStoreReader.open(dir);
    try {
      // wacli retries `later` then `target`: a limit of 2 reaches it and nothing older.
      expect(reader.mediaRetryPlan(ANA, 'target')).toEqual({
        before: new Date((day + 86_400) * 1000).toISOString().slice(0, 10),
        limit: 2,
        localPath: null,
        gone: false,
      });
      expect(reader.mediaRetryPlan(ANA, 'held')).toMatchObject({ localPath: '/store/media/held' });
      expect(reader.mediaRetryPlan(ANA, 'missing')).toBeNull();
    } finally {
      reader.close();
    }
  });

  it("reads the user's own LID only when their own messages show exactly one", () => {
    const dir = store();
    const db = createWacliDb(dir);
    addGroup(db, GROUP, 'Family', [ANA]);
    addMessage(db, { chat: GROUP, id: 'm1', ts: 1, fromMe: true, sender: '99001122:3@lid', text: 'hi' });
    addMessage(db, { chat: GROUP, id: 'm2', ts: 2, fromMe: true, sender: GROUP, text: 'again' });
    db.close();
    let reader = WacliStoreReader.open(dir);
    try {
      expect(reader.ownLid()).toBe('99001122:3@lid');
    } finally {
      reader.close();
    }
    const two = store();
    const db2 = createWacliDb(two);
    addGroup(db2, GROUP, 'Family', [ANA]);
    addMessage(db2, { chat: GROUP, id: 'a', ts: 1, fromMe: true, sender: '1@lid', text: 'x' });
    addMessage(db2, { chat: GROUP, id: 'b', ts: 2, fromMe: true, sender: '2@lid', text: 'y' });
    db2.close();
    reader = WacliStoreReader.open(two);
    try {
      expect(reader.ownLid()).toBeNull();
    } finally {
      reader.close();
    }
  });

  it('never changes the database content', () => {
    const dir = seeded();
    const hash = (): string =>
      createHash('sha256')
        .update(readFileSync(join(dir, 'wacli.db')))
        .digest('hex');
    const before = hash();
    const r = WacliStoreReader.open(dir);
    r.rowsAfter(0, 100);
    r.windowAfter(0, null, 100);
    r.tombstones();
    r.edited();
    r.chatSpans();
    r.reactions(ANA);
    r.chatPreferences('', 500);
    r.starredMessages(null, 500);
    expect(() =>
      (r as unknown as { db: { exec(sql: string): void } }).db.exec("INSERT INTO chats(jid,kind) VALUES('x','dm')"),
    ).toThrow(/readonly/i);
    r.close();
    expect(hash()).toBe(before);
  });

  it('pages starred messages by (chat, message) and reports stars unknown when the table is absent', () => {
    const dir = store(),
      db = createWacliDb(dir);
    addChat(db, ANA, 'dm', 'Ana');
    const star = db.prepare('INSERT INTO starred(chat_jid,msg_id,sender_jid,from_me,starred_at) VALUES(?,?,?,0,?)');
    star.run(ANA, 'a2', ANA, 1002);
    star.run(ANA, 'a1', ANA, 1001);
    star.run(GROUP, 'g1', ANA, 1003);
    db.close();
    const reader = WacliStoreReader.open(dir);
    try {
      expect(reader.starsAvailable).toBe(true);
      // '120363…@g.us' sorts before '1555…@s.whatsapp.net' byte by byte.
      const first = reader.starredMessages(null, 2)!;
      expect(first).toEqual([
        { chat_jid: GROUP, msg_id: 'g1', starred_at: 1003 },
        { chat_jid: ANA, msg_id: 'a1', starred_at: 1001 },
      ]);
      const last = first.at(-1)!;
      expect(reader.starredMessages({ chatJid: last.chat_jid, msgId: last.msg_id }, 2)).toEqual([
        { chat_jid: ANA, msg_id: 'a2', starred_at: 1002 },
      ]);
      expect(() => reader.starredMessages(null, 0)).toThrow('invalid-whatsapp-starred-limit');
      expect(() => reader.starredMessages(null, 501)).toThrow('invalid-whatsapp-starred-limit');
    } finally {
      reader.close();
    }
    const bare = store(),
      old = createWacliDb(bare);
    old.exec('DROP TABLE starred');
    old.close();
    const r2 = WacliStoreReader.open(bare); // an older store still opens
    try {
      expect(r2.starsAvailable).toBe(false);
      expect(r2.starredMessages(null, 10)).toBeNull();
    } finally {
      r2.close();
    }
  });
});
