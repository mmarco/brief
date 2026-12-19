/**
 * Hot-read probe (hot-read-probe-and-slow-read-log D1): times the reads the
 * 2026-10-02 architecture review timed, on the REAL profile, read-only.
 *
 *   npm run probe:hot-reads -- [--profile <path to brief.db>] [--counts] [--sizes] [--only <text>]
 *
 * That runs `vite-node --script`, so the probe knows it is the entry (`isEntryModule`); importing this file for
 * its helpers never runs it, and nor does a bare `vite-node scripts/probe-hot-reads.ts`.
 *
 * It is the one named exception to "real-profile checks run on a copy"
 * (CLAUDE.md, "Profile and migrations"), under two rules:
 *
 * - READ-ONLY. The profile is opened through `openReadOnly` with
 *   `allowOlder` (this build's schema, or an OLDER one the app has not yet
 *   migrated, read as it is; a newer or unversioned profile is refused), and
 *   the probe exits before its first read unless the connection says it is
 *   read-only AND a `CREATE TABLE` is refused. On an older profile a read that
 *   needs a newer schema prints a `skipped` line naming the version it needs,
 *   never a migration. Nothing writes, migrates, analyzes or vacuums the file.
 *   Brief may be running on it meanwhile: WAL gives each statement a
 *   consistent snapshot.
 * - AGGREGATES ONLY. Every result is counted and discarded inside `measure`.
 *   The only strings printed are read names chosen here, SQL with every quoted
 *   literal masked (`maskSql`), query-plan lines (masked the same way) and
 *   numbers. Query words are constants typed below, never taken from the data;
 *   the Contact it opens is chosen in-process and its id is never printed.
 *
 * Output is JSON lines: a header (schema, size, main table counts), one object
 * per read `{read, coldMs, warmMs, resultSize, statements, distinctStatements,
 * slowest: [{ms, calls, rows, sql, plan}]}`, and a footer confirming the file's
 * size and mtime are unchanged. `--counts` adds row counts per table and the
 * storage pragmas; `--sizes` adds `dbstat` sizes per table (slow: ~20 s on 3.7 GB).
 * `--only <text>` times only the reads whose name contains that text (typed
 * by the person running the probe; it selects reads, it never reaches SQL).
 * A read measured with `repeat` also prints `medianMs` and `p95Ms` over that
 * many more warm runs, both by nearest rank (`nearestRank`, p 0.5 and 0.95).
 * The keyword leg of search only: the semantic leg needs the embedding model.
 *
 * Done marks (prioritized-attention-by-turn 4.1): every Prioritized read names migration 092's
 * `inbox_conversation_done`. On an older profile that has no such table, the probe creates an EMPTY TEMP table of the
 * same name and shape (`standInDoneMarks`), so the statements prepare and every message reads as not Done (as it
 * would on a profile with no marks). A TEMP table lives in this connection's temp store (memory, `temp_store`), never
 * in the profile, and the unqualified name in the app's SQL resolves to it. `ATTACH ':memory:'` does not work here: an
 * attached database takes the connection's read-only flag, so its `CREATE TABLE` is refused.
 *
 * Priorities (add-inbox-priorities 3.3): the attention SQL also names 097's `conversation_star_opt_outs` and 098's
 * `inbox_priorities`, `inbox_priority_answers`, `inbox_priority_state` and `inbox_conversation_answered`. On a profile
 * without them, `standInPriorityTables` creates EMPTY TEMP tables of the same names and shapes (no foreign keys, no
 * triggers). On profiles with the priority tables from before migration 104, TEMP views supply the new column defaults.
 * The three priority reads do not select 098's two new Done columns, so a 092 Done table is read as it is.
 * With empty stand-ins no priority exists and Needs your attention is not grouped, so `seedPriorityStandIns` puts 4
 * synthetic priorities (2 active), matching on and a synthetic match for every 6th of the newest 2,000 candidate
 * messages into the TEMP tables only, never into a profile's own tables. Matching stays off for every read except the
 * grouped ones (`setStandInMatching`), so the other attention reads time the page that is not grouped. One
 * `priority-stand-ins` line says which case applied and how many synthetic matches were added.
 *
 * Teams (unify-teams-shared-surfaces): the one source eligibility rule names 127's `teams_messages` and
 * `teams_conversations`. On a profile before 127, `standInTeamsTables` creates EMPTY TEMP tables of those names and
 * shapes, which also shadow 112 to 126's earlier Teams tables. The header's `teamsTables` says which case applied.
 */
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Statement } from 'better-sqlite3';
import {
  LATEST_SCHEMA_VERSION,
  openReadOnly,
  ProfileVersionMismatchError,
  schemaVersionOf,
  type Db,
} from '../src/db/index';
import { liveProfileDir } from './lib/askBench';
import { isEntryModule } from './lib/entryModule';
import { forgetReadMemos } from '../src/db/readMemo';
import { listInboxFeed } from '../src/db/inbox/inboxFeed';
import { forgetSenderLevels, inboxAttentionCounts, prioritizedFilter } from '../src/db/inbox/inboxAttention';
import { inboxScopeAccounts, listInboxConversations } from '../src/db/inbox/inboxConversations';
import { INBOX_TABLE } from '../src/db/inbox/inboxIdentity';
import { listWhere, visibleInboxAccounts } from '../src/db/inbox/inboxMembership';
import { inboxFilterCounts } from '../src/db/inbox/inboxFilterCounts';
import { listInboxStarred } from '../src/db/inbox/inboxStarred';
import { listInboxDrafts, listInboxSent } from '../src/db/inbox/inboxOutbox';
import { priorityGroupsInUse } from '../src/db/inbox/priorities';
import { listPriorityDoneCounts } from '../src/db/inbox/priorityDone';
import { countPriorityWork, missingPriorityWork } from '../src/db/inbox/priorityAnswers';
import { listChatThreads } from '../src/db/chat/chatThreads';
import type { ChatSource } from '../src/shared/web/chat';
import { inspectContent, inspectionSummaries, listInspectedContent } from '../src/db/source/sourceInspection';
import { conversationsWithAttachments } from '../src/db/source/sourceAttachments';
import { getContact, listContacts, listContactsPage, listPeopleByGroup } from '../src/db/contacts/contacts';
import { listIdentitiesPage } from '../src/db/contacts/contactShares';
import {
  contactSourceCounts,
  conversationsOfContact,
  conversationsOfFavorites,
  favoriteContactIds,
  HOLDERS,
  listContactInteractions,
  partyOfContactSql,
} from '../src/db/contacts/contactRelations';
import { getContactComposition } from '../src/db/contacts/contactComposition';
import { contactReplyChannels } from '../src/db/contacts/contactReplyChannels';
import { findPeople, resolvePeople } from '../src/db/contacts/personResolution';
import { listRecords } from '../src/db/recordListing';
import { countRecords, COUNT_GROUP_BY } from '../src/db/recordCounts';
import { listThreads } from '../src/db/threadListing';
import { composeWithPeople, matchPeople } from '../src/db/search';
import { attachPlaces } from '../src/db/searchPlace';
import { collapseToRecords, countBySource, lexicalSearch } from '../src/db/rag/search';
import { listSourceSyncSnapshots } from '../src/db/source/sourceSyncStatus';
import { accountStatusFacts, statusAccounts } from '../src/db/source/sourceStatusMetadata';
import { allDayKeyBounds } from '../src/shared/node/time';
import type { InspectionSource } from '../src/shared/web/sourceInspection';
import type { RetrievalMetadata } from '../src/shared/web/sourceRetrieval';

/** SQL as printed: every quoted literal (escaped quotes included) becomes '?', whitespace collapses, 240 characters at most. */
export function maskSql(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "'?'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** Throws unless `db` is read-only: its flag says so and a `CREATE TABLE` is refused as a read-only write. */
export function assertReadOnly(db: Db): void {
  if (!db.readonly) throw new Error('probe-hot-reads: the connection is writable; refusing to read through it');
  let refused = false;
  try {
    db.exec('CREATE TABLE __probe(x)');
  } catch (error) {
    refused = /readonly/i.test(error instanceof Error ? error.message : '');
  }
  if (!refused) throw new Error('probe-hot-reads: a CREATE TABLE was not refused as read-only');
}

/**
 * Where the Prioritized reads find Done marks: the profile's own 092 table, or, on an older profile, an empty TEMP
 * stand-in of the same shape (no triggers: nothing writes it). Call only after `assertReadOnly`: the stand-in is
 * created in the connection's temp store, held in memory, never in the profile file.
 */
export function standInDoneMarks(db: Db): 'profile' | 'temp-empty' {
  if (db.prepare(`SELECT 1 FROM main.sqlite_master WHERE type='table' AND name='inbox_conversation_done'`).get())
    return 'profile';
  db.pragma('temp_store = MEMORY');
  db.exec(`CREATE TEMP TABLE inbox_conversation_done (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 done_through INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 previous_done_through INTEGER NULL,
 previous_updated_at INTEGER NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID`);
  return 'temp-empty';
}

/**
 * The TEMP stand-ins of 097's and 098's tables, with their shapes and no foreign keys (a TEMP table cannot reference
 * the main tables reliably) or triggers (nothing writes them except the synthetic seed).
 */
const PRIORITY_STAND_INS = {
  conversation_star_opt_outs: `(
 account_id TEXT NOT NULL,
 source TEXT NOT NULL CHECK (source IN ('slack')),
 conversation_id TEXT NOT NULL,
 chosen_at INTEGER NOT NULL,
 PRIMARY KEY (account_id, source, conversation_id)
) WITHOUT ROWID`,
  inbox_priorities: `(
 id TEXT PRIMARY KEY,
 quadrant INTEGER NOT NULL CHECK(quadrant BETWEEN 1 AND 4),
 rank INTEGER NOT NULL,
 text TEXT NOT NULL,
 text_updated_at INTEGER NOT NULL,
 today_marked_at INTEGER NULL,
 group_position INTEGER NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(quadrant,rank)
)`,
  inbox_priority_answers: `(
 record_id TEXT NOT NULL,
 priority_id TEXT NOT NULL,
 probability REAL NOT NULL,
 answered_at INTEGER NOT NULL,
 mode_revision INTEGER NOT NULL DEFAULT 0,
 evidence_signature TEXT NULL,
 evidence_dependencies_json TEXT NULL,
 PRIMARY KEY(record_id,priority_id)
) WITHOUT ROWID`,
  inbox_priority_state: `(
 id INTEGER PRIMARY KEY CHECK(id=1),
 matching_on INTEGER NOT NULL,
 reset_at INTEGER NOT NULL,
 prompt_day TEXT NULL,
 history_enabled INTEGER NOT NULL DEFAULT 0,
 include_sent_replies INTEGER NOT NULL DEFAULT 0,
 mode_revision INTEGER NOT NULL DEFAULT 0,
 teams_mode_revision INTEGER NOT NULL DEFAULT 0
)`,
  inbox_conversation_answered: `(
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 answered_through INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID`,
} as const;
type PriorityStandInTable = keyof typeof PRIORITY_STAND_INS;
/** The tables of 097 and 098 that the attention reads name, in the order the probe checks them. */
export const PRIORITY_STAND_IN_TABLES = Object.keys(PRIORITY_STAND_INS) as PriorityStandInTable[];

const inSchema = (db: Db, schema: 'main' | 'temp', table: string): boolean =>
  db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`).get(table) !== undefined;

/**
 * Where the attention reads find 097's and 098's tables: the profile's own, or an EMPTY TEMP stand-in of the same name
 * and shape. Call only after `assertReadOnly`: a stand-in lives in the connection's temp store, never in the profile.
 */
export function standInPriorityTables(db: Db): Record<PriorityStandInTable, 'profile' | 'profile-view' | 'temp-empty'> {
  const where = {} as Record<PriorityStandInTable, 'profile' | 'profile-view' | 'temp-empty'>;
  for (const table of PRIORITY_STAND_IN_TABLES) {
    if (inSchema(db, 'main', table)) {
      // Keep the profile's rows and indexes. Supply migration 104's and 121's defaults on older profiles.
      const has = (column: string): boolean =>
        db.prepare("SELECT 1 FROM pragma_table_info(?, 'main') WHERE name=?").get(table, column) !== undefined;
      const added: string[] = [];
      if ((table === 'inbox_priority_answers' || table === 'inbox_priority_state') && !has('mode_revision'))
        added.push(
          '0 AS mode_revision',
          table === 'inbox_priority_answers'
            ? 'NULL AS evidence_signature, NULL AS evidence_dependencies_json'
            : '0 AS history_enabled, 0 AS include_sent_replies',
        );
      if (table === 'inbox_priority_state' && !has('teams_mode_revision')) added.push('0 AS teams_mode_revision');
      if (added.length) {
        db.exec(`CREATE TEMP VIEW ${table} AS SELECT *, ${added.join(', ')} FROM main.${table}`);
        where[table] = 'profile-view';
        continue;
      }
      where[table] = 'profile';
      continue;
    }
    db.pragma('temp_store = MEMORY');
    db.exec(`CREATE TEMP TABLE ${table} ${PRIORITY_STAND_INS[table]}`);
    if (table === 'inbox_priority_answers')
      db.exec('CREATE INDEX temp.inbox_priority_answers_priority ON inbox_priority_answers(priority_id)');
    where[table] = 'temp-empty';
  }
  return where;
}

/**
 * Where the reads find 127's Teams tables: the profile's own, or EMPTY TEMP stand-ins of the same names and the columns
 * the shared SQL reads (no foreign keys, no triggers). The one source eligibility rule (`sourceEligibleSql`) names
 * `teams_messages` and `teams_conversations` for every source, so without them no eligibility-bound read prepares on a
 * profile before 127. A profile from 112 to 126 has earlier Teams tables keyed by `account_key`; the TEMP tables
 * shadow them, because an unqualified name resolves to the temp schema first. Before 127 no record has the kind
 * `teams`, so the empty tables change no result. Call only after `assertReadOnly`: the stand-ins live in the
 * connection's temp store, never in the profile.
 */
export function standInTeamsTables(db: Db): 'profile' | 'temp-empty' {
  const shared = db.prepare("SELECT 1 FROM pragma_table_info('teams_messages','main') WHERE name='record_id'").get();
  if (shared) return 'profile';
  db.pragma('temp_store = MEMORY');
  db.exec(`CREATE TEMP TABLE teams_conversations (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 kind TEXT NOT NULL,
 team_id TEXT,
 name TEXT NOT NULL,
 accessible INTEGER NOT NULL,
 PRIMARY KEY(account_id,conversation)
) WITHOUT ROWID`);
  db.exec(`CREATE TEMP TABLE teams_messages (
 record_id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 message TEXT NOT NULL,
 parent TEXT,
 timestamp INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 direction TEXT NOT NULL,
 mentions_self INTEGER NOT NULL,
 context TEXT NOT NULL,
 normalized_title TEXT,
 normalized_body TEXT NOT NULL,
 normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL,
 payload TEXT,
 UNIQUE(account_id,conversation,message)
)`);
  db.exec(
    'CREATE INDEX temp.teams_chat_history ON teams_messages(account_id,conversation,timestamp DESC,record_id DESC)',
  );
  return 'temp-empty';
}

/** The candidate messages the synthetic seed samples (newest first) and the step between two sampled ones. */
export const PROBE_MATCH_SAMPLE = 2000;
export const PROBE_MATCH_EVERY = 6;
/** The tables the synthetic seed writes: it runs only when all three are TEMP stand-ins and none is the profile's. */
const SEEDED_TABLES = ['inbox_priorities', 'inbox_priority_answers', 'inbox_priority_state'] as const;
const seedable = (db: Db): boolean =>
  SEEDED_TABLES.every((table) => !inSchema(db, 'main', table) && inSchema(db, 'temp', table));

/**
 * Puts synthetic priorities and matches into the TEMP stand-ins only, so Needs your attention is grouped: matching on
 * (reset_at 0, so every Done mark counts in the done reads), 4 priorities with the constant texts `probe priority 1`
 * to `probe priority 4` (quadrants 1 to 4, rank 0; the first 2 active with group positions 0 and 1), and a match at
 * 0.9 for every 6th of the newest 2,000 candidate messages (featured, not muted, incoming, in the 30-day window, as
 * `missingPriorityWork` lists them), alternately for the 2 active priorities. The ids stay in-process. On a profile
 * that has the tables, nothing is added.
 */
export function seedPriorityStandIns(
  db: Db,
  now: number,
): {
  priorities: 'profile' | 'temp-seeded';
  syntheticPriorities: number;
  sampledCandidates: number;
  syntheticMatches: number;
} {
  if (!seedable(db))
    return { priorities: 'profile', syntheticPriorities: 0, sampledCandidates: 0, syntheticMatches: 0 };
  const ids = [1, 2, 3, 4].map((n) => `probe-priority-${n}`);
  const priority = db.prepare(
    `INSERT INTO temp.inbox_priorities(id,quadrant,rank,text,text_updated_at,today_marked_at,group_position,created_at,updated_at)
     VALUES(?,?,0,?,?,NULL,?,?,?)`,
  );
  const answer = db.prepare(
    'INSERT INTO temp.inbox_priority_answers(record_id,priority_id,probability,answered_at) VALUES(?,?,0.9,?)',
  );
  return db.transaction(() => {
    db.prepare(
      'INSERT OR REPLACE INTO temp.inbox_priority_state(id,matching_on,reset_at,prompt_day) VALUES(1,1,0,NULL)',
    ).run();
    ids.forEach((id, i) => priority.run(id, i + 1, `probe priority ${i + 1}`, now, i < 2 ? i : null, now, now));
    const sample = missingPriorityWork(db, now, PROBE_MATCH_SAMPLE).map((work) => work.recordId);
    let matches = 0;
    for (let i = 0; i < sample.length; i += PROBE_MATCH_EVERY) {
      answer.run(sample[i], ids[(i / PROBE_MATCH_EVERY) % 2], now);
      matches += 1;
    }
    return {
      priorities: 'temp-seeded' as const,
      syntheticPriorities: ids.length,
      sampledCandidates: sample.length,
      syntheticMatches: matches,
    };
  })();
}

/** Turns matching on or off in the seeded TEMP state only; refuses a profile's own state table. */
export function setStandInMatching(db: Db, on: boolean): void {
  if (!seedable(db)) throw new Error('probe-hot-reads: matching is switched only in a seeded stand-in');
  db.prepare('UPDATE temp.inbox_priority_state SET matching_on=? WHERE id=1').run(on ? 1 : 0);
}

/**
 * The plan lines of the turn test's last-sent lookup (alias `s`), its held-row check (inboxHeldWhere's `sr`, which the
 * statement's other source_records lookups share) and the Done lookup (`cd`).
 */
export function turnPlanLines(plan: readonly string[]): string[] {
  return plan.filter((line) => /^(SEARCH|SCAN) (s|sr|cd)\b/.test(line));
}

/** The schema the Inbox filter reads (R12–R15) need: migration 070 (consolidate-inbox-filters). */
export const INBOX_FILTERS_SCHEMA = 70;
/**
 * R12 and R14 also read the private email draft tables: 078 added them, and 126 (local email drafts) added the
 * `origin_record_id` and `save_policy` columns that the Drafts page and count read (`boundPrivateDraft`,
 * `src/db/inbox/inboxOutbox.ts`). On an older profile those reads cannot prepare.
 */
export const LOCAL_EMAIL_DRAFTS_SCHEMA = 126;
/** The reply channels read the user's saved choices from migration 087's `contact_reply_channels` (D148). */
export const REPLY_CHOICES_SCHEMA = 87;

/**
 * The schema the reads bound by source eligibility need: migration 072 (add-microsoft-outlook-mail). `SOURCE_ELIGIBLE`
 * names `outlook_mail_messages` to hide a message whose folder Brief does not hold (D142), so on an older profile those
 * reads cannot prepare.
 */
export const OUTLOOK_MAIL_SCHEMA = 72;

/**
 * The schema the reads bound by retrieval eligibility need: migration 079 (retain-deleted-source-records). Search,
 * Ask's record, thread and count reads and Content pages also read records retained Deleted at source, which name 079's
 * `source_record_lifecycle`.
 */
export const RETAINED_RECORDS_SCHEMA = 79;

/**
 * The schema the reads that apply the Messages/WhatsApp unread rule need: migration 081
 * (complete-uat-ws02-inbox-unread-attention). `UNREAD_SQL` and its candidates read each chat account's fixed start
 * from `chat_unread_starts`, so on an older profile those reads cannot prepare.
 */
export const CHAT_UNREAD_STARTS_SCHEMA = 81;

/**
 * The schema the reads that run Slack Threads membership need: migration 082 (complete-uat-ws03-chat-threads-stars
 * D3). `slackRelevantRoots`' authored arm names 082's `slack_chat_outgoing_roots` index (`INDEXED BY`), so on an older
 * profile the Slack thread pages and the Inbox filter counts (their Threads count) cannot prepare.
 */
export const SLACK_THREADS_SCHEMA = 82;
/** The reads that run Slack Threads membership: the Slack thread pages and R12's Threads count. */
const SLACK_THREAD_READS = /^R3: chat threads page 1, .*slack|^R12: /;

/**
 * The schema the reads that show or weigh exact-message stars need: migration 083 (complete-uat-ws03-chat-threads-stars
 * D4). Every grouped conversation read (its rows' star origins), Starred and its count, and every Prioritized read (the
 * attention message-star fact) read 083's `message_stars`, so on an older profile they cannot prepare.
 */
export const MESSAGE_STARS_SCHEMA = 83;
/**
 * The schema the Favorites reads need: migration 096's `contact_favorite_opt_outs`, which the Favorites set reads. On
 * an older profile the set cannot prepare.
 */
export const FAVORITE_OPT_OUTS_SCHEMA = 96;
/**
 * The schema the Sent read needs: migration 128 (unify-teams-shared-surfaces). All sources' Sent also lists the user's
 * Teams messages down 128's teams_messages_outgoing index, over 127's Teams tables keyed by source account, so on an
 * older profile R15 cannot prepare.
 */
export const TEAMS_SOURCE_SCHEMA = 128;
/** The People filter's Favorites reads: the conversation set and the grouped pages under it. */
const FAVORITES_READS = /^Favorites: |, Favorites$/;
/** The reads that read exact-message stars: grouped conversations, Starred, the filter counts, Prioritized and the
 * priority reads (their attention SQL). */
const MESSAGE_STAR_READS =
  /^R3: (standard|prioritized) .*conversations page [12]|^R1[23]: |^prioritized: |^priorities: |^prioritized-sender-lists$|^standard: conversations page 1/;

/** The reads, by name, whose statements carry the current schema's `active` eligibility rule: the people resolver
 * and (since improve-attention-rules) People by group and the Prioritized muted conversation pages. */
const ELIGIBILITY_READS =
  /^(resolvePeople|findPeople)\b|^people by group$|^(R3: prioritized|prioritized:) muted conversations page 1\b/;
/** The reads whose statements carry the `retrieval` eligibility rule or Content's retained history: Ask's record,
 * thread and count reads, every step of Search, Content's summaries (their Deleted at source counts) and pages. */
const RETRIEVAL_READS =
  /^(list_records|list_threads|count_records|lexicalSearch|countBySource|collapseToRecords|composeWithPeople|attachPlaces)\b|^content page 1: |^content: inspection summaries$/;

/** The reads whose statements carry the chat unread rule (an iMessage or WhatsApp account's unread start): Inbox's
 * feed and grouped conversations, its filter counts and Starred, Prioritized's unread counts and pages, Content's
 * iMessage and WhatsApp pages, and the thread pages that include iMessage (its followed roots' detail SQL counts
 * unread replies; Slack's does not). */
const CHAT_UNREAD_READS =
  /^inbox feed page |^R3: chat threads page 1, .*imessage|^R3: inbox feed page |^R3: (standard|prioritized) .*conversations page [12]|^R1[23]: |^prioritized: unread attention counts|^prioritized: .*(conversations|feed) page 1|^standard: conversations page 1|^content page 1: (imessage|whatsapp) /;

/**
 * The schema a read needs, by its name (chosen here), or null when every profile the probe reads has it (the newest
 * gate wins): All sources' Sent (R15) needs 128 for its Teams index, R12 and R14 read 126's private draft columns, the reads that read exact-message stars need 083, those that run Slack Threads membership 082, those that apply the chat unread rule 081, those bound by retrieval eligibility or Content's retained history 079, those bound by active eligibility 072, the
 * other Inbox filter reads use 070's tables and columns, and
 * grouped-conversation reads use 070's star facts.
 */
export function schemaNeeded(read: string): number | null {
  // These reads use the sync timestamps or set-aside table added by migration 109.
  if (
    ['sync snapshots (Settings)', 'status facts, all accounts (Settings)', 'content: inspection summaries'].includes(
      read,
    )
  )
    return 109;
  if (/^R15: /.test(read)) return TEAMS_SOURCE_SCHEMA;
  if (/^R(?:12|14): /.test(read)) return LOCAL_EMAIL_DRAFTS_SCHEMA;
  if (FAVORITES_READS.test(read)) return FAVORITE_OPT_OUTS_SCHEMA;
  if (MESSAGE_STAR_READS.test(read)) return MESSAGE_STARS_SCHEMA;
  if (SLACK_THREAD_READS.test(read)) return SLACK_THREADS_SCHEMA;
  if (CHAT_UNREAD_READS.test(read)) return CHAT_UNREAD_STARTS_SCHEMA;
  if (RETRIEVAL_READS.test(read)) return RETAINED_RECORDS_SCHEMA;
  if (ELIGIBILITY_READS.test(read)) return OUTLOOK_MAIL_SCHEMA;
  return /^R1[2-5]: |conversations page 1/.test(read) ? INBOX_FILTERS_SCHEMA : null;
}

/** The line a read prints instead of running on a profile older than it needs, or null when it runs. */
export function skipLine(
  read: string,
  profileSchema: number,
): { read: string; skipped: string; profileSchema: number } | null {
  const needs = schemaNeeded(read);
  return needs !== null && profileSchema < needs
    ? { read, skipped: `needs schema >= ${String(needs).padStart(3, '0')}`, profileSchema }
    : null;
}

/** Whether the probe reads a profile at `version`: this build's schema, an older one as it is, or neither. */
export function profileFit(version: number | null, build = LATEST_SCHEMA_VERSION): 'current' | 'older' | 'refused' {
  if (version === build) return 'current';
  return version !== null && version < build ? 'older' : 'refused';
}

/** The nearest-rank `p` percentile of ascending `sorted` times (0 when there are none). */
export function nearestRank(sorted: readonly number[], p: number): number {
  return sorted.length === 0 ? 0 : (sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0);
}

const out = (o: unknown): void => console.log(JSON.stringify(o));
const round = (n: number): number => Math.round(n * 10) / 10;

interface StmtRun {
  sql: string;
  ms: number;
  rows: number;
  calls: number;
  plan: string[];
}

/** Wraps `raw` so every executed statement is timed and its plan captured once per distinct SQL. */
function profiler(raw: Db): { db: Db; reset: () => Map<string, StmtRun> } {
  let runs = new Map<string, StmtRun>();
  const planOf = (sql: string, args: unknown[]): string[] => {
    if (!/^\s*(select|with)/i.test(sql)) return [];
    try {
      return (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((r) =>
        maskSql(r.detail),
      );
    } catch {
      return ['(plan unavailable)'];
    }
  };
  const record = (sql: string, args: unknown[], ms: number, rows: number): void => {
    // Keyed by the whole statement, kept in-process only: two statements whose masked 240-character prefixes match
    // (the Prioritized counts of different sources) stay separate. Only the masked prefix is printed.
    const key = sql;
    let r = runs.get(key);
    if (!r) {
      r = { sql: maskSql(sql), ms: 0, rows: 0, calls: 0, plan: planOf(sql, args) };
      runs.set(key, r);
    }
    r.ms += ms;
    r.rows += rows;
    r.calls += 1;
  };
  const wrap = (stmt: Statement, sql: string): Statement => {
    const proxy: Statement = new Proxy(stmt, {
      get(target, prop) {
        const v: unknown = Reflect.get(target, prop, target);
        if (typeof v !== 'function') return v;
        if (prop === 'all')
          return (...a: unknown[]) => {
            const t = performance.now();
            const res = target.all(...a);
            record(sql, a, performance.now() - t, res.length);
            return res;
          };
        if (prop === 'get')
          return (...a: unknown[]) => {
            const t = performance.now();
            const res = target.get(...a);
            record(sql, a, performance.now() - t, res === undefined ? 0 : 1);
            return res;
          };
        // Lazily, as the caller reads it: a read that stops early (the grouped Inbox's walk) is timed as it ran.
        if (prop === 'iterate')
          return (...a: unknown[]) => {
            const inner = target.iterate(...a);
            let ms = 0,
              rows = 0,
              done = false;
            const finish = () => {
              if (!done) record(sql, a, ms, rows);
              done = true;
            };
            const step = <R>(fn: () => R): R => {
              const t = performance.now();
              try {
                return fn();
              } finally {
                ms += performance.now() - t;
              }
            };
            const iterator: IterableIterator<unknown> = {
              next: () => {
                const r = step(() => inner.next());
                if (r.done) finish();
                else rows += 1;
                return r;
              },
              return: (value?: unknown) => {
                step(() => inner.return?.());
                finish();
                return { done: true, value };
              },
              [Symbol.iterator]: () => iterator,
            };
            return iterator;
          };
        // Chainable setters (`pluck`, `raw`, `expand`) return the statement: keep the wrapper.
        return (...a: unknown[]) => {
          const res: unknown = (v as (...x: unknown[]) => unknown).apply(target, a);
          return res === target ? proxy : res;
        };
      },
    });
    return proxy;
  };
  const db = new Proxy(raw, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql);
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    },
  });
  return {
    db,
    reset: () => {
      const done = runs;
      runs = new Map();
      return done;
    },
  };
}

const sizeOf = (v: unknown): number => {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') {
    for (const k of ['rows', 'items', 'records', 'contacts', 'people', 'hits']) {
      const x = (v as Record<string, unknown>)[k];
      if (Array.isArray(x)) return x.length;
    }
  }
  return v == null ? 0 : 1;
};

/** An error as printed: its class and a code-shaped message, never free text that could carry a value. */
const errorLabel = (e: unknown): string => {
  const name = e instanceof Error ? e.name : 'Error';
  const message = e instanceof Error ? e.message : '';
  return /^[a-z][a-z0-9-]{2,63}$/.test(message) ? `${name}: ${message}` : name;
};

function main(): void {
  const args = process.argv.slice(2);
  const flag = (name: string): boolean => args.includes(name);
  const at = args.indexOf('--profile');
  const dbPath =
    at >= 0 && args[at + 1] ? resolve(args[at + 1] as string) : join(liveProfileDir(homedir()), 'brief.db');
  if (!existsSync(dbPath)) {
    out({ step: 'abort', reason: 'profile-not-found' });
    process.exit(2);
  }
  const walPath = `${dbPath}-wal`;
  const before = statSync(dbPath);
  const walBefore = existsSync(walPath) ? statSync(walPath).size : null;
  // One read-only connection checks the version and reads: an older profile is read as it is, a newer or
  // unversioned one is refused, and the skip decisions below use the version this connection accepted.
  let raw: Db;
  try {
    raw = openReadOnly(dbPath, { allowOlder: true });
  } catch (error) {
    if (!(error instanceof ProfileVersionMismatchError)) throw error;
    out({
      step: 'abort',
      reason: 'schema-mismatch',
      profileVersion: error.profileVersion,
      buildVersion: LATEST_SCHEMA_VERSION,
    });
    process.exit(2);
  }
  const profileVersion = schemaVersionOf(raw) as number;
  const fit = profileFit(profileVersion);
  try {
    try {
      assertReadOnly(raw);
    } catch (error) {
      out({ step: 'abort', reason: errorLabel(error) });
      process.exit(3);
    }
    const doneMarks = standInDoneMarks(raw);
    const priorityTables = standInPriorityTables(raw);
    const teamsTables = standInTeamsTables(raw);
    // The seed samples the candidates through the attention SQL, which needs what every Prioritized read needs (083).
    const seeded =
      profileVersion >= MESSAGE_STARS_SCHEMA ? seedPriorityStandIns(raw, Date.now()) : { priorities: 'not-seeded' };
    // The reads time the page that is not grouped unless they switch matching on (`reads`).
    if (seeded.priorities === 'temp-seeded') setStandInMatching(raw, false);

    const count = (table: string): number | null => {
      try {
        return (raw.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;
      } catch {
        return null;
      }
    };
    const mainTables = [
      'source_accounts',
      'source_records',
      'source_participant_identifiers',
      'contacts',
      'contact_identities',
      'rag_documents',
      'rag_chunks',
      'chat_messages',
    ];
    out({
      step: 'header',
      readOnly: true,
      writeRefused: true,
      profile: at >= 0 ? 'other' : 'live',
      schema: profileVersion,
      buildSchema: LATEST_SCHEMA_VERSION,
      ...(fit === 'older' ? { olderThanBuild: true } : {}),
      doneMarks,
      teamsTables,
      dbMb: round(before.size / 1048576),
      walMb: walBefore === null ? null : round(walBefore / 1048576),
      tables: Object.fromEntries(mainTables.map((t) => [t, count(t)])),
    });
    out({ step: 'priority-stand-ins', tables: priorityTables, ...seeded });

    const tables = (
      raw
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
        .all() as { name: string }[]
    ).map((r) => r.name);
    if (flag('--counts')) {
      const counts = Object.fromEntries(
        tables
          .map((t) => [t, count(t) ?? -1] as const)
          .filter(([, n]) => n !== 0)
          .sort((a, b) => b[1] - a[1]),
      );
      out({ step: 'row-counts', nonEmpty: counts });
      const pragma = (name: string): unknown => raw.pragma(name, { simple: true });
      out({
        step: 'pragmas',
        pageSize: pragma('page_size'),
        pageCount: pragma('page_count'),
        freelist: pragma('freelist_count'),
        journal: pragma('journal_mode'),
        cacheSize: pragma('cache_size'),
        mmap: pragma('mmap_size'),
        hasStat1: !!raw.prepare(`SELECT 1 FROM sqlite_master WHERE name='sqlite_stat1'`).get(),
      });
      out({
        step: 'records-by-source',
        rows: raw
          .prepare(
            `SELECT a.source AS source, count(*) AS n FROM source_records r JOIN source_accounts a ON a.id=r.account_id GROUP BY a.source ORDER BY n DESC`,
          )
          .all(),
      });
    }
    if (flag('--sizes')) {
      try {
        const t = performance.now();
        const rows = raw
          .prepare(`SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 40`)
          .all() as { name: string; bytes: number }[];
        out({
          step: 'sizes',
          ms: round(performance.now() - t),
          top: rows.map((r) => ({ name: r.name, mb: round(r.bytes / 1048576) })),
        });
      } catch (error) {
        out({ step: 'sizes', error: errorLabel(error) });
      }
    }

    const only = args.indexOf('--only');
    reads(raw, only >= 0 ? (args[only + 1] ?? '') : null, profileVersion, seeded.priorities === 'temp-seeded');
  } finally {
    raw.close();
  }
  const after = statSync(dbPath);
  out({
    step: 'footer',
    sizeUnchanged: before.size === after.size,
    mtimeUnchanged: before.mtimeMs === after.mtimeMs,
    walMbBefore: walBefore === null ? null : round(walBefore / 1048576),
    walMbAfter: existsSync(walPath) ? round(statSync(walPath).size / 1048576) : null,
  });
}

/** The review's read set, each timed cold then warm through the app's own `src/db` functions. */
function reads(raw: Db, only: string | null, profileVersion: number, seededMatching: boolean): void {
  const { db, reset } = profiler(raw);
  const wanted = (name: string): boolean => only === null || name.includes(only);
  const now = Date.now();
  const region = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).region ?? 'US';

  /** Statement time by class, for reads whose statements fall into named steps; class names are chosen here. */
  const byClass = (
    runs: StmtRun[],
    classify: (sql: string) => string,
  ): Record<string, { ms: number; calls: number }> => {
    const classes: Record<string, { ms: number; calls: number }> = {};
    for (const s of runs) {
      const c = (classes[classify(s.sql)] ??= { ms: 0, calls: 0 });
      c.ms = round(c.ms + s.ms);
      c.calls += s.calls;
    }
    return classes;
  };
  function measure<T>(
    name: string,
    fn: () => T,
    top = 4,
    classify?: (sql: string) => string,
    repeat = 0,
    /** Runs untimed after the held answers are dropped, before each timed run: a read that a later read reuses. */
    prime?: () => void,
  ): T | undefined {
    if (!wanted(name)) return undefined;
    const skip = skipLine(name, profileVersion);
    if (skip) {
      out(skip);
      return undefined;
    }
    try {
      // Every timed run measures a real read: the connection's held answers are dropped first, so no run is a
      // memo hit (memoize-unchanged-inbox-reads D2).
      // A `prime` read runs before each timed run and is neither timed nor counted.
      const drop = (): void => {
        forgetReadMemos(db);
        prime?.();
        reset();
      };
      reset();
      drop();
      const t0 = performance.now();
      fn();
      const cold = performance.now() - t0;
      const coldRuns = [...reset().values()];
      drop();
      const t1 = performance.now();
      const value = fn();
      const warm = performance.now() - t1;
      const warmRuns = [...reset().values()];
      const times: number[] = [];
      for (let i = 0; i < repeat; i++) {
        drop();
        const t = performance.now();
        fn();
        times.push(performance.now() - t);
      }
      reset();
      times.sort((a, b) => a - b);
      out({
        read: name,
        coldMs: round(cold),
        warmMs: round(warm),
        ...(repeat
          ? {
              medianMs: round(nearestRank(times, 0.5)),
              p95Ms: round(nearestRank(times, 0.95)),
              runs: repeat,
            }
          : {}),
        resultSize: sizeOf(value),
        statements: coldRuns.reduce((n, s) => n + s.calls, 0),
        distinctStatements: coldRuns.length,
        sqlMs: round(coldRuns.reduce((n, s) => n + s.ms, 0)),
        ...(classify ? { coldByStep: byClass(coldRuns, classify), warmByStep: byClass(warmRuns, classify) } : {}),
        slowest: coldRuns
          .sort((a, b) => b.ms - a.ms)
          .slice(0, top)
          .map((s) => ({ ms: round(s.ms), calls: s.calls, rows: s.rows, sql: s.sql, plan: s.plan })),
      });
      return value;
    } catch (error) {
      out({ read: name, error: errorLabel(error) });
      return undefined;
    }
  }

  // Inbox: page 1, page 2, and a deeper page reached by following cursors.
  const inbox1 = measure('inbox feed page 1', () => listInboxFeed(db, { limit: 50 }, now));
  let cursor = inbox1?.nextCursor ?? null;
  if (cursor) {
    const c2 = cursor;
    measure('inbox feed page 2', () => listInboxFeed(db, { limit: 50, cursor: c2 }, now));
  }
  for (let i = 0; i < 20 && cursor && wanted('inbox feed page ~22'); i++)
    cursor = listInboxFeed(raw, { limit: 50, cursor }, now).nextCursor;
  if (cursor) {
    const deep = cursor;
    measure('inbox feed page ~22', () => listInboxFeed(db, { limit: 50, cursor: deep }, now));
  }

  // refactoring-roadmap-2026-10 R3: the All sources feed and its Unread filter, the Chat rail's Threads feed per
  // source, and the Standard grouped Inbox, each with its statements in named steps and a warm median.
  const feedStep = (sql: string): string =>
    /FROM source_accounts WHERE source IN/.test(sql)
      ? 'accounts'
      : sql.startsWith('SELECT m.record_id id,m.timestamp FROM')
        ? 'id walks'
        : 'rows (before R3: each source list, walk and rows)';
  measure('R3: inbox feed page 1, all sources', () => listInboxFeed(db, { limit: 50 }, now), 4, feedStep, 9);
  measure('R3: inbox feed page 1, unread', () => listInboxFeed(db, { limit: 50, unread: true }, now), 4, feedStep, 9);
  const threadStep = (sql: string): string =>
    sql.includes('INDEXED BY slack_chat_direct_mentions') || sql.startsWith('WITH RECURSIVE')
      ? 'roots'
      : sql.includes('FROM json_each(@roots) j')
        ? 'page statement (since R3: parents, follow, counts)'
        : sql.startsWith('SELECT count(CASE') || sql.includes('replies,')
          ? 'page details'
          : /normalized_preview/.test(sql)
            ? 'parent previews'
            : /chat_follow_overrides|slack_threads/.test(sql)
              ? 'follow state'
              : 'conversations and coverage';
  for (const sources of [['slack'], ['imessage'], ['slack', 'imessage']] as ChatSource[][])
    measure(
      `R3: chat threads page 1, ${sources.join('+')}`,
      () => listChatThreads(db, { scope: { sources, accountIds: [] }, limit: 20 }, now),
      4,
      threadStep,
      9,
    );
  const groupStep = (sql: string): string =>
    sql.includes('WITH groups AS MATERIALIZED')
      ? 'grouping'
      : sql.startsWith('WITH g AS') ||
          sql.includes('INDEXED BY gmail_messages_account_time') ||
          sql.includes('INDEXED BY apple_mail_messages_account_time')
        ? 'page groups'
        : /^SELECT m\.record_id FROM .* LIMIT 1$/.test(sql)
          ? 'latest qualifying'
          : sql.startsWith("SELECT 'native' kind")
            ? 'group facts'
            : /min\(m\.timestamp\)/.test(sql)
              ? 'generation'
              : 'rows and other';
  measure('R3: standard conversations page 1', () => listInboxConversations(db, { limit: 50 }, now), 4, groupStep, 9);
  measure(
    'R3: standard unread conversations page 1',
    () => listInboxConversations(db, { limit: 50, unread: true }, now),
    4,
    groupStep,
    9,
  );
  // harmonize-inbox-view-controls 6.4: All's Sort orders (D4). Oldest first walks a large mailbox's time index
  // ascending; Unread first reads the Unread groups, then the others (the read part). The last read starts at the first
  // cursor that lies in the read part, found by following Unread first's cursors in-process (the cursor's part is read
  // here, never printed), so it times the read part's walk from a cursor.
  for (const sort of ['oldest', 'unread'] as const)
    measure(
      `R3: standard conversations page 1, ${sort} first`,
      () => listInboxConversations(db, { limit: 50, sort }, now),
      4,
      groupStep,
      9,
    );
  const readPartRead = "R3: standard conversations page 1, unread first, from the read part's first cursor";
  const readPartSkip = skipLine(readPartRead, profileVersion);
  if (wanted(readPartRead) && readPartSkip) out(readPartSkip);
  else if (wanted(readPartRead)) {
    const part = (cursor: string): unknown =>
      (JSON.parse(Buffer.from(cursor.split('.')[1]!, 'base64url').toString('utf8')) as { phase?: unknown }).phase;
    let readPart: string | null = listInboxConversations(raw, { limit: 50, sort: 'unread' }, now).nextCursor;
    for (let i = 0; i < 200 && readPart && part(readPart) !== 'read'; i++)
      readPart = listInboxConversations(raw, { limit: 50, sort: 'unread', cursor: readPart }, now).nextCursor;
    if (readPart && part(readPart) === 'read') {
      const from = readPart;
      measure(
        readPartRead,
        () => listInboxConversations(db, { limit: 50, sort: 'unread', cursor: from }, now),
        4,
        groupStep,
        9,
      );
    }
  }
  // harmonize-inbox-view-controls 8.3: the People filter (D5) for the Contact with the most party rows, chosen
  // in-process (its id is never printed): its conversation set alone, then All, Unread and Unread first under it.
  const peopleReads = [
    'people: Contact conversation set (most party rows)',
    'R3: standard conversations page 1, People (most party rows)',
    'R3: standard unread conversations page 1, People (most party rows)',
    'R3: standard conversations page 1, unread first, People (most party rows)',
  ] as const;
  const partyContact = [...peopleReads, 'People (most party rows) and Attachments'].some(wanted)
    ? (raw
        .prepare(
          `SELECT i.contact_id id,count(*) n FROM ${HOLDERS} i JOIN source_participant_identifiers p ON ${partyOfContactSql('p', 'i', null)}
  GROUP BY i.contact_id ORDER BY n DESC LIMIT 1`,
        )
        .get() as { id: string; n: number } | undefined)
    : undefined;
  if (partyContact) {
    const contactId = partyContact.id;
    out({ step: 'sample-people-contact', partyRows: partyContact.n });
    const peopleStep = (sql: string): string =>
      sql.startsWith('WITH held AS MATERIALIZED') ? 'people set' : groupStep(sql);
    measure(peopleReads[0], () => conversationsOfContact(db, contactId, inboxScopeAccounts(db, {})), 4, undefined, 9);
    measure(peopleReads[1], () => listInboxConversations(db, { limit: 50, contactId }, now), 4, peopleStep, 9);
    measure(
      peopleReads[2],
      () => listInboxConversations(db, { limit: 50, unread: true, contactId }, now),
      4,
      peopleStep,
      9,
    );
    measure(
      peopleReads[3],
      () => listInboxConversations(db, { limit: 50, sort: 'unread', contactId }, now),
      4,
      peopleStep,
      9,
    );
  }
  // compact-inbox-density-and-controls 3.3: the People filter's Favorites choice (D5). The set alone (every current
  // Favorite's conversations, every visible Inbox account), then All, Unread and Unread first under it. Only the number
  // of Favorites is printed, never an id.
  const favoritesReads = [
    'Favorites: conversation set (every Inbox account)',
    'R3: standard conversations page 1, Favorites',
    'R3: standard unread conversations page 1, Favorites',
    'R3: standard conversations page 1, unread first, Favorites',
  ] as const;
  if (favoritesReads.some(wanted)) {
    // The sample reads the same table as the reads: on an older profile only their skip lines print.
    if (profileVersion >= FAVORITE_OPT_OUTS_SCHEMA)
      out({ step: 'sample-favorites', favorites: favoriteContactIds(raw).length });
    const favoritesStep = (sql: string): string =>
      sql.startsWith('WITH favorites AS MATERIALIZED')
        ? 'favorites set'
        : sql.startsWith('SELECT c.id FROM contacts c WHERE')
          ? 'favorites membership'
          : groupStep(sql);
    measure(favoritesReads[0], () => conversationsOfFavorites(db, inboxScopeAccounts(db, {})), 4, favoritesStep, 9);
    measure(
      favoritesReads[1],
      () => listInboxConversations(db, { limit: 50, favorites: true }, now),
      4,
      favoritesStep,
      9,
    );
    measure(
      favoritesReads[2],
      () => listInboxConversations(db, { limit: 50, unread: true, favorites: true }, now),
      4,
      favoritesStep,
      9,
    );
    measure(
      favoritesReads[3],
      () => listInboxConversations(db, { limit: 50, sort: 'unread', favorites: true }, now),
      4,
      favoritesStep,
      9,
    );
  }
  // harmonize-inbox-view-controls 9.1: the Attachments filter (D6). Its conversation set alone (every visible Inbox
  // account's attachment rows), then All, Unread and Unread first under it, and All under People and Attachments.
  const attachmentsStep = (sql: string): string =>
    sql.startsWith('SELECT DISTINCT m.account_id account,')
      ? 'attachments set'
      : sql.startsWith('WITH held AS MATERIALIZED')
        ? 'people set'
        : groupStep(sql);
  measure(
    'Attachments: conversation set (every Inbox account)',
    () => conversationsWithAttachments(db, inboxScopeAccounts(db, {})),
    4,
    attachmentsStep,
    9,
  );
  measure(
    'R3: standard conversations page 1, Attachments',
    () => listInboxConversations(db, { limit: 50, attachments: true }, now),
    4,
    attachmentsStep,
    9,
  );
  measure(
    'R3: standard unread conversations page 1, Attachments',
    () => listInboxConversations(db, { limit: 50, unread: true, attachments: true }, now),
    4,
    attachmentsStep,
    9,
  );
  measure(
    'R3: standard conversations page 1, unread first, Attachments',
    () => listInboxConversations(db, { limit: 50, sort: 'unread', attachments: true }, now),
    4,
    attachmentsStep,
    9,
  );
  // Page 2 under Attachments: the set read again (no held answer), then the set held from page 1 (readMemo), as the
  // app reads page 2 under the same committed state.
  const attachmentsPage1 = (): string | null =>
    listInboxConversations(db, { limit: 50, attachments: true }, now).nextCursor;
  // The cursor is read only when a page 2 read runs on this profile; an older one prints each read as skipped.
  const attachmentsPage2Reads = [
    'R3: standard conversations page 2, Attachments',
    'R3: standard conversations page 2, Attachments, set held',
  ].filter(wanted);
  for (const read of attachmentsPage2Reads) {
    const skip = skipLine(read, profileVersion);
    if (skip) out(skip);
  }
  const attachmentsCursor = attachmentsPage2Reads.some((read) => !skipLine(read, profileVersion))
    ? listInboxConversations(raw, { limit: 50, attachments: true }, now).nextCursor
    : null;
  if (attachmentsCursor) {
    const page2 = () => listInboxConversations(db, { limit: 50, attachments: true, cursor: attachmentsCursor }, now);
    measure('R3: standard conversations page 2, Attachments', page2, 4, attachmentsStep, 9);
    measure('R3: standard conversations page 2, Attachments, set held', page2, 4, attachmentsStep, 9, () => {
      attachmentsPage1();
    });
  }
  if (partyContact) {
    const contactId = partyContact.id;
    measure(
      'R3: standard conversations page 1, People (most party rows) and Attachments',
      () => listInboxConversations(db, { limit: 50, contactId, attachments: true }, now),
      4,
      attachmentsStep,
      9,
    );
  }
  for (const bucket of ['attention', 'muted'] as const)
    measure(
      `R3: prioritized ${bucket} conversations page 1, senders kept`,
      () => listInboxConversations(db, { mode: 'prioritized', bucket, limit: 50 }, now),
      4,
      groupStep,
      9,
    );
  // add-inbox-priorities 3.3: Needs your attention grouped by priority (D7), every group's "N done" (D8) and the
  // matcher's candidate reads (D4), all sources, senders kept. On seeded stand-ins matching is on for these reads only,
  // so the read above times the page that is not grouped; on a profile with its own tables both read it as it is.
  const priorityReads = [
    'R3: prioritized attention conversations page 1, senders kept, grouped by priority',
    'priorities: attention done counts, grouped by priority',
    'priorities: attention work, missing 10 and counts',
  ] as const;
  if (priorityReads.some((read) => wanted(read) && !skipLine(read, profileVersion))) {
    if (seededMatching) setStandInMatching(raw, true);
    try {
      out({ step: 'priority-groups', inUse: priorityGroupsInUse(raw) });
      measure(
        priorityReads[0],
        () => listInboxConversations(db, { mode: 'prioritized', bucket: 'attention', limit: 50 }, now),
        4,
        groupStep,
        9,
      );
      measure(priorityReads[1], () => listPriorityDoneCounts(db, {}, now), 4, undefined, 9);
      const work = measure(
        priorityReads[2],
        () => ({ rows: missingPriorityWork(db, now, 10), counts: countPriorityWork(db, now) }),
        4,
        undefined,
        9,
      );
      if (work) out({ step: 'priority-work-counts', ...work.counts });
    } finally {
      if (seededMatching) setStandInMatching(raw, false);
    }
  } else for (const read of priorityReads.filter(wanted)) out(skipLine(read, profileVersion));

  // consolidate-inbox-filters 8.3: the sidebar's per-account filter counts and the first page of Starred, Drafts
  // (Email only) and Sent, as the window reads them. R12/R14 also read 126's private draft columns, so an older
  // profile skips those without mutating the profile or misreporting a SQLite error.
  const inboxFilterReads: [string, () => unknown][] = [
    ['R12: inbox filter counts', () => inboxFilterCounts(db, now)],
    ['R13: starred page 1, All sources', () => listInboxStarred(db, { choice: { kind: 'all' }, limit: 25 }, now)],
    [
      'R14: drafts page 1, Email only',
      () => listInboxDrafts(db, { choice: { kind: 'group', group: 'email' }, limit: 25 }),
    ],
    ['R15: sent page 1, All sources', () => listInboxSent(db, { choice: { kind: 'all' }, limit: 25 })],
  ];
  // 20 warm runs, not the neighbours' 9, so that p95 is not simply the slowest run (8.3 review M3).
  for (const [name, fn] of inboxFilterReads) measure(name, fn, 6, undefined, 20);

  // Prioritized Inbox (refactoring-roadmap-2026-10 R1): the counts and both buckets' first pages, as the window reads them.
  // inboxAttention.ts resolves senders in three steps and keeps step 1 per account until that account or the policy
  // changes, and step 2 until any commit. Each read is measured as:
  //  - "every sender": nothing kept (first read after launch, or every account changed);
  //  - "after a commit elsewhere": step 1 kept, step 2 and the lists redone (a Slack or Drive check, the usual case);
  //  - "senders kept": nothing changed since the last read.
  // Only timings, statement classes, statement shapes and sizes are printed.
  const step = (sql: string): string =>
    sql.startsWith('SELECT m.record_id id,ac.id contactId FROM')
      ? 'step1 holders'
      : sql.startsWith('SELECT ac.id,CASE')
        ? 'step2 contact ranks'
        : sql.startsWith('WITH counted AS MATERIALIZED')
          ? 'step3 counts'
          : sql.includes('WITH groups AS MATERIALIZED')
            ? 'step3 grouped buckets'
            : /json_each\(@attentionSender/.test(sql)
              ? 'step3 other bucket reads'
              : 'other';
  const prioritized = <T>(name: string, scope: 'all' | 'contacts' | 'none', fn: () => T, repeat = 0): void => {
    if (!wanted(name)) return;
    const forget = () => {
      if (scope !== 'none') forgetSenderLevels(db, scope);
    };
    forget();
    measure(
      name,
      () => {
        forget();
        return fn();
      },
      8,
      step,
      repeat,
    );
  };
  // The counts carry the turn test (prioritized-attention-by-turn 4.2 gate): 9 more warm runs for a median and p95.
  prioritized('prioritized: attention counts, every sender', 'all', () => inboxAttentionCounts(db, {}, now), 9);
  prioritized(
    'prioritized: attention counts, after a commit elsewhere',
    'contacts',
    () => inboxAttentionCounts(db, {}, now),
    9,
  );
  prioritized('prioritized: attention counts, senders kept', 'none', () => inboxAttentionCounts(db, {}, now), 9);
  prioritized('prioritized: unread attention counts, after a commit elsewhere', 'contacts', () =>
    inboxAttentionCounts(db, { unread: true }, now),
  );
  // prioritized-attention-by-turn 4.1: the section filters alone, per source, as `prioritizedFilter` builds them
  // for Needs your attention and Caught up. Each read counts the filter's rows in every visible account of the source
  // (the count is discarded), so the turn test runs on every featured row, as in the counts. Senders kept. The plan
  // lines of the last-sent and Done lookups print once per source.
  const turnAccounts = visibleInboxAccounts(raw);
  for (const source of [...new Set(turnAccounts.map((a) => a.source))]) {
    const ids = turnAccounts.filter((a) => a.source === source).map((a) => a.id);
    for (const bucket of ['attention', 'caught-up'] as const) {
      const name = `prioritized: attention-rule filter, ${bucket}, ${source}`;
      if (!wanted(name)) continue;
      const countSql = (filter: ReturnType<typeof prioritizedFilter>): string =>
        `SELECT count(*) n FROM ${INBOX_TABLE[source]} m WHERE ${listWhere(source, filter)}`;
      measure(
        name,
        () => {
          const filter = prioritizedFilter(db, source, bucket, false, now);
          const statement = db.prepare(countSql(filter));
          for (const account of ids) statement.get({ ...filter.params, account });
          return ids.length;
        },
        1,
        undefined,
        9,
      );
      if (bucket !== 'attention' || skipLine(name, profileVersion)) continue;
      const filter = prioritizedFilter(raw, source, bucket, false, now);
      try {
        const plan = (
          raw.prepare(`EXPLAIN QUERY PLAN ${countSql(filter)}`).all({ ...filter.params, account: ids[0] }) as {
            detail: string;
          }[]
        ).map((r) => maskSql(r.detail));
        out({ step: 'turn-plan', source, lines: turnPlanLines(plan) });
      } catch (error) {
        out({ step: 'turn-plan', source, error: errorLabel(error) });
      }
    }
  }
  for (const bucket of ['attention', 'muted'] as const) {
    prioritized(`prioritized: ${bucket} conversations page 1, after a commit elsewhere`, 'contacts', () =>
      listInboxConversations(db, { mode: 'prioritized', bucket, limit: 50 }, now),
    );
    prioritized(`prioritized: ${bucket} conversations page 1, senders kept`, 'none', () =>
      listInboxConversations(db, { mode: 'prioritized', bucket, limit: 50 }, now),
    );
  }
  prioritized('prioritized: attention feed page 1, after a commit elsewhere', 'contacts', () =>
    listInboxFeed(db, { limit: 50, mode: 'prioritized', bucket: 'attention' }, now),
  );
  // The Standard grouped page, for what grouping costs without any attention rule.
  prioritized('standard: conversations page 1', 'none', () => listInboxConversations(db, { limit: 50 }, now));
  // How many record ids each source binds per listed level (counts only). Step 1 reads exact-message stars (083).
  const listsSkip = skipLine('prioritized-sender-lists', profileVersion);
  if (wanted('prioritized-sender-lists') && listsSkip) out(listsSkip);
  else if (wanted('prioritized-sender-lists'))
    out({
      step: 'prioritized-sender-lists',
      sources: Object.fromEntries(
        (['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'] as const).map((source) => {
          const params = prioritizedFilter(raw, source, 'attention').params ?? {};
          return [
            source,
            Object.fromEntries(
              Object.entries(params)
                .filter(([k]) => k.startsWith('attentionSender'))
                .map(([k, v]) => [k, (JSON.parse(v) as unknown[]).length]),
            ),
          ];
        }),
      ),
    });

  // The detail read, for the first 40 Inbox rows; ids stay in-process.
  const rows = inbox1?.rows ?? [];
  const detailMs: number[] = [];
  for (const row of wanted('inspectContent') ? rows.slice(0, 40) : []) {
    const t = performance.now();
    inspectContent(raw, row.id);
    detailMs.push(performance.now() - t);
  }
  detailMs.sort((a, b) => a - b);
  if (detailMs.length)
    out({
      read: `inspectContent x${detailMs.length}`,
      minMs: round(detailMs[0] ?? 0),
      medianMs: round(detailMs[Math.floor(detailMs.length / 2)] ?? 0),
      maxMs: round(detailMs[detailMs.length - 1] ?? 0),
    });
  const first = rows[0];
  if (first) measure('inspectContent (first inbox row)', () => inspectContent(db, first.id), 3);

  // Content: summaries, then page 1 of every account (labelled by source kind and an ordinal only).
  measure('content: inspection summaries', () => inspectionSummaries(db));
  const accounts = raw
    .prepare(
      `SELECT id, source FROM source_accounts WHERE source NOT IN ('apple-contacts','google-contacts') ORDER BY source, id`,
    )
    .all() as { id: string; source: InspectionSource }[];
  accounts.forEach((a, i) =>
    measure(
      `content page 1: ${a.source} #${i}`,
      () => listInspectedContent(db, { source: a.source, accountId: a.id, limit: 50 }, now),
      2,
    ),
  );

  // People.
  const people1 = measure('people page 1 (counts)', () => listContactsPage(db, { limit: 50, counts: true }));
  measure('people page 1 (no counts)', () => listContactsPage(db, { limit: 50 }));
  measure('listContacts (unpaged)', () => listContacts(db), 3);

  // add-contact-management: People by group, a group's page, the Identities page,
  // and Ask's people filters. A group or relationship is picked in-process and
  // never printed; without one the filtered reads are reported as skipped.
  measure('people by group', () => listPeopleByGroup(db));
  measure('people page 1, no group', () => listContactsPage(db, { limit: 50, group: 'none' }));
  measure('identities page 1 (counts)', () => listIdentitiesPage(db, { limit: 50, counts: true }));
  measure('identities page 1, shared', () => listIdentitiesPage(db, { filter: 'shared', limit: 50 }));
  const group = raw
    .prepare(
      'SELECT g.id, g.name FROM contact_groups g ORDER BY (SELECT count(*) FROM contact_group_members m WHERE m.group_id=g.id) DESC, g.rank LIMIT 1',
    )
    .get() as { id: string; name: string } | undefined;
  const relationship = raw
    .prepare(
      "SELECT relationship FROM contact_profiles WHERE relationship IS NOT NULL AND relationship<>'' GROUP BY relationship ORDER BY count(*) DESC LIMIT 1",
    )
    .get() as { relationship: string } | undefined;
  out({ step: 'people-filters', group: group !== undefined, relationship: relationship !== undefined });
  if (group) {
    measure('people page 1, largest group', () => listContactsPage(db, { limit: 50, group: group.id, counts: true }));
    measure('list_records: largest group', () => listRecords(db, { people: { group: group.name }, limit: 50 }), 2);
    measure(
      'count_records: largest group, by contact',
      () =>
        countRecords(
          db,
          { people: { group: group.name } },
          'contact',
          20,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        ),
      2,
    );
  }
  if (relationship)
    measure(
      'list_records: commonest relationship',
      () => listRecords(db, { people: { relationship: relationship.relationship }, limit: 50 }),
      2,
    );

  // The busiest Contact of the first People page (its id is never printed).
  const totals = (wanted('contact') ? (people1?.items ?? []) : []).map((c) => ({
    id: c.id,
    n: Object.values(contactSourceCounts(raw, c.id)).reduce((s: number, v) => s + (v ?? 0), 0),
  }));
  totals.sort((a, b) => b.n - a.n);
  out({
    step: 'sample-contact',
    pageContacts: totals.length,
    busiestRecordCount: totals[0]?.n ?? null,
    medianRecordCount: totals[Math.floor(totals.length / 2)]?.n ?? null,
  });
  const busiest = totals[0]?.id;
  if (busiest) {
    measure('contact: getContact (busiest of page 1)', () => getContact(db, busiest));
    measure('contact: composition', () => getContactComposition(db, busiest));
    measure('contact: source counts', () => contactSourceCounts(db, busiest));
    const conv = measure('contact: conversation newest 50', () => listContactInteractions(db, busiest, { limit: 50 }));
    const older = conv?.nextCursor;
    if (older)
      measure('contact: conversation older 50', () =>
        listContactInteractions(db, busiest, { limit: 50, cursor: older }),
      );
    measure('list_records: participant = busiest contact', () =>
      listRecords(db, { participant: { contactId: busiest }, limit: 50 }),
    );
    // add-contact-ask-and-reply D148: the reply box's channels on the Contact page's open path, for the busiest Contact
    // and for the Contact holding the most addresses and numbers (its id is never printed either). A profile older
    // than 087 has no saved-choice table, so it reads the channels alone; the discovery is the same.
    const savedChoices = profileVersion >= REPLY_CHOICES_SCHEMA;
    measure(
      'contact: reply channels (busiest of page 1)',
      () => contactReplyChannels(db, busiest, { savedChoices }),
      4,
      undefined,
      10,
    );
    const addresses = wanted('contact: reply channels')
      ? (raw
          .prepare(
            `SELECT contact_id id,count(*) n FROM contact_identity_holders WHERE identity_kind IN ('email','phone')
  GROUP BY contact_id ORDER BY n DESC LIMIT 1`,
          )
          .get() as { id: string; n: number } | undefined)
      : undefined;
    if (addresses) {
      out({ step: 'sample-reply-contact', addresses: addresses.n, savedChoices });
      measure(
        'contact: reply channels (most addresses)',
        () => contactReplyChannels(db, addresses.id, { savedChoices }),
        4,
        undefined,
        10,
      );
    }
  }

  // list_records in its filter shapes.
  measure('list_records: newest 50, all sources', () => listRecords(db, { limit: 50 }));
  const kinds = [...new Set(accounts.map((a) => a.source))] as RetrievalMetadata['source'][];
  for (const source of kinds)
    measure(`list_records: ${source}`, () => listRecords(db, { sources: [source], limit: 50 }), 2);
  const range = { from: now - 30 * 86_400_000, to: now };
  const days = allDayKeyBounds(range, Intl.DateTimeFormat().resolvedOptions().timeZone);
  measure(
    'list_records: last 30 days',
    () => listRecords(db, { ...range, allDayFrom: days.from, allDayTo: days.to, limit: 50 }),
    2,
  );
  measure('list_records: images', () => listRecords(db, { mediaKind: 'image', limit: 50 }), 2);

  // Ask's thread and count reads (broaden-ask-tools); query words are constants typed here.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const threads = measure(
    'list_threads: first 20, all sources',
    () => listThreads(db, { scope: {}, limit: 20, region, now }),
    3,
  );
  measure(
    'list_threads: chats, last 7 days',
    () =>
      listThreads(db, {
        scope: {
          sources: ['imessage', 'whatsapp'],
          from: now - 7 * 86_400_000,
          allDayFrom: allDayKeyBounds({ from: now - 7 * 86_400_000 }, zone).from,
        },
        limit: 20,
        region,
        now,
      }),
    3,
  );
  measure(
    'list_threads: query "family"',
    () => listThreads(db, { scope: {}, query: 'family', limit: 20, region, now }),
    3,
  );
  const busiestThread = threads?.threads[0]?.threadKey;
  if (busiestThread)
    measure('list_records: newest thread', () => listRecords(db, { threadKey: busiestThread, limit: 50 }), 2);
  for (const groupBy of COUNT_GROUP_BY)
    measure(`count_records: all, by ${groupBy}`, () => countRecords(db, {}, groupBy, 20, zone), 2);
  measure(
    'count_records: mail, by contact',
    () => countRecords(db, { sources: ['gmail', 'apple-mail'] }, 'contact', 20, zone),
    2,
  );

  // The people resolver on generic typed text, chosen here, not taken from data.
  for (const text of ['ma', 'john', 'ana s', 'gmail', '4155', 'support@'])
    measure(`resolvePeople "${text}"`, () => resolvePeople(db, text, region, { limit: 8, now }), 3);
  measure('findPeople "john"', () => findPeople(db, 'john', region), 2);

  // Search: the keyword leg, its counts, the person leg and places.
  for (const q of ['meeting', 'invoice 2026', 'the', 're']) {
    const chunks = measure(`lexicalSearch "${q}"`, () => lexicalSearch(db, q), 2);
    measure(`countBySource "${q}"`, () => countBySource(db, q), 2);
    if (!chunks) continue;
    const hits = measure(`collapseToRecords "${q}"`, () => collapseToRecords(db, chunks), 2) ?? [];
    const compose = `composeWithPeople "${q}"`;
    // The person leg reads eligibility too: on a profile older than the step needs, it is skipped with the step.
    const skip = skipLine(compose, profileVersion);
    if (skip) {
      if (wanted(compose)) out(skip);
      continue;
    }
    const people = matchPeople(raw, q, region, 8, now);
    const composed = measure(compose, () => composeWithPeople(db, people, hits, { limit: 8, foldCards: true, now }), 2);
    if (composed) measure(`attachPlaces "${q}"`, () => attachPlaces(db, composed.hits), 3);
  }

  // Settings' status facts.
  measure('sync snapshots (Settings)', () => listSourceSyncSnapshots(db, now), 4);
  measure('status facts, all accounts (Settings)', () => statusAccounts(db).map((a) => accountStatusFacts(db, a)), 4);
}

// `npm run probe:hot-reads` runs `vite-node --script`; importing this module for its helpers never runs the probe.
if (isEntryModule(import.meta.url, process.argv[1])) main();
