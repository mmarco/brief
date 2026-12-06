import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { SlackStoreError, SlackStoreReader } from './store-reader';
import {
  addCatalog,
  addChannel,
  addCounts,
  addMessage,
  addSection,
  addSelf,
  addSuggestion,
  addUser,
  createSlacrawlDb,
  setVips,
} from './testing/slacrawlDb';

const dirs: string[] = [];
function store(): string {
  const d = mkdtempSync(join(tmpdir(), 'slacrawl-reader-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T = 'T0ACME',
  ME = 'U0ME',
  ANA = 'U1ANA';

function seeded(): string {
  const dir = store();
  const db = createSlacrawlDb(dir);
  addSelf(db, { team: T, user: ME });
  addCatalog(db, { id: 'C1', kind: 'channel', name: 'design', starred: true, priority: 0.8 });
  addCatalog(db, { id: 'D1', kind: 'im', user: ANA });
  addCounts(db, 'C1', 'channel', '1700000100.000000', '1700000300.000000', 1);
  addCounts(db, 'D9', 'im', '0', '1700000900.000000');
  addSuggestion(db, 'C1', 4, 2, '1700000300.000000');
  addSection(db, 'S1', 'Projects', 0, ['C1']);
  setVips(db, [ANA]);
  addChannel(db, { id: 'C1', team: T, name: 'design', kind: 'public_channel' });
  addChannel(db, { id: 'D1', team: T, name: 'ana', kind: 'im', user: ANA });
  addUser(db, { id: ANA, team: T, real: 'Ana Costa', display: 'ana', email: 'Ana@Acme.com', phone: '+1 415 555 1234' });
  addUser(db, { id: ME, team: T, real: 'Me Myself', display: 'me', email: 'me@acme.com' });
  addMessage(db, {
    channel: 'C1',
    ts: '1700000100.000100',
    team: T,
    user: ANA,
    text: 'hi <@U0ME>',
    mentions: [ME],
    threadTs: '1700000100.000100',
    replyCount: 1,
    lastRead: '1700000100.000100',
    subscribed: true,
  });
  addMessage(db, {
    channel: 'C1',
    ts: '1700000200.000100',
    team: T,
    user: ME,
    text: 'reply',
    threadTs: '1700000100.000100',
    files: [{ id: 'F1', name: 'a.png' }],
  });
  addMessage(db, { channel: 'C1', ts: '1700000300.000100', team: T, user: ANA, text: 'gone', deleted: true });
  addMessage(db, { channel: 'D1', ts: '1700000400.000100', team: T, user: ANA, text: 'lunch?' });
  db.close();
  return dir;
}

describe('SlackStoreReader', () => {
  it('refuses a missing store, another upstream version or another extension before reading', () => {
    expect(() => SlackStoreReader.open(store())).toThrow(SlackStoreError);
    for (const tamper of [
      'PRAGMA user_version = 9',
      'UPDATE brief_ext SET version = 8',
      'UPDATE brief_ext SET version = 4',
      'UPDATE brief_ext SET version = 2',
      'DROP TABLE brief_sweep_state',
      'DROP TABLE brief_thread_counts_by_channel',
      'ALTER TABLE messages DROP COLUMN reply_count',
    ]) {
      const dir = store();
      const db = createSlacrawlDb(dir);
      db.exec(tamper);
      db.close();
      expect(() => SlackStoreReader.open(dir), tamper).toThrow(expect.objectContaining({ code: 'slack-schema-drift' }));
    }
  });

  it('reads self, catalog with counts, sections and suggestions, and VIPs', () => {
    const r = SlackStoreReader.open(seeded());
    expect(r.self()).toMatchObject({ team_id: T, user_id: ME });
    const c1 = r.catalog().find((c) => c.conversation_id === 'C1');
    expect(c1).toMatchObject({
      kind: 'channel',
      name: 'design',
      starred: 1,
      section_name: 'Projects',
      last_read: '1700000100.000000',
      from_me: 4,
      mentions: 2,
    });
    expect(r.countsOnly().map((c) => c.conversation_id)).toEqual(['D9']);
    expect(r.vipUsers()).toEqual([ANA]);
    r.close();
  });

  it('pages a conversation by timestamp, leaving deleted rows out', () => {
    const r = SlackStoreReader.open(seeded());
    const first = r.messagesAfter('C1', '0', null, ME, 1);
    expect(first.map((m) => m.ts)).toEqual(['1700000100.000100']);
    expect(first[0]).toMatchObject({
      mentions_self: 1,
      thread_last_read: '1700000100.000100',
      thread_subscribed: 1,
      reply_count: 1,
    });
    const rest = r.messagesAfter('C1', '0', first[0]!.ts, ME, 10);
    expect(rest.map((m) => m.ts)).toEqual(['1700000200.000100']);
    expect(r.messagesAfter('C1', '1700000150.000000', null, ME, 10).map((m) => m.ts)).toEqual(['1700000200.000100']);
    expect(r.files('C1', '1700000200.000100')).toEqual([expect.objectContaining({ file_id: 'F1', downloadable: 1 })]);
    expect(r.newestTs('C1')).toBe('1700000300.000100');
    r.close();
  });

  // Value: protects=the walk's own marks read the store right after a walk: rows it inserted since a rowid (never rows it only rewrote), the nth newest message of a range (replies and deleted rows counted), the newest top-level message; fails_when=a read counts a row present before the rowid, leaves `until` or `since` out, or lets a thread reply stand for a top-level message; why_new=e1d080e1 review (the walk's marks moved to bounded store reads); seam=none
  it('tells what a walk inserted, the nth newest message of a range and the newest top-level one', () => {
    const dir = seeded();
    let r = SlackStoreReader.open(dir);
    const before = r.messagesRowid();
    r.close();
    expect(before).toBeGreaterThan(0);
    const db = new Database(join(dir, 'slacrawl.db'));
    addMessage(db, { channel: 'C1', ts: '1700000050.000100', team: T, user: ANA, text: 'older, walked now' });
    addMessage(db, {
      channel: 'C1',
      ts: '1700000060.000100',
      team: T,
      user: ME,
      text: 'a reply walked now',
      threadTs: '1700000100.000100',
    });
    // Rewritten in place: no new rowid.
    db.prepare("UPDATE messages SET text='hi again' WHERE channel_id='C1' AND ts='1700000100.000100'").run();
    db.close();
    r = SlackStoreReader.open(dir);
    expect(r.oldestInsertedTopLevel('C1', '0', null, before)).toBe('1700000050.000100');
    expect(r.oldestInsertedTopLevel('C1', '1700000055.000000', null, before)).toBeNull();
    expect(r.oldestInsertedTopLevel('C1', '0', '1700000050.000100', before)).toBeNull();
    expect(r.oldestInsertedTopLevel('C1', '0', null, r.messagesRowid())).toBeNull();
    // C1 from newest: 300 (deleted), 200 (reply), 100, 060 (reply), 050.
    expect(r.nthNewestTs('C1', '0', null, 1)).toBe('1700000300.000100');
    expect(r.nthNewestTs('C1', '0', null, 3)).toBe('1700000100.000100');
    expect(r.nthNewestTs('C1', '0', '1700000200.000100', 2)).toBe('1700000060.000100');
    expect(r.nthNewestTs('C1', '1700000100.000000', null, 4)).toBeNull();
    expect(r.nthNewestTs('C1', '0', null, 0)).toBeNull();
    expect(r.newestTopLevelTs('C1', '0')).toBe('1700000300.000100');
    expect(r.newestTopLevelTs('D1', '1700000500.000000')).toBeNull();
    r.close();
  });

  // Value: protects=the profiles pass sees every poster and DM partner of its conversations plus the user, and only users with a fetched profile; fails_when=the seen set drops the user or lists a user without a profile; why_new=the paged usersSeen became one seenUserIds read per import; seam=none
  it('reads profiles and the users seen in conversations, always with the signed-in user', () => {
    const r = SlackStoreReader.open(seeded());
    expect(r.user(ANA)).toMatchObject({
      real_name: 'Ana Costa',
      display_name: 'ana',
      email: 'Ana@Acme.com',
      phone: '+1 415 555 1234',
      team_id: T,
      is_app: 0,
    });
    // D1 holds only Ana's incoming message: the user is still seen, and with no conversation at all too.
    expect(r.seenUserIds(['D1'], ME)).toEqual([ME, ANA]);
    expect(r.seenUserIds([], ME)).toEqual([ME]);
    // A user whose profile the helper has not fetched is not listed.
    expect(r.seenUserIds([], 'U9NOPROFILE')).toEqual([]);
    expect(r.conversation('D1')).toMatchObject({ dm_user: ANA });
    r.close();
  });

  // Value: protects=the profile stamp check lists exactly the profiles updated after a stamp, bounded, and every profile with no stamp; fails_when=it lists a profile updated at or before the stamp, or ignores the limit; why_new=task 5.1 review finding A (stop-unchanged-source-rewrites D5); seam=none
  it('lists the profiles updated after a stamp, at most a limit, in id order', () => {
    const dir = seeded();
    const db = new Database(join(dir, 'slacrawl.db'));
    addUser(db, { id: 'U2BO', team: T, real: 'Bo', display: 'bo' });
    const at = db.prepare('UPDATE users SET updated_at=? WHERE id=?');
    at.run('2026-10-01T00:00:00Z', ME);
    at.run('2026-10-02T00:00:00Z', ANA);
    at.run('2026-09-01T00:00:00Z', 'U2BO');
    db.close();
    const r = SlackStoreReader.open(dir);
    expect(r.profilesUpdatedAt()).toBe('2026-10-02T00:00:00Z');
    expect(r.profilesUpdatedAfter('2026-10-01T00:00:00Z', 10)).toEqual([ANA]);
    expect(r.profilesUpdatedAfter('2026-09-15T00:00:00Z', 10)).toEqual([ME, ANA].sort());
    expect(r.profilesUpdatedAfter('2026-10-02T00:00:00Z', 10)).toEqual([]);
    expect(r.profilesUpdatedAfter(null, 10)).toEqual([ME, ANA, 'U2BO'].sort());
    expect(r.profilesUpdatedAfter(null, 2)).toEqual([ME, ANA, 'U2BO'].sort().slice(0, 2));
    expect(r.profilesUpdatedAfter(null, 0)).toEqual([]);
    r.close();
  });

  it('reads the followed-threads view, sweep states and sweep hits (ext version 2)', () => {
    const dir = seeded();
    const db = new Database(join(dir, 'slacrawl.db'));
    const at = '2026-10-01T00:00:00Z';
    const thread = db.prepare(
      'INSERT INTO brief_threads(conversation_id,thread_ts,latest_reply,last_read,reply_count,subscribed,seen_at) VALUES(?,?,?,?,?,?,?)',
    );
    thread.run('C1', '1600000000.000100', '1700000900.000100', '1700000100.000100', 4, 1, at);
    thread.run('C1', '1700000100.000100', '1700000200.000100', '1700000200.000100', 1, 1, at);
    thread.run('C1', '1700000300.000100', '', '', 0, 1, at);
    db.prepare(
      "INSERT INTO brief_sweep_state(conversation_id,status,error_code,newest_hit_ts,pages,swept_at) VALUES('C1','ok','','1700000800.000100',1,?),('D1','unsupported','scope-ignored','',1,?)",
    ).run(at, at);
    const hit = db.prepare('INSERT INTO brief_sweep_hits(conversation_id,reply_ts,thread_ts,seen_at) VALUES(?,?,?,?)');
    hit.run('C1', '1700000800.000100', '1600000000.000100', at);
    hit.run('C1', '1700000500.000100', '1600000000.000100', at);
    hit.run('D1', '1700000600.000100', '1690000000.000100', at);
    db.close();
    const r = SlackStoreReader.open(dir);
    try {
      // Newest reply first; a row with no latest reply is no thread to follow.
      expect(r.followedThreads().map((t) => t.thread_ts)).toEqual(['1600000000.000100', '1700000100.000100']);
      expect(r.followedThreads()[0]).toMatchObject({
        conversation_id: 'C1',
        latest_reply: '1700000900.000100',
        last_read: '1700000100.000100',
        subscribed: 1,
      });
      expect(r.sweepStates(['C1', 'D1', 'C9']).map((x) => [x.conversation_id, x.status, x.error_code])).toEqual([
        ['C1', 'ok', ''],
        ['D1', 'unsupported', 'scope-ignored'],
      ]);
      expect(r.sweepStates([])).toEqual([]);
      expect(r.sweepHits('C1', '').map((h) => h.reply_ts)).toEqual(['1700000500.000100', '1700000800.000100']);
      expect(r.sweepHits('C1', '1700000500.000100')).toEqual([
        { conversation_id: 'C1', reply_ts: '1700000800.000100', thread_ts: '1600000000.000100' },
      ]);
      // No client.counts read yet: no threads section.
      expect(r.threadCounts()).toBeNull();
    } finally {
      r.close();
    }
  });

  it("reads client.counts' threads section (ext version 3)", () => {
    const dir = seeded();
    const db = new Database(join(dir, 'slacrawl.db'));
    const at = '2026-10-01T00:00:00Z';
    db.prepare('INSERT INTO brief_thread_counts(id,has_unreads,mention_count,updated_at) VALUES(1,1,2,?)').run(at);
    db.prepare(
      "INSERT INTO brief_thread_counts_by_channel(conversation_id,unread_count,mention_count,updated_at) VALUES('C1',3,1,?),('D1',0,1,?)",
    ).run(at, at);
    db.close();
    const r = SlackStoreReader.open(dir);
    try {
      expect(r.threadCounts()).toEqual({
        has_unreads: 1,
        mention_count: 2,
        channels: [
          { conversation_id: 'C1', unread_count: 3, mention_count: 1 },
          { conversation_id: 'D1', unread_count: 0, mention_count: 1 },
        ],
      });
    } finally {
      r.close();
    }
  });

  it('never writes the store', () => {
    const dir = seeded();
    const before = statSync(join(dir, 'slacrawl.db')).mtimeMs;
    const r = SlackStoreReader.open(dir);
    r.catalog();
    r.messagesAfter('C1', '0', null, ME, 10);
    r.seenUserIds(['C1', 'D1'], ME);
    r.followedThreads();
    r.sweepStates(['C1']);
    r.sweepHits('C1', '');
    r.threadCounts();
    r.close();
    expect(statSync(join(dir, 'slacrawl.db')).mtimeMs).toBe(before);
  });
});
it('seeks exact native mention input and returns unknown for missing/deleted helper messages', () => {
  const r = SlackStoreReader.open(seeded());
  expect(r.chatMentionMessage('C1', '1700000100.000100', ME)).toMatchObject({ text: 'hi <@U0ME>', mentions_self: 1 });
  expect(r.chatMentionMessage('C1', '1700000300.000100', ME)).toBeNull();
  expect(r.chatMentionMessage('C1', '1700000150.000100', ME)).toBeNull();
  r.close();
});

describe('emoji (brief_ext 6)', () => {
  it('returns each listed name with its address or its alias target, by name', () => {
    const dir = store();
    const db = createSlacrawlDb(dir);
    const add = db.prepare(
      "INSERT INTO brief_emoji(team_id,name,url,alias_for,updated_at) VALUES('T0ACME',?,?,?,'now')",
    );
    add.run('zed', 'https://emoji.slack-edge.com/T0ACME/zed/1.png', null);
    add.run('nick', null, 'zed');
    db.close();
    const reader = SlackStoreReader.open(dir);
    try {
      expect(reader.emoji()).toEqual([
        { name: 'nick', url: null, alias_for: 'zed' },
        { name: 'zed', url: 'https://emoji.slack-edge.com/T0ACME/zed/1.png', alias_for: null },
      ]);
    } finally {
      reader.close();
    }
  });

  // Value: protects=a store an older helper wrote (the Windows source build can lag the macOS release) still opens and reads, and only its missing emoji list is refused; fails_when=the reader requires brief_emoji at extension 5, or emoji() reads a table that is not there; why_new=brief_ext 6 is the first schema change since the Windows helper became a separate build; seam=none
  it('opens a store at extension 5 without brief_emoji, and refuses only its emoji list', () => {
    const dir = store();
    const db = createSlacrawlDb(dir);
    db.exec('DROP TABLE brief_emoji; UPDATE brief_ext SET version = 5 WHERE id = 1');
    db.close();
    const reader = SlackStoreReader.open(dir);
    try {
      expect(reader.self()).toBeNull();
      expect(() => reader.emoji()).toThrow(expect.objectContaining({ code: 'slack-schema-drift' }));
    } finally {
      reader.close();
    }
  });

  it('refuses a store at extension 6 that has no brief_emoji', () => {
    const dir = store();
    const db = createSlacrawlDb(dir);
    db.exec('DROP TABLE brief_emoji');
    db.close();
    expect(() => SlackStoreReader.open(dir)).toThrow(expect.objectContaining({ code: 'slack-schema-drift' }));
  });
});
