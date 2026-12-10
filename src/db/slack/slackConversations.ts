/**
 * A Slack account's conversation catalog and the user's selection
 * (add-slack-source). Every conversation the user is in is stored, imported
 * or not, so a later left navigation can use it. DMs and group DMs are
 * selected by default, including ones that appear later; a channel only by
 * the user. Starred channels are offered pre-checked in the picker, and stay
 * unselected until the user confirms it. Deselecting stops importing and
 * deletes nothing (absence is never deletion).
 *
 * The thread follow state and VIP list are account facts beside the records:
 * Inbox reads them live (D118), so a change never makes a record revision.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { slackCatalogMembers } from '../../shared/node/slackCatalogMembers';
import { slackConversationLabel, type SlackPickerRow } from '../../shared/web/slack';
export type { SlackPickerRow } from '../../shared/web/slack';

export type SlackKind = 'channel' | 'private' | 'im' | 'mpim';
/** One catalog entry as the driver read it from the helper's store. */
export interface SlackCatalogInput {
  /** false for counts-only discoveries, which report no preference facts. */
  preferencesKnown?: boolean;
  /** undefined/null is unknown; [] is confirmed empty. */
  memberIds?: readonly string[] | null;
  conversationId: string;
  kind: SlackKind;
  name: string;
  dmUserId: string | null;
  member: boolean;
  archived: boolean;
  starred: boolean;
  muted: boolean;
  priority: number | null;
  memberCount: number | null;
  sectionId: string | null;
  sectionName: string | null;
  lastRead: string | null;
  latest: string | null;
  mentionCount: number | null;
  fromMe: number | null;
  mentions: number | null;
  suggestionTs: string | null;
}
export interface SlackConversationRow {
  account_id: string;
  conversation_id: string;
  kind: SlackKind;
  name: string;
  dm_user_id: string | null;
  is_member: number;
  is_archived: number;
  member_ids_json: string | null;
  members_acquired_at: number | null;
  starred: number;
  muted: number;
  priority: number | null;
  member_count: number | null;
  section_id: string | null;
  section_name: string | null;
  last_read: string | null;
  latest: string | null;
  mention_count: number | null;
  from_me: number | null;
  mentions: number | null;
  suggestion_ts: string | null;
  selected: number;
  selected_by: 'default' | 'user' | null;
  imported_mark: string | null;
  reached_window: number;
  walked_latest: string | null;
  unavailable_at: number | null;
  updated_at: number;
  /** The last thread-reply sweep (migration 057). */
  swept_at: number | null;
  sweep_status: 'ok' | 'unsupported' | 'error' | null;
  swept_through: string | null;
  /** Messages imported whose people's profiles no profiles pass has delivered yet (migration 060). */
  profiles_due_at: number | null;
  /**
   * The walk's own marks (migration 060), set only from the helper's store right after a walk
   * (`markSlackWalkProgress`), never from what Brief holds: how far down it has read without a gap
   * (the window start once it reached it), the newest top-level message a walk that read Slack's
   * newest messages reached (the catch-up starts 48 hours before it), and where the messages a walk
   * wrote that Brief's import has not finished begin.
   */
  walked_oldest: string | null;
  walked_newest: string | null;
  import_since: string | null;
  /**
   * Slack's last refusal of the conversation's own requests (migration 061): when, Slack's error code, and how many
   * walks in a row it refused; all null once a walk finishes (`markSlackConversationRefused`).
   */
  failed_at: number | null;
  failure_code: string | null;
  failure_count: number | null;
}

const isDm = (kind: SlackKind): boolean => kind === 'im' || kind === 'mpim';

/** A conversation the helper found unavailable is tried again this long after, unless the user rejoins or selects it sooner. */
export const SLACK_UNAVAILABLE_RETRY_MS = 7 * 86_400_000;

/**
 * A conversation or thread Slack refused (restricted_action, team_access_not_granted, ekm_access_denied, …; the
 * helper reports it and goes on, fork brief-v0.2.3) is set aside this long after its first refusal, the wait
 * doubling with each refusal in a row up to SLACK_REFUSED_MAX_BACKOFF_MS: 1, 2, 4, 8, 16, then every 24 hours.
 */
export const SLACK_REFUSED_BACKOFF_MS = 60 * 60_000;
export const SLACK_REFUSED_MAX_BACKOFF_MS = 24 * 60 * 60_000;
/**
 * Refusals in a row after which a conversation no longer holds the first import open (`slackFirstImportDone`) and a
 * thread no longer holds its conversation's sweep mark: it is still tried at its backoff, and Content says Slack
 * refuses it.
 */
export const SLACK_REFUSED_SET_ASIDE = 3;

/** How long a conversation or thread refused `count` times in a row waits before it is tried again. */
export function slackRefusalBackoffMs(count: number): number {
  return Math.min(SLACK_REFUSED_BACKOFF_MS * 2 ** Math.min(Math.max(count, 1) - 1, 10), SLACK_REFUSED_MAX_BACKOFF_MS);
}
/**
 * SQL: the row (alias `t`) is not waiting out a refusal at `?` (now): never refused, or its backoff has passed. The
 * one SQL form of `slackRefusalBackoffMs`, shared with slackThreads.ts.
 */
export const slackRefusalOverSql = (t: string): string =>
  `(${t}.failed_at IS NULL OR ${t}.failed_at+min(${SLACK_REFUSED_BACKOFF_MS}*(1<<min(max(coalesce(${t}.failure_count,1),1)-1,10)),${SLACK_REFUSED_MAX_BACKOFF_MS})<=?)`;

/** Whether a conversation or thread row is still waiting out a refusal at `now`: the code form of `slackRefusalOverSql`. */
export function slackRefusalWaiting(
  row: { failed_at: number | null; failure_count: number | null },
  now: number,
): boolean {
  return row.failed_at !== null && row.failed_at + slackRefusalBackoffMs(row.failure_count ?? 1) > now;
}

/**
 * The user gave Slack a fresh chance (Sign in again, a new store, or picking a
 * conversation again in the picker): every refusal of the account, or of one
 * conversation, is forgotten. A conversation's three marks go back to null
 * (its walk marks still say what it owes). A thread's refusal is reset to
 * due at once, never removed: a thread Slack refused may be owed only by its
 * own row (a swept thread whose conversation's sweep mark has moved past it,
 * `slackRefusedThreadsToRetry`), so the row keeps `failed_at` (as
 * SLACK_REFUSAL_RESET_AT, long over) until a read succeeds, with its count and
 * code gone.
 */
export const SLACK_REFUSAL_RESET_AT = 0;
export function resetSlackRefusals(db: Db, accountId: string, conversationId?: string): void {
  const only = conversationId === undefined ? '' : ' AND conversation_id=?';
  const args = conversationId === undefined ? [accountId] : [accountId, conversationId];
  stmt(
    db,
    `UPDATE slack_conversations SET failed_at=NULL,failure_code=NULL,failure_count=NULL WHERE account_id=?${only} AND failed_at IS NOT NULL`,
  ).run(...args);
  stmt(
    db,
    `UPDATE slack_threads SET failed_at=${SLACK_REFUSAL_RESET_AT},failure_code=NULL,failure_count=NULL WHERE account_id=?${only} AND failed_at IS NOT NULL`,
  ).run(...args);
}

/**
 * What a catalog upsert sets on a conversation it already holds, column by
 * expression over `excluded` (the incoming row) and the stored row. A read
 * that changes none of them leaves the row alone: the catalog is upserted on
 * every check (every 30 s), and most of it never changes.
 */
const CATALOG_UPDATES: ReadonlyArray<readonly [column: string, value: string]> = [
  ['kind', 'excluded.kind'],
  ['name', "CASE WHEN excluded.name<>'' THEN excluded.name ELSE slack_conversations.name END"],
  ['dm_user_id', 'coalesce(excluded.dm_user_id,slack_conversations.dm_user_id)'],
  ['member_ids_json', 'coalesce(excluded.member_ids_json,slack_conversations.member_ids_json)'],
  ['members_acquired_at', 'coalesce(slack_conversations.members_acquired_at,excluded.members_acquired_at)'],
  ['is_member', 'excluded.is_member'],
  ['is_archived', 'excluded.is_archived'],
  [
    'starred',
    'CASE WHEN excluded.preferences_acquired_at IS NOT NULL THEN excluded.starred ELSE slack_conversations.starred END',
  ],
  [
    'muted',
    'CASE WHEN excluded.preferences_acquired_at IS NOT NULL THEN excluded.muted ELSE slack_conversations.muted END',
  ],
  ['preferences_acquired_at', 'coalesce(slack_conversations.preferences_acquired_at,excluded.preferences_acquired_at)'],
  ['priority', 'excluded.priority'],
  ['member_count', 'coalesce(excluded.member_count,slack_conversations.member_count)'],
  ['section_id', 'excluded.section_id'],
  ['section_name', 'excluded.section_name'],
  ['last_read', 'coalesce(excluded.last_read,slack_conversations.last_read)'],
  ['latest', 'coalesce(excluded.latest,slack_conversations.latest)'],
  ['mention_count', 'coalesce(excluded.mention_count,slack_conversations.mention_count)'],
  ['from_me', 'coalesce(excluded.from_me,slack_conversations.from_me)'],
  ['mentions', 'coalesce(excluded.mentions,slack_conversations.mentions)'],
  ['suggestion_ts', 'coalesce(excluded.suggestion_ts,slack_conversations.suggestion_ts)'],
  // A conversation the helper found unavailable (left, deleted) is walked again when the user rejoins it (the catalog
  // listed them as no member and lists them as one now), and otherwise once a week while the catalog lists them as a
  // member. Membership alone is no news: every DM and group DM, and every conversation only client.counts reports,
  // reads as a member, so clearing on it would walk a conversation Slack refuses at every catalog read.
  [
    'unavailable_at',
    `CASE WHEN excluded.is_member=1 AND (slack_conversations.is_member=0 OR slack_conversations.unavailable_at<=@now-${SLACK_UNAVAILABLE_RETRY_MS})
    THEN NULL ELSE slack_conversations.unavailable_at END`,
  ],
];

/**
 * Upsert the catalog. A DM or group DM seen for the first time is selected by
 * default; an unchanged row is not rewritten. A conversation marked
 * unavailable is available again when the user rejoined it, or a week after
 * the finding (`SLACK_UNAVAILABLE_RETRY_MS`).
 */
export function upsertSlackCatalog(db: Db, accountId: string, rows: readonly SlackCatalogInput[], now: number): void {
  const upsert = stmt(
    db,
    `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,dm_user_id,is_member,is_archived,starred,muted,priority,member_count,
      section_id,section_name,last_read,latest,mention_count,from_me,mentions,suggestion_ts,selected,selected_by,updated_at,preferences_acquired_at,member_ids_json,members_acquired_at)
    VALUES(@account,@id,@kind,@name,@dm,@member,@archived,@starred,@muted,@priority,@memberCount,@sectionId,@sectionName,@lastRead,@latest,@mentionCount,
      @fromMe,@mentions,@suggestionTs,@selected,@selectedBy,@now,@preferencesAt,@members,@membersAt)
    ON CONFLICT(account_id,conversation_id) DO UPDATE SET ${CATALOG_UPDATES.map(([column, value]) => `${column}=${value}`).join(',')},updated_at=excluded.updated_at
    WHERE ${CATALOG_UPDATES.map(([column, value]) => `slack_conversations.${column} IS NOT ${value}`).join(' OR ')}`,
  );
  for (const r of rows) {
    const members = slackCatalogMembers(r.memberIds);
    upsert.run({
      account: accountId,
      id: r.conversationId,
      kind: r.kind,
      name: r.name,
      dm: r.dmUserId,
      member: Number(r.member),
      archived: Number(r.archived),
      starred: Number(r.starred),
      muted: Number(r.muted),
      priority: r.priority,
      memberCount: r.memberCount,
      sectionId: r.sectionId,
      sectionName: r.sectionName,
      lastRead: r.lastRead,
      latest: r.latest,
      mentionCount: r.mentionCount,
      fromMe: r.fromMe,
      mentions: r.mentions,
      suggestionTs: r.suggestionTs,
      selected: isDm(r.kind) ? 1 : 0,
      selectedBy: isDm(r.kind) ? 'default' : null,
      now,
      preferencesAt: r.preferencesKnown === false ? null : now,
      members: members === null ? null : JSON.stringify(members),
      membersAt: members === null ? null : now,
    });
  }
}

export function setSlackVips(db: Db, accountId: string, userIds: readonly string[]): void {
  stmt(db, 'DELETE FROM slack_vip_users WHERE account_id=?').run(accountId);
  const insert = stmt(db, 'INSERT OR IGNORE INTO slack_vip_users(account_id,user_id) VALUES(?,?)');
  for (const id of userIds) insert.run(accountId, id);
}

export function setSlackThreadState(
  db: Db,
  accountId: string,
  conversationId: string,
  threadTs: string,
  subscribed: boolean,
  lastRead: string | null,
): void {
  stmt(
    db,
    `INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,?,?,?,?)
    ON CONFLICT(account_id,conversation_id,thread_ts) DO UPDATE SET subscribed=excluded.subscribed,last_read=coalesce(excluded.last_read,slack_threads.last_read)`,
  ).run(accountId, conversationId, threadTs, Number(subscribed), lastRead);
}

export function slackConversation(db: Db, accountId: string, conversationId: string): SlackConversationRow | undefined {
  return stmt(db, 'SELECT * FROM slack_conversations WHERE account_id=? AND conversation_id=?').get(
    accountId,
    conversationId,
  ) as SlackConversationRow | undefined;
}
export function slackConversations(db: Db, accountId: string): SlackConversationRow[] {
  return stmt(db, 'SELECT * FROM slack_conversations WHERE account_id=? ORDER BY conversation_id').all(
    accountId,
  ) as SlackConversationRow[];
}

/**
 * The user saved the picker: their choice for some conversations (DMs and
 * group DMs can be deselected too), and the confirmation itself, which holds
 * even when there was nothing to choose (no channel, or no conversation yet).
 * A conversation the user selects is tried again even if the helper once
 * found it unavailable: the user says it is theirs to read.
 */
export function setSlackSelection(
  db: Db,
  accountId: string,
  choices: ReadonlyArray<{ conversationId: string; selected: boolean }>,
  now: number,
): number {
  const update = stmt(
    db,
    `UPDATE slack_conversations SET selected=?,selected_by='user',unavailable_at=CASE WHEN ? THEN NULL ELSE unavailable_at END,updated_at=?
    WHERE account_id=? AND conversation_id=?`,
  );
  const wasSelected = stmt(
    db,
    'SELECT selected FROM slack_conversations WHERE account_id=? AND conversation_id=?',
  ).pluck();
  let changed = 0;
  db.transaction(() => {
    for (const c of choices) {
      // Picked again (it was not selected): Slack's earlier refusals of it and its threads are forgotten (resetSlackRefusals).
      if (c.selected && wasSelected.get(accountId, c.conversationId) === 0)
        resetSlackRefusals(db, accountId, c.conversationId);
      changed += update.run(Number(c.selected), Number(c.selected), now, accountId, c.conversationId).changes;
    }
    stmt(db, 'UPDATE slack_accounts SET selection_confirmed_at=? WHERE account_id=?').run(now, accountId);
  }).immediate();
  return changed;
}

/**
 * Whether the user has confirmed a selection (the picker was saved once): the
 * account's confirmation, or a choice kept from an earlier store of the same
 * account (a keep-Disconnect forgets the store's row, not the choices).
 */
export function slackSelectionConfirmed(db: Db, accountId: string): boolean {
  return !!stmt(
    db,
    `SELECT 1 WHERE EXISTS(SELECT 1 FROM slack_accounts WHERE account_id=? AND selection_confirmed_at IS NOT NULL)
    OR EXISTS(SELECT 1 FROM slack_conversations WHERE account_id=? AND selected_by='user')`,
  ).get(accountId, accountId);
}

/**
 * Unread as the walk order reads it: Slack's newest message is past the user's
 * read point (both from client.counts; an unknown read point is not unread).
 * In a muted conversation only a mention counts, unless it is starred: the
 * Inbox rule's muting (D118).
 */
const WALK_UNREAD_SQL = `(last_read IS NOT NULL AND latest IS NOT NULL AND latest>last_read AND (muted=0 OR starred=1))`;
const DM_SQL = `kind IN ('im','mpim')`;
/** 0: unread DMs and group DMs, and any conversation with an unread mention; 1: other unread; 2: the rest. */
const WALK_TIER_SQL = `CASE WHEN coalesce(mention_count,0)>0 OR (${DM_SQL} AND ${WALK_UNREAD_SQL}) THEN 0 WHEN ${WALK_UNREAD_SQL} THEN 1 ELSE 2 END`;

/**
 * The selected conversations a check walks or imports: every one that has not
 * reached the window yet, whose newest message (client.counts' `latest`) is
 * newer than the one its last walk of Slack's newest messages ran against, or
 * whose walk wrote messages Brief's import has not finished (`import_since`).
 * A walk that imported nothing (a quiet conversation, or a newest message that
 * is not in its history) still counts as finished, so it is not walked again
 * until Slack reports newer activity.
 *
 * Unread first, so what the user has not read yet arrives in the first check
 * that sees it, even with more than a check's worth changed: (1) unread DMs
 * and group DMs, and any conversation with an unread mention; (2) other unread
 * conversations; (3) every other changed one, DMs and group DMs first. Newest
 * activity first within each. A conversation still in its first import sits
 * in the same tiers, so an unread one is not held behind a long channel.
 */
export function slackConversationsToWalk(db: Db, accountId: string, now: number): SlackConversationRow[] {
  // A conversation Slack refused waits out its backoff (SLACK_REFUSED_BACKOFF_MS): no walk meanwhile. One whose walk
  // committed pages Brief has not imported yet (`import_since`) is still listed: its import needs no Slack request, so
  // the plan imports it without walking (`slackRefusalWaiting`, planSlackWalk).
  return stmt(
    db,
    `SELECT * FROM slack_conversations c WHERE account_id=? AND selected=1 AND unavailable_at IS NULL AND (${slackRefusalOverSql('c')} OR import_since IS NOT NULL)
      AND (reached_window=0 OR import_since IS NOT NULL OR (latest IS NOT NULL AND (walked_latest IS NULL OR latest>walked_latest)))
    ORDER BY ${WALK_TIER_SQL}, CASE WHEN ${WALK_TIER_SQL}=2 AND ${DM_SQL} THEN 0 ELSE 1 END, coalesce(latest,'') DESC, conversation_id`,
  ).all(accountId, now) as SlackConversationRow[];
}

/** What one walk of a conversation did, read from the helper's store right after it (`markSlackWalkProgress`). */
export interface SlackWalkProgress {
  /** How far down the walk read without a gap: its `since` once it reached it, else the oldest point it proved; null: none. */
  oldest: string | null;
  /** The newest top-level message, for a walk that read Slack's newest messages; null otherwise. */
  newest: string | null;
  /** The `latest` (client.counts, read before the walk) a walk that read Slack's newest messages ran against; null otherwise. */
  latest: string | null;
  /** The walk's `since`: what it wrote from there on is owed to Brief's import until a conversation import covers it. */
  importSince: string;
}

/**
 * A walk's own progress, saved right after the helper's walk and before
 * Brief's import (which a scheduled check can cut short at its page budget),
 * in one statement: every mark only moves on (`walked_oldest` down,
 * `walked_newest` and `walked_latest` up), and `import_since` keeps the
 * oldest point still owed. Nothing else sets them: a late-reply read brings
 * thread parents, older or newer than what the walk read, and what Brief
 * holds is no measure of how far a walk got.
 */
export function markSlackWalkProgress(
  db: Db,
  accountId: string,
  conversationId: string,
  p: SlackWalkProgress,
  now: number,
): void {
  stmt(
    db,
    `UPDATE slack_conversations SET
      walked_oldest=CASE WHEN @oldest IS NOT NULL AND (walked_oldest IS NULL OR @oldest<walked_oldest) THEN @oldest ELSE walked_oldest END,
      walked_newest=CASE WHEN @newest IS NOT NULL AND (walked_newest IS NULL OR @newest>walked_newest) THEN @newest ELSE walked_newest END,
      walked_latest=CASE WHEN @latest IS NOT NULL AND (walked_latest IS NULL OR @latest>walked_latest) THEN @latest ELSE walked_latest END,
      import_since=CASE WHEN import_since IS NULL OR @importSince<import_since THEN @importSince ELSE import_since END,
      updated_at=@now WHERE account_id=@account AND conversation_id=@id`,
  ).run({
    oldest: p.oldest,
    newest: p.newest,
    latest: p.latest,
    importSince: p.importSince,
    now,
    account: accountId,
    id: conversationId,
  });
}

/**
 * Brief's import of a walked conversation from `since` committed its last
 * page (`newest`: the newest message it imported, null when none). What the
 * walk owed from `since` on is imported, and the conversation has reached the
 * window once its walk has read down to `since` (`walked_oldest`): its first
 * import is over. `imported_mark` only says Brief imported from it.
 */
export function markSlackImported(
  db: Db,
  accountId: string,
  conversationId: string,
  newest: string | null,
  since: string,
  now: number,
): void {
  stmt(
    db,
    `UPDATE slack_conversations SET
      imported_mark=CASE WHEN @newest IS NOT NULL AND (imported_mark IS NULL OR @newest>imported_mark) THEN @newest ELSE imported_mark END,
      reached_window=max(reached_window,CASE WHEN walked_oldest IS NOT NULL AND walked_oldest<=@since THEN 1 ELSE 0 END),
      import_since=CASE WHEN import_since IS NOT NULL AND import_since>=@since THEN NULL ELSE import_since END,
      updated_at=@now WHERE account_id=@account AND conversation_id=@id`,
  ).run({ newest, since, now, account: accountId, id: conversationId });
}

/** The conversations Brief has imported messages from (a walk committed a mark), for the profiles pass of a first import. */
export function slackImportedConversationIds(db: Db, accountId: string): string[] {
  return stmt(
    db,
    'SELECT conversation_id FROM slack_conversations WHERE account_id=? AND imported_mark IS NOT NULL ORDER BY conversation_id',
  )
    .pluck()
    .all(accountId) as string[];
}

/**
 * A check imported messages of these conversations: their people's profiles
 * are due until a profiles pass covers them. A check that yields before its
 * profiles pass (the committed-page budget) leaves the mark, so the next
 * check delivers them even when it walks other conversations. A conversation
 * already due is left as it is (no write).
 */
export function markSlackProfilesDue(db: Db, accountId: string, conversationId: string, now: number): void {
  stmt(
    db,
    'UPDATE slack_conversations SET profiles_due_at=? WHERE account_id=? AND conversation_id=? AND profiles_due_at IS NULL',
  ).run(now, accountId, conversationId);
}

/**
 * The naming evidence each held DM and group DM carries (its counterpart and
 * acquired members), by conversation id: read before and after a catalog
 * upsert, a new or changed entry is a conversation whose people's profiles
 * are due.
 */
export function slackDmNamingEvidence(db: Db, accountId: string): Map<string, string> {
  const rows = stmt(
    db,
    "SELECT conversation_id,dm_user_id,member_ids_json FROM slack_conversations WHERE account_id=? AND kind IN ('im','mpim')",
  ).all(accountId) as Array<{ conversation_id: string; dm_user_id: string | null; member_ids_json: string | null }>;
  return new Map(rows.map((r) => [r.conversation_id, JSON.stringify([r.dm_user_id, r.member_ids_json])]));
}

/** The conversations whose people's profiles are due (`markSlackProfilesDue`). */
export function slackProfilesDueConversationIds(db: Db, accountId: string): string[] {
  return stmt(
    db,
    'SELECT conversation_id FROM slack_conversations WHERE account_id=? AND profiles_due_at IS NOT NULL ORDER BY conversation_id',
  )
    .pluck()
    .all(accountId) as string[];
}

/** A profiles pass over these conversations committed: their people's profiles are no longer due. */
export function clearSlackProfilesDue(db: Db, accountId: string, conversationIds: readonly string[]): void {
  const clear = stmt(
    db,
    'UPDATE slack_conversations SET profiles_due_at=NULL WHERE account_id=? AND conversation_id=? AND profiles_due_at IS NOT NULL',
  );
  db.transaction(() => {
    for (const id of conversationIds) clear.run(accountId, id);
  })();
}

/** Slack no longer shows the conversation to the user (left, deleted): stop walking it; its records stay. */
export function markSlackUnavailable(db: Db, accountId: string, conversationId: string, now: number): void {
  stmt(db, 'UPDATE slack_conversations SET unavailable_at=?,updated_at=? WHERE account_id=? AND conversation_id=?').run(
    now,
    now,
    accountId,
    conversationId,
  );
}

/**
 * Slack refused the conversation's own request (`conversation_error`, with
 * Slack's error code): one more refusal in a row, from now. Its records and
 * walk marks stay; it waits out its backoff (`slackConversationsToWalk`).
 */
export function markSlackConversationRefused(
  db: Db,
  accountId: string,
  conversationId: string,
  code: string,
  now: number,
): void {
  stmt(
    db,
    `UPDATE slack_conversations SET failed_at=?,failure_code=?,failure_count=coalesce(failure_count,0)+1,updated_at=?
    WHERE account_id=? AND conversation_id=?`,
  ).run(now, code, now, accountId, conversationId);
}

/** A walk of the conversation finished: whatever Slack refused before is over. */
export function clearSlackConversationRefusal(db: Db, accountId: string, conversationId: string): void {
  stmt(
    db,
    `UPDATE slack_conversations SET failed_at=NULL,failure_code=NULL,failure_count=NULL
    WHERE account_id=? AND conversation_id=? AND failed_at IS NOT NULL`,
  ).run(accountId, conversationId);
}

/** Selected conversations that hold the first import open: not unavailable, not reached the window, not set aside by Slack's refusals. */
const HOLDS_FIRST_IMPORT_SQL = `selected=1 AND unavailable_at IS NULL AND reached_window=0 AND coalesce(failure_count,0)<${SLACK_REFUSED_SET_ASIDE}`;

/**
 * Whether the first import is over: every selected conversation has reached
 * the window once. Profiles still due (a check yielded before its profiles
 * pass) do not hold it open: after it, each check's profiles pass still
 * covers them (`profiles_due_at`), and a check with nothing to walk runs one
 * for them alone. Neither does a conversation Slack refused
 * SLACK_REFUSED_SET_ASIDE times in a row: it is still tried at its backoff,
 * and Content lists it as refused; one refused fewer times still holds it
 * (it may be a passing refusal). A conversation set aside that a later walk
 * finishes counts again, and reaches the window like any other.
 */
export function slackFirstImportDone(db: Db, accountId: string): boolean {
  return !stmt(db, `SELECT 1 FROM slack_conversations WHERE account_id=? AND ${HOLDS_FIRST_IMPORT_SQL} LIMIT 1`).get(
    accountId,
  );
}

/** The selected conversations still walking to the window that hold the first import open (Content's coverage). */
export function slackConversationsImporting(db: Db, accountId: string): number {
  return stmt(db, `SELECT count(*) FROM slack_conversations WHERE account_id=? AND ${HOLDS_FIRST_IMPORT_SQL}`)
    .pluck()
    .get(accountId) as number;
}

/** A selected conversation Slack refuses, for Content's coverage: the newest refusals first. */
export interface SlackRefusedConversation {
  conversationId: string;
  kind: SlackKind;
  name: string;
  code: string;
  count: number;
  failedAt: number;
}
export function slackRefusedConversations(db: Db, accountId: string): SlackRefusedConversation[] {
  return (
    stmt(
      db,
      `SELECT conversation_id,kind,name,failure_code,failure_count,failed_at FROM slack_conversations
      WHERE account_id=? AND selected=1 AND unavailable_at IS NULL AND failed_at IS NOT NULL ORDER BY failed_at DESC,conversation_id`,
    ).all(accountId) as Array<{
      conversation_id: string;
      kind: SlackKind;
      name: string;
      failure_code: string | null;
      failure_count: number | null;
      failed_at: number;
    }>
  ).map((r) => ({
    conversationId: r.conversation_id,
    kind: r.kind,
    name: r.name,
    code: r.failure_code ?? '',
    count: r.failure_count ?? 1,
    failedAt: r.failed_at,
  }));
}

/**
 * The channel picker: every catalog conversation, ranked by the user's own
 * mentions and messages over the last year, Slack's channel priority and
 * recency. Never decides Inbox (D118).
 */
export function slackPickerRows(db: Db, accountId: string, now: number): SlackPickerRow[] {
  const confirmed = slackSelectionConfirmed(db, accountId);
  return slackConversations(db, accountId)
    .map((r): SlackPickerRow => {
      const fromMe = r.from_me ?? 0,
        mentions = r.mentions ?? 0;
      const latestMs = r.latest ? Number(r.latest.split('../index')[0]) * 1000 : 0;
      const days = latestMs ? Math.max(0, (now - latestMs) / 86_400_000) : 365;
      const score =
        mentions * 3 + fromMe * 2 + (r.priority ?? 0) * 10 + Math.max(0, 30 - days) / 3 + (r.starred ? 5 : 0);
      const selected = r.selected === 1;
      return {
        conversationId: r.conversation_id,
        kind: r.kind,
        name: slackConversationLabel({ kind: r.kind, name: r.name, dmUserId: r.dm_user_id }),
        starred: r.starred === 1,
        muted: r.muted === 1,
        archived: r.is_archived === 1,
        selected,
        suggested: confirmed ? selected : selected || r.starred === 1,
        sectionName: r.section_name,
        memberCount: r.member_count,
        fromMe,
        mentions,
        score: Math.round(score * 100) / 100,
      };
    })
    .sort((a, b) => Number(isDm(a.kind)) - Number(isDm(b.kind)) || b.score - a.score || a.name.localeCompare(b.name));
}

/**
 * Only catalog DM/group identities, never an unrelated workspace directory: those of `conversationIds` when given
 * (the conversations a profiles pass covers), otherwise of every held DM and group DM.
 */
export function slackCatalogProfileUserIds(db: Db, accountId: string, conversationIds?: readonly string[]): string[] {
  const only = conversationIds ? new Set(conversationIds) : null;
  const ids = new Set<string>();
  for (const c of slackConversations(db, accountId)) {
    if (!isDm(c.kind) || (only && !only.has(c.conversation_id))) continue;
    if (c.member_ids_json !== null)
      for (const id of slackCatalogMembers(JSON.parse(c.member_ids_json)) ?? []) ids.add(id);
    else if (c.kind === 'im' && c.dm_user_id && /^[UWB][A-Z0-9]{1,63}$/.test(c.dm_user_id)) ids.add(c.dm_user_id);
  }
  return [...ids].sort();
}

/** The conversations the user chose to import that Slack still serves (the picker's selection). */
export function slackChosenConversations(db: Db, accountId: string): number {
  return db
    .prepare('SELECT count(*) FROM slack_conversations WHERE account_id=? AND selected=1 AND unavailable_at IS NULL')
    .pluck()
    .get(accountId) as number;
}
