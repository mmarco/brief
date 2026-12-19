/**
 * The hot-read probe's two safety helpers (scripts/probe-hot-reads.ts,
 * hot-read-probe-and-slow-read-log D1): SQL is printed with every literal
 * masked, and the probe refuses a connection that could write. The probe
 * itself reads the real profile, which `npm test` never does.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import {
  LATEST_SCHEMA_VERSION,
  open,
  openReadOnly,
  ProfileVersionMismatchError,
  readProfileVersion,
  schemaVersionOf,
} from '../src/db/index';
import { openAt } from '../src/db/testing/openAt';
import { seedAllSources, seedRecord } from '../src/db/rag/testing';
import { setChatFollow } from '../src/db/chat/chatLocalState';
import { sourceEligibleSql } from '../src/db/source/sourceRetrieval';
import { setDefaultLevels } from '../src/db/contacts/contactGroups';
import { listInboxConversations } from '../src/db/inbox/inboxConversations';
import { priorityGroupsInUse } from '../src/db/inbox/priorities';
import { listPriorityDoneCounts } from '../src/db/inbox/priorityDone';
import { countPriorityWork, missingPriorityWork } from '../src/db/inbox/priorityAnswers';
import {
  assertReadOnly,
  PRIORITY_STAND_IN_TABLES,
  seedPriorityStandIns,
  setStandInMatching,
  standInDoneMarks,
  standInPriorityTables,
  standInTeamsTables,
  CHAT_UNREAD_STARTS_SCHEMA,
  LOCAL_EMAIL_DRAFTS_SCHEMA,
  FAVORITE_OPT_OUTS_SCHEMA,
  INBOX_FILTERS_SCHEMA,
  maskSql,
  MESSAGE_STARS_SCHEMA,
  nearestRank,
  OUTLOOK_MAIL_SCHEMA,
  RETAINED_RECORDS_SCHEMA,
  SLACK_THREADS_SCHEMA,
  TEAMS_SOURCE_SCHEMA,
  profileFit,
  schemaNeeded,
  skipLine,
} from '../scripts/probe-hot-reads';

describe('nearestRank', () => {
  it('reads the nearest-rank percentile of sorted times', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(nearestRank(twenty, 0.5)).toBe(10);
    expect(nearestRank(twenty, 0.95)).toBe(19);
    expect(nearestRank([3], 0.95)).toBe(3);
    expect(nearestRank([], 0.5)).toBe(0);
  });
});

describe('profileFit', () => {
  it("probes this build's schema and an older one, and refuses a newer or unversioned profile", () => {
    expect(profileFit(70, 70)).toBe('current');
    expect(profileFit(69, 70)).toBe('older');
    expect(profileFit(71, 70)).toBe('refused');
    expect(profileFit(null, 70)).toBe('refused');
  });

  it('the Inbox filter reads need migration 070', () => {
    expect(INBOX_FILTERS_SCHEMA).toBe(70);
  });

  // Reads that carry the chat unread rule need 081 first (the newest gate wins); the rest keep their own gates.
  // Value: protects=an older profile skips All sources' Sent instead of erroring; fails_when=R15 runs on a profile
  // without 128's Teams Sent index over 127's Teams tables; why_new=add-microsoft-teams added Teams messages to Sent,
  // and unify-teams-shared-surfaces re-keyed them and lists them as ordinary Sent rows; seam=schemaNeeded
  // Review D7: the private draft reads (R14's draft page, R12's Drafts count) read 126's origin_record_id and
  // save_policy, so they skip below 126 instead of erroring.
  it('skips the Sent filter read until 128 and private draft reads until 126', () => {
    expect(TEAMS_SOURCE_SCHEMA).toBe(128);
    expect(schemaNeeded('R15: sent page 1, All sources')).toBe(TEAMS_SOURCE_SCHEMA);
    expect(LOCAL_EMAIL_DRAFTS_SCHEMA).toBe(126);
    for (const name of ['R12: inbox filter counts', 'R14: drafts page 1, Email only'])
      expect(schemaNeeded(name), name).toBe(LOCAL_EMAIL_DRAFTS_SCHEMA);
    expect(skipLine('R14: drafts page 1, Email only', 125)).toEqual({
      read: 'R14: drafts page 1, Email only',
      skipped: 'needs schema >= 126',
      profileSchema: 125,
    });
    expect(skipLine('R14: drafts page 1, Email only', 126)).toBeNull();
    expect(schemaNeeded('contact: conversation newest 50')).toBeNull();
    expect(skipLine('R15: sent page 1, All sources', 127)).toEqual({
      read: 'R15: sent page 1, All sources',
      skipped: 'needs schema >= 128',
      profileSchema: 127,
    });
    expect(skipLine('R15: sent page 1, All sources', 128)).toBeNull();
  });

  // Value: protects=the probe still reads a profile older than 082 (the real one until the app migrates it); fails_when=
  // a read running Slack Threads membership, whose authored arm names 082's slack_chat_outgoing_roots index, runs on an
  // older profile and errors; why_new=complete-uat-ws03-chat-threads-stars D3 (authored arm); seam=schemaNeeded
  it('skips every read of Slack Threads membership on a profile older than 082', () => {
    expect(SLACK_THREADS_SCHEMA).toBe(82);
    for (const name of ['R3: chat threads page 1, slack', 'R3: chat threads page 1, slack+imessage'])
      expect(schemaNeeded(name), name).toBe(SLACK_THREADS_SCHEMA);
    expect(schemaNeeded('R3: chat threads page 1, imessage')).toBe(CHAT_UNREAD_STARTS_SCHEMA);
    expect(skipLine('R3: chat threads page 1, slack', 81)).toEqual({
      read: 'R3: chat threads page 1, slack',
      skipped: 'needs schema >= 082',
      profileSchema: 81,
    });
    expect(skipLine('R3: chat threads page 1, slack', 82)).toBeNull();
  });

  // Value: protects=the probe still reads a profile older than 081 (the real one until the app migrates it); fails_when=
  // a read carrying the Messages/WhatsApp unread rule, which names 081's chat_unread_starts, runs on an older profile
  // and errors; why_new=complete-uat-ws02-inbox-unread-attention (durable chat unread); seam=schemaNeeded
  it('skips every read that applies the chat unread start on a profile older than 081', () => {
    expect(CHAT_UNREAD_STARTS_SCHEMA).toBe(81);
    for (const name of [
      'inbox feed page 1',
      'inbox feed page 2',
      'inbox feed page ~22',
      'R3: inbox feed page 1, all sources',
      'R3: inbox feed page 1, unread',
      'content page 1: imessage #11',
      'content page 1: whatsapp #14',
      // An iMessage thread's detail SQL carries the unread rule (chat/adapters/imessage.ts); Slack's alone does not.
      'R3: chat threads page 1, imessage',
    ])
      expect(schemaNeeded(name), name).toBe(CHAT_UNREAD_STARTS_SCHEMA);
    // Content's other sources keep the retained-records gate.
    expect(schemaNeeded('content page 1: slack #13')).toBe(RETAINED_RECORDS_SCHEMA);
    expect(skipLine('inbox feed page 1', 80)).toEqual({
      read: 'inbox feed page 1',
      skipped: 'needs schema >= 081',
      profileSchema: 80,
    });
    expect(skipLine('inbox feed page 1', 81)).toBeNull();
  });

  // Value: protects=the probe still reads a profile older than 083 (the real one until the app migrates it); fails_when=
  // a read that shows or weighs exact-message stars (grouped rows' star origins, Starred and its count, the Prioritized
  // message-star fact), which names 083's message_stars, runs on an older profile and errors; why_new=
  // complete-uat-ws03-chat-threads-stars D4; seam=schemaNeeded
  it('skips every read of exact-message stars on a profile older than 083', () => {
    expect(MESSAGE_STARS_SCHEMA).toBe(83);
    for (const name of [
      'R3: standard conversations page 1',
      'R3: standard unread conversations page 1',
      // harmonize-inbox-view-controls: Sort, People and Attachments, page 2 under Attachments included.
      'R3: standard conversations page 1, oldest first',
      "R3: standard conversations page 1, unread first, from the read part's first cursor",
      'R3: standard conversations page 1, People (most party rows)',
      'R3: standard conversations page 1, Attachments',
      'R3: standard conversations page 2, Attachments',
      'R3: standard conversations page 2, Attachments, set held',
      'R3: prioritized attention conversations page 1, senders kept',
      'R3: prioritized muted conversations page 1, senders kept',
      // R12 also reads 126's private draft columns: its newer gate wins (see the 126 test above).
      'R13: starred page 1, All sources',
      'prioritized: attention counts, every sender',
      'prioritized: unread attention counts, after a commit elsewhere',
      'prioritized: attention conversations page 1, after a commit elsewhere',
      'prioritized: muted conversations page 1, senders kept',
      'prioritized: attention feed page 1, after a commit elsewhere',
      'standard: conversations page 1',
      // add-inbox-priorities 3.3: the priority reads run the attention SQL.
      'R3: prioritized attention conversations page 1, senders kept, grouped by priority',
      'priorities: attention done counts, grouped by priority',
      'priorities: attention work, missing 10 and counts',
    ])
      expect(schemaNeeded(name), name).toBe(MESSAGE_STARS_SCHEMA);
    // The standard feed reads no star.
    expect(schemaNeeded('R3: inbox feed page 1, all sources')).toBe(CHAT_UNREAD_STARTS_SCHEMA);
    expect(skipLine('standard: conversations page 1', 82)).toEqual({
      read: 'standard: conversations page 1',
      skipped: 'needs schema >= 083',
      profileSchema: 82,
    });
    expect(skipLine('standard: conversations page 1', 83)).toBeNull();
  });

  it("skips the Favorites reads on a profile without 096's favorite opt-outs", () => {
    for (const name of [
      'Favorites: conversation set (every Inbox account)',
      'R3: standard conversations page 1, Favorites',
      'R3: standard unread conversations page 1, Favorites',
      'R3: standard conversations page 1, unread first, Favorites',
    ])
      expect(schemaNeeded(name), name).toBe(FAVORITE_OPT_OUTS_SCHEMA);
    // The same reads without the Favorites choice keep their own gate.
    expect(schemaNeeded('R3: standard conversations page 1')).toBe(MESSAGE_STARS_SCHEMA);
    expect(skipLine('R3: standard conversations page 1, Favorites', 95)).toEqual({
      read: 'R3: standard conversations page 1, Favorites',
      skipped: 'needs schema >= 096',
      profileSchema: 95,
    });
    expect(skipLine('R3: standard conversations page 1, Favorites', 96)).toBeNull();
  });

  // Value: protects=the probe still reads a profile older than 072 (the real one until the app migrates it); fails_when=
  // a read bound by SOURCE_ELIGIBLE, which names 072's outlook_mail_messages, runs on an older profile and errors or
  // kills the probe; why_new=add-microsoft-outlook-mail 2.2 review; seam=schemaNeeded
  it('skips every read bound by source eligibility on a profile older than 072', () => {
    expect(OUTLOOK_MAIL_SCHEMA).toBe(72);
    for (const name of ['resolvePeople "ma"', 'findPeople "john"', 'people by group'])
      expect(schemaNeeded(name), name).toBe(OUTLOOK_MAIL_SCHEMA);
    expect(skipLine('findPeople "the"', 71)).toEqual({
      read: 'findPeople "the"',
      skipped: 'needs schema >= 072',
      profileSchema: 71,
    });
    expect(skipLine('findPeople "the"', 72)).toBeNull();
  });

  // Value: protects=the probe still reads a profile older than 079 (the real one until the app migrates it); fails_when=
  // a read bound by retrieval eligibility or Content's retained history, which name 079's source_record_lifecycle, runs
  // on an older profile and errors; why_new=retain-deleted-source-records 3.3; seam=schemaNeeded
  it('skips every read bound by retrieval eligibility on a profile older than 079', () => {
    expect(RETAINED_RECORDS_SCHEMA).toBe(79);
    for (const name of [
      'list_records: newest 50, all sources',
      'list_records: gmail',
      'list_threads: first 20, all sources',
      'count_records: all, by source',
      'lexicalSearch "meeting"',
      'countBySource "meeting"',
      'collapseToRecords "meeting"',
      'composeWithPeople "meeting"',
      'attachPlaces "meeting"',
      'content page 1: gmail #3',
    ])
      expect(schemaNeeded(name), name).toBe(RETAINED_RECORDS_SCHEMA);
    for (const name of [
      'content: inspection summaries',
      'sync snapshots (Settings)',
      'status facts, all accounts (Settings)',
    ]) {
      expect(skipLine(name, 108)?.skipped).toBe('needs schema >= 109');
      expect(skipLine(name, 109)).toBeNull();
    }
    expect(skipLine('lexicalSearch "the"', 78)).toEqual({
      read: 'lexicalSearch "the"',
      skipped: 'needs schema >= 079',
      profileSchema: 78,
    });
    expect(skipLine('lexicalSearch "the"', 79)).toBeNull();
  });
});

describe('maskSql', () => {
  it('replaces every quoted literal with ?, including one with an escaped quote', () => {
    expect(maskSql("SELECT 1 FROM t WHERE a='ana@work.com' AND b IN ('x','y') AND c='it''s here'")).toBe(
      "SELECT 1 FROM t WHERE a='?' AND b IN ('?','?') AND c='?'",
    );
    expect(maskSql("SELECT '' , 'a''''b'")).toBe("SELECT '?' , '?'");
    expect(maskSql("SELECT 'it''s' || 'x'")).not.toMatch(/it|x'/);
  });

  it('collapses whitespace and caps at 240 characters', () => {
    expect(maskSql('  SELECT\n\t a,\n   b   FROM  t  ')).toBe('SELECT a, b FROM t');
    const long = maskSql(`SELECT ${'column_name, '.repeat(40)} FROM t WHERE x='secret'`);
    expect(long).toHaveLength(240);
    expect(long).not.toContain('secret');
  });
});

describe('assertReadOnly', () => {
  it('throws on a writable connection', () => {
    const db = new Database(':memory:');
    try {
      expect(() => assertReadOnly(db)).toThrow(/writable/);
    } finally {
      db.close();
    }
  });

  it('accepts a read-only connection to a profile and leaves it without the probe table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      open(path).close();
      const reader = openReadOnly(path);
      try {
        expect(() => assertReadOnly(reader)).not.toThrow();
      } finally {
        reader.close();
      }
      const check = new Database(path, { readonly: true });
      try {
        expect(check.prepare(`SELECT 1 FROM sqlite_master WHERE name='__probe'`).get()).toBeUndefined();
      } finally {
        check.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("openReadOnly's older-profile option (the probe's one open)", () => {
  const profile = (dir: string, name: string) => join(dir, name);

  it('opens an older profile read-only as it is, and reports its version from that connection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = profile(dir, 'older.db');
      openAt(path, INBOX_FILTERS_SCHEMA - 1).close();
      expect(() => openReadOnly(path)).toThrow(ProfileVersionMismatchError);
      const reader = openReadOnly(path, { allowOlder: true });
      try {
        expect(schemaVersionOf(reader)).toBe(INBOX_FILTERS_SCHEMA - 1);
        expect(() => assertReadOnly(reader)).not.toThrow();
        expect(() => reader.prepare('DELETE FROM source_records').run()).toThrow(/readonly/);
      } finally {
        reader.close();
      }
      // Read as it is: no migration ran.
      expect(readProfileVersion(path)).toBe(INBOX_FILTERS_SCHEMA - 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still refuses a newer or an unversioned profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const newer = profile(dir, 'newer.db');
      const db = open(newer);
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, 0)').run(LATEST_SCHEMA_VERSION + 1);
      db.close();
      expect(() => openReadOnly(newer, { allowOlder: true })).toThrow(ProfileVersionMismatchError);
      const unversioned = profile(dir, 'unversioned.db');
      const plain = new Database(unversioned);
      plain.exec('CREATE TABLE t(x)');
      plain.close();
      expect(() => openReadOnly(unversioned, { allowOlder: true })).toThrow(ProfileVersionMismatchError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// add-inbox-priorities 3.3: the real profile is older than 097 and 098. The probe reads it through TEMP stand-ins of
// the new tables, and seeds synthetic priorities and matches into those stand-ins only, so the grouped path runs.
describe('priority stand-ins (an older profile, read-only)', () => {
  const NOW = Date.UTC(2026, 10, 30, 12);
  const ME = 'me@example.test';
  const tablesIn = (db: Database.Database, schema: 'main' | 'temp'): string[] =>
    (
      db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type='table' ORDER BY name`).all() as {
        name: string;
      }[]
    )
      .map((r) => r.name)
      .filter((name) => (PRIORITY_STAND_IN_TABLES as readonly string[]).includes(name));
  const teamsTempTables = (db: Database.Database): string[] =>
    db
      .prepare(`SELECT name FROM temp.sqlite_master WHERE type='table' AND name LIKE 'teams_%' ORDER BY name`)
      .pluck()
      .all() as string[];
  /** A 096 profile with `n` featured incoming Gmail messages in the match window, one a day. */
  const olderProfile = (path: string, n: number): void => {
    const db = openAt(path, 96);
    setDefaultLevels(db, { unknown: 'usual' }, 0);
    for (let i = 0; i < n; i++)
      seedRecord(db, 'gmail', `m${i}`, {
        accountKey: ME,
        edit: (p) => {
          if (p.source !== 'gmail') return;
          const at = NOW - (i + 1) * 3_600_000;
          p.timestamp = at;
          p.sentAt = at;
          p.receivedAt = at;
          p.participants = [
            { role: 'sender', kind: 'email', value: 'person@example.test' },
            { role: 'to', kind: 'email', value: ME },
          ];
        },
      });
    db.close();
  };

  it('creates TEMP stand-ins, seeds them only, runs the three reads and leaves the file unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      olderProfile(path, 13);
      const before = statSync(path);
      const reader = openReadOnly(path, { allowOlder: true });
      try {
        assertReadOnly(reader);
        expect(standInDoneMarks(reader)).toBe('profile');
        expect(standInPriorityTables(reader)).toEqual({
          conversation_star_opt_outs: 'temp-empty',
          inbox_priorities: 'temp-empty',
          inbox_priority_answers: 'temp-empty',
          inbox_priority_state: 'temp-empty',
          inbox_conversation_answered: 'temp-empty',
        });
        expect(standInTeamsTables(reader)).toBe('temp-empty');
        expect(tablesIn(reader, 'main')).toEqual([]);
        expect(tablesIn(reader, 'temp')).toEqual([...PRIORITY_STAND_IN_TABLES].sort());
        // 13 candidates, newest first: every 6th (0, 6, 12) gets one synthetic match.
        expect(seedPriorityStandIns(reader, NOW)).toEqual({
          priorities: 'temp-seeded',
          syntheticPriorities: 4,
          sampledCandidates: 13,
          syntheticMatches: 3,
        });
        const count = (table: string): number =>
          (reader.prepare(`SELECT count(*) n FROM temp.${table}`).get() as { n: number }).n;
        expect(count('inbox_priorities')).toBe(4);
        expect(count('inbox_priority_answers')).toBe(3);
        expect(reader.prepare('SELECT matching_on FROM temp.inbox_priority_state').pluck().all()).toEqual([1]);
        expect(priorityGroupsInUse(reader)).toBe(true);

        const page = listInboxConversations(reader, { mode: 'prioritized', bucket: 'attention', limit: 50 }, NOW);
        const groups = new Set(page.rows.map((row) => row.priorityGroup?.id));
        expect(groups.has('probe-priority-1')).toBe(true);
        expect(groups.has('probe-priority-2')).toBe(true);
        expect(listPriorityDoneCounts(reader, {}, NOW)).toEqual([]);
        expect(missingPriorityWork(reader, NOW, 10)).toHaveLength(10);
        expect(countPriorityWork(reader, NOW)).toEqual({ missing: 13, total: 13 });

        // The ungrouped baseline: matching off in the TEMP state only.
        setStandInMatching(reader, false);
        expect(priorityGroupsInUse(reader)).toBe(false);
        setStandInMatching(reader, true);
        expect(priorityGroupsInUse(reader)).toBe(true);
      } finally {
        reader.close();
      }
      const after = statSync(path);
      expect(after.size).toBe(before.size);
      expect(after.mtimeMs).toBe(before.mtimeMs);
      expect(readProfileVersion(path)).toBe(96);
      const check = new Database(path, { readonly: true });
      try {
        expect(tablesIn(check, 'main')).toEqual([]);
      } finally {
        check.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the existing priority state and answers on schema 103 without writing the profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      const writer = openAt(path, 103);
      writer.prepare('UPDATE inbox_priority_state SET matching_on=1 WHERE id=1').run();
      writer.close();
      const reader = openReadOnly(path, { allowOlder: true });
      try {
        assertReadOnly(reader);
        standInPriorityTables(reader);
        expect(reader.prepare('SELECT matching_on,mode_revision FROM inbox_priority_state').get()).toEqual({
          matching_on: 1,
          mode_revision: 0,
        });
        expect(missingPriorityWork(reader, NOW, 10)).toEqual([]);
        expect(seedPriorityStandIns(reader, NOW).priorities).toBe('profile');
      } finally {
        reader.close();
      }
      expect(readProfileVersion(path)).toBe(103);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("measures a current profile's own tables as they are and adds nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      open(path).close();
      const reader = openReadOnly(path);
      try {
        assertReadOnly(reader);
        expect(Object.values(standInPriorityTables(reader))).toEqual(PRIORITY_STAND_IN_TABLES.map(() => 'profile'));
        expect(standInTeamsTables(reader)).toBe('profile');
        expect(teamsTempTables(reader)).toEqual([]);
        expect(seedPriorityStandIns(reader, NOW)).toEqual({
          priorities: 'profile',
          syntheticPriorities: 0,
          sampledCandidates: 0,
          syntheticMatches: 0,
        });
        expect(tablesIn(reader, 'temp')).toEqual([]);
        expect(() => setStandInMatching(reader, true)).toThrow(/stand-in/);
      } finally {
        reader.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Value: protects=every read bound by source eligibility (the one rule names 127's Teams tables) prepares on a
  // profile from before 127, with or without the earlier Teams tables, and the profile file stays unchanged;
  // fails_when=the probe reads 112 to 126's Teams tables, which are keyed by account_key, or none exist;
  // why_new=unify-teams-shared-surfaces; seam=standInTeamsTables
  it("gives a profile before 127 empty TEMP Teams tables of 127's shape, over the earlier Teams tables too", () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      openAt(path, 126).close();
      const before = readFileSync(path);
      const reader = openReadOnly(path, { allowOlder: true });
      try {
        assertReadOnly(reader);
        expect(standInTeamsTables(reader)).toBe('temp-empty');
        expect(teamsTempTables(reader)).toEqual(['teams_conversations', 'teams_messages']);
        const columns = reader.prepare("SELECT name FROM pragma_table_info('teams_messages','temp')").pluck().all();
        expect(columns).toEqual(expect.arrayContaining(['record_id', 'account_id', 'conversation', 'direction']));
        expect(
          reader
            .prepare("SELECT count(*) FROM pragma_table_info('teams_messages','main') WHERE name='record_id'")
            .pluck()
            .get(),
        ).toBe(0);
        // The one eligibility rule now prepares: the unqualified names resolve to the TEMP tables.
        expect(
          reader
            .prepare(
              `SELECT count(*) FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
               WHERE ${sourceEligibleSql('r', 'c', 'active')}`,
            )
            .pluck()
            .get(),
        ).toBe(0);
      } finally {
        reader.close();
      }
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a profile without 092's Done marks a TEMP stand-in with 098's columns", () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      openAt(path, 91).close();
      const reader = openReadOnly(path, { allowOlder: true });
      try {
        assertReadOnly(reader);
        expect(standInDoneMarks(reader)).toBe('temp-empty');
        const columns = (
          reader.prepare('PRAGMA temp.table_info(inbox_conversation_done)').all() as { name: string }[]
        ).map((c) => c.name);
        expect(columns).toEqual(expect.arrayContaining(['previous_done_through', 'previous_updated_at']));
      } finally {
        reader.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Value: protects=importing the probe for its helpers never runs it (it reads the REAL profile in place), while
// `npm run probe:hot-reads` still does; fails_when=main() is guarded only by VITEST, so a vite-node script that imports
// maskSql runs the in-place probe; why_new=8.4 review M4 (it happened during 8.4); seam=the module's entry guard
describe('the probe runs only as the entry module', () => {
  const viteNode = resolve('node_modules', 'vite-node', 'vite-node.mjs');
  const probe = resolve('scripts', 'probe-hot-reads.ts');
  // A child outside Vitest, with HOME in a temp folder: a probe that ran anyway finds no profile there and says so.
  const run = (dir: string, args: string[]) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')));
    return spawnSync(process.execPath, [viteNode, ...args], {
      cwd: resolve('.'),
      env: {
        ...env,
        HOME: dir,
        USERPROFILE: dir,
        APPDATA: join(dir, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(dir, 'AppData', 'Local'),
      },
      encoding: 'utf8',
    });
  };

  it('an importing script gets the helpers and the probe does not run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const importer = join(dir, 'importer.ts');
      writeFileSync(importer, `import { maskSql } from ${JSON.stringify(probe)};\nconsole.log(maskSql("x = 'v'"));\n`);
      const child = run(dir, [importer]);
      expect(child.stdout).not.toContain('"step"');
      expect(child.stdout.trim()).toBe("x = '?'");
      expect(child.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // The newest profile without Outlook Mail's tables: 071, so the attention reads (which need 071's columns) still run.
  it('reads a populated 071 profile to its footer, reporting the eligibility-bound reads as skipped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      const db = openAt(path, 71);
      seedAllSources(db);
      db.close();
      const before = readFileSync(path);
      const child = run(dir, ['--script', probe, '--profile', path]);
      expect(child.status).toBe(0);
      const lines = child.stdout
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines.filter((line) => 'error' in line)).toEqual([]);
      const skipped = lines
        .filter((line) =>
          ['needs schema >= 072', 'needs schema >= 079', 'needs schema >= 081', 'needs schema >= 109'].includes(
            line.skipped as string,
          ),
        )
        .map((line) => line.read as string);
      for (const prefix of [
        'list_records: ',
        'list_threads: ',
        'count_records: ',
        'resolvePeople ',
        'findPeople ',
        'lexicalSearch ',
        'countBySource ',
        'content page 1: ',
        'content: inspection summaries',
      ])
        expect(
          skipped.some((read) => read.startsWith(prefix)),
          prefix,
        ).toBe(true);
      const privateDraftSkips = lines.filter((line) => line.skipped === 'needs schema >= 126').map((line) => line.read);
      expect(privateDraftSkips).toEqual(['R12: inbox filter counts', 'R14: drafts page 1, Email only']);
      // All sources' Sent also lists Teams messages, so it skips below 128 instead of erroring.
      expect(lines.find((line) => line.read === 'R15: sent page 1, All sources')).toMatchObject({
        skipped: 'needs schema >= 128',
        profileSchema: 71,
      });
      // The reads that apply the chat unread start skip below 081 instead of erroring, Slack Threads membership below
      // 082, and the reads of exact-message stars (grouped rows, Starred, the filter counts, Prioritized) below 083.
      const chatUnreadSkips = lines.filter((line) => line.skipped === 'needs schema >= 081').map((line) => line.read);
      for (const read of ['inbox feed page 1']) expect(chatUnreadSkips, read).toContain(read);
      const threadSkips = lines.filter((line) => line.skipped === 'needs schema >= 082').map((line) => line.read);
      for (const read of ['R3: chat threads page 1, slack']) expect(threadSkips, read).toContain(read);
      const starSkips = lines.filter((line) => line.skipped === 'needs schema >= 083').map((line) => line.read);
      for (const read of [
        'standard: conversations page 1',
        'R3: standard conversations page 1, oldest first',
        "R3: standard conversations page 1, unread first, from the read part's first cursor",
        'R3: standard conversations page 1, Attachments',
        'R3: standard conversations page 2, Attachments',
        'R3: standard conversations page 2, Attachments, set held',
        'prioritized: attention counts, every sender',
        'prioritized-sender-lists',
      ])
        expect(starSkips, read).toContain(read);
      expect(lines.at(-1)).toMatchObject({ step: 'footer', sizeUnchanged: true, mtimeUnchanged: true });
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  // Value: protects=a pre-081 profile holding an iMessage thread root (the real one has them) reads to its footer: the
  // iMessage thread reads, whose detail SQL carries the chat unread rule, are skipped instead of throwing SqliteError,
  // and Slack's, whose membership names 082's index, too; fails_when=CHAT_UNREAD_READS or the Slack Threads gate misses
  // a thread read; why_new=task 2 review (finding 2), WS-03 D3; seam=the probe as a child
  it('skips the thread reads on an 080 profile with an iMessage thread root, Slack’s until 082', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      const db = openAt(path, 80);
      seedAllSources(db);
      const root = seedRecord(db, 'imessage', 'root');
      seedRecord(db, 'imessage', 'reply', {
        edit: (p) => {
          if (p.source === 'imessage') p.replyToGuid = 'root';
        },
      });
      // A followed iMessage discussion: its thread page reads the detail SQL that carries the unread rule.
      setChatFollow(
        db,
        { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'root' },
        true,
        1,
      );
      db.close();
      const child = run(dir, ['--script', probe, '--profile', path]);
      expect(child.status).toBe(0);
      const lines = child.stdout
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines.filter((line) => 'error' in line)).toEqual([]);
      const byRead = (read: string) => lines.find((line) => line.read === read);
      expect(lines.find((line) => line.step === 'header')).toMatchObject({ teamsTables: 'temp-empty' });
      expect(byRead('R3: chat threads page 1, imessage')).toMatchObject({
        skipped: 'needs schema >= 081',
        profileSchema: 80,
      });
      for (const read of ['R3: chat threads page 1, slack', 'R3: chat threads page 1, slack+imessage'])
        expect(byRead(read), read).toMatchObject({ skipped: 'needs schema >= 082', profileSchema: 80 });
      // The private draft page reads 126's columns (review D7).
      expect(byRead('R14: drafts page 1, Email only')).toMatchObject({
        skipped: 'needs schema >= 126',
        profileSchema: 80,
      });
      expect(lines.at(-1)).toMatchObject({ step: 'footer', sizeUnchanged: true, mtimeUnchanged: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  // Value: protects=the attention reads (Prioritized and the new priority reads) run on a profile older than 097 and
  // 098, as the real one is, and the grouped path runs on seeded TEMP stand-ins; fails_when=a stand-in is missing, a
  // seed writes the profile, or a new read is not selected by --only attention; why_new=add-inbox-priorities 3.3;
  // seam=the probe as a child
  it('reads the attention set on a 096 profile through seeded TEMP stand-ins, file unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const path = join(dir, 'brief.db');
      const db = openAt(path, 96);
      seedAllSources(db);
      setDefaultLevels(db, { unknown: 'usual' }, 0);
      const now = Date.now();
      for (let i = 0; i < 7; i++)
        seedRecord(db, 'gmail', `recent-${i}`, {
          accountKey: 'me@example.test',
          edit: (p) => {
            if (p.source !== 'gmail') return;
            const at = now - (i + 1) * 3_600_000;
            p.timestamp = at;
            p.sentAt = at;
            p.receivedAt = at;
            p.participants = [
              { role: 'sender', kind: 'email', value: 'person@example.test' },
              { role: 'to', kind: 'email', value: 'me@example.test' },
            ];
          },
        });
      db.close();
      const before = readFileSync(path);
      const child = run(dir, ['--script', probe, '--profile', path, '--only', 'attention']);
      expect(child.status).toBe(0);
      const lines = child.stdout
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(lines.filter((line) => 'error' in line)).toEqual([]);
      expect(lines.filter((line) => 'skipped' in line)).toEqual([]);
      const stand = lines.find((line) => line.step === 'priority-stand-ins');
      expect(stand).toMatchObject({
        priorities: 'temp-seeded',
        syntheticPriorities: 4,
        tables: {
          conversation_star_opt_outs: 'temp-empty',
          inbox_priorities: 'temp-empty',
          inbox_priority_answers: 'temp-empty',
          inbox_priority_state: 'temp-empty',
          inbox_conversation_answered: 'temp-empty',
        },
      });
      expect(stand?.syntheticMatches as number).toBeGreaterThanOrEqual(2);
      expect(lines.find((line) => line.step === 'priority-groups')).toEqual({ step: 'priority-groups', inUse: true });
      for (const read of [
        'R3: prioritized attention conversations page 1, senders kept',
        'R3: prioritized attention conversations page 1, senders kept, grouped by priority',
        'priorities: attention done counts, grouped by priority',
        'priorities: attention work, missing 10 and counts',
      ]) {
        const line = lines.find((l) => l.read === read);
        expect(line, read).toBeDefined();
        expect(typeof line?.resultSize, read).toBe('number');
        expect(typeof line?.medianMs, read).toBe('number');
      }
      expect(lines.find((line) => line.step === 'priority-work-counts')).toMatchObject({
        step: 'priority-work-counts',
      });
      expect(lines.at(-1)).toMatchObject({ step: 'footer', sizeUnchanged: true, mtimeUnchanged: true });
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('run as the entry (npm run probe:hot-reads), it runs and reports a missing profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const child = run(dir, ['--script', probe, '--profile', join(dir, 'missing.db')]);
      expect(child.stdout).toContain('profile-not-found');
      expect(child.status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
