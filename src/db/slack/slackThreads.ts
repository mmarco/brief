/**
 * Late replies in old Slack threads (add-slack-source, D122, migration 057):
 * the marks behind the two ways a check reaches a reply the conversation walk
 * cannot, because its thread's parent is older than the walk's 48-hour
 * overlap.
 *
 *   followed threads   the Slack client's Threads view, read at the check
 *                      whose counts say a followed thread of a selected
 *                      conversation has unread replies, and at least every
 *                      SLACK_THREAD_CHECK_MS, down to the newest reply Brief
 *                      has seen ─▶ slack_threads.latest_reply ─▶ a thread
 *                      whose newest reply passed what Brief holds is read again
 *   every other thread a per-conversation `is:thread` search, each selected
 *                      conversation at most every SLACK_SWEEP_EVERY_MS, from its
 *                      last sweep ─▶ a reply Brief does not hold is read
 *
 * Marks, not records: nothing here makes a revision. The helper's own tables
 * (brief_threads, brief_sweep_*) are read through the store reader; this file
 * keeps what Brief decided from them.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { slackRefusalOverSql } from './slackConversations';

/**
 * A thread's messages in reply order: slack_messages(account_id, conversation_id,
 * thread_ts, ts) over messages in a thread (migration 060). Reads of one
 * thread name it (`INDEXED BY`), so they never walk the conversation's
 * (account, conversation, ts) key instead (hotReadPlans.test.ts pins them).
 */
export const SLACK_THREAD_INDEX = 'slack_messages_thread';

/** A reply-only import can leave the held parent's provider reply_count stale. */
export const SLACK_HELD_DISCUSSION_SQL = `(m.thread_ts IS NOT NULL OR m.reply_count>0 OR EXISTS (
  SELECT 1 FROM slack_messages reply INDEXED BY ${SLACK_THREAD_INDEX}
  JOIN source_records live_reply ON live_reply.id=reply.record_id AND live_reply.state='live'
  WHERE reply.account_id=m.account_id AND reply.conversation_id=m.conversation_id
    AND reply.thread_ts=m.ts AND reply.thread_ts IS NOT NULL AND reply.ts<>m.ts AND reply.system=0 LIMIT 1))`;

/** The followed-threads view is read at least this often (every tenth 30-second check). */
export const SLACK_THREAD_CHECK_MS = 5 * 60_000;
/** A selected conversation is swept for thread replies at most this often. */
export const SLACK_SWEEP_EVERY_MS = 15 * 60_000;
/** Conversations swept per check: within the search pace (10 a minute), so the sweep never holds up a check for long. */
export const SLACK_SWEEPS_PER_CHECK = 5;
/** Threads whose replies one check reads at most; the rest wait for the next. */
export const SLACK_THREADS_PER_CHECK = 20;
/** A first sweep searches this far back: the walk's own overlap (D122). */
export const SLACK_SWEEP_FIRST_SPAN_MS = 48 * 60 * 60_000;
/** Search's index can lag a few minutes; the next sweep starts this far before the last one. */
export const SLACK_SWEEP_LAG_MS = 10 * 60_000;

/** Slack seconds.micros from epoch ms. */
const tsOf = (ms: number): string => `${Math.floor(Math.max(0, ms) / 1000)}.000000`;
/** The later of two Slack timestamps (string order holds for ten-digit seconds). */
const later = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);

// ─── followed threads ──────────────────────────────────────────────────────

export function slackThreadCheckDue(db: Db, accountId: string, now: number): boolean {
  const row = stmt(db, 'SELECT threads_checked_at FROM slack_accounts WHERE account_id=?').get(accountId) as
    { threads_checked_at: number | null } | undefined;
  return !!row && (row.threads_checked_at === null || now - row.threads_checked_at >= SLACK_THREAD_CHECK_MS);
}

/** client.counts' threads section, as the helper stored it (ext 3). */
export interface SlackThreadCountsInput {
  hasUnreads: boolean;
  channels: ReadonlyArray<{ conversationId: string; unread: number; mentions: number }>;
}

/**
 * Whether Slack says a followed thread Brief imports has unread replies: then
 * a check reads the view at once instead of waiting for SLACK_THREAD_CHECK_MS.
 * The per-conversation counts decide when Slack gives them (a thread of a
 * conversation the user did not select is never a reason); without them, the
 * section's own flag does. Slack zeroes both once the user reads the replies
 * there, so replies already read wait for the cadence.
 */
export function slackFollowedThreadsUnread(db: Db, accountId: string, counts: SlackThreadCountsInput | null): boolean {
  if (!counts) return false;
  const channels = counts.channels.filter((c) => c.unread > 0 || c.mentions > 0);
  if (!channels.length) return counts.hasUnreads;
  const selected = stmt(
    db,
    'SELECT 1 FROM slack_conversations WHERE account_id=? AND conversation_id=? AND selected=1 AND unavailable_at IS NULL',
  );
  return channels.some((c) => !!selected.get(accountId, c.conversationId));
}

/** Recheck read points even when neither the reply time nor the workspace count changes. */
export function hasRecentFollowedThreads(db: Db, accountId: string, since: string): boolean {
  return !!stmt(
    db,
    `SELECT 1 FROM slack_threads t JOIN slack_conversations c USING(account_id,conversation_id)
WHERE t.account_id=? AND t.subscribed=1 AND t.latest_reply>=? AND c.selected=1 AND c.unavailable_at IS NULL LIMIT 1`,
  ).get(accountId, since);
}

/** The newest reply the view has shown: the next read stops there. Null before the first complete read. */
export function slackThreadsUntil(db: Db, accountId: string): string | null {
  return (
    (
      stmt(db, 'SELECT threads_until FROM slack_accounts WHERE account_id=?').get(accountId) as
        { threads_until: string | null } | undefined
    )?.threads_until ?? null
  );
}

export interface FollowedThreadInput {
  conversationId: string;
  threadTs: string;
  latestReply: string;
  lastRead: string | null;
  subscribed: boolean;
}

/**
 * What one read of the view showed: each thread's newest reply, read point and
 * follow state, and the read itself (the cadence mark, and the stop mark once
 * the read reached it; a read cut short at its page cap keeps the old one, so
 * the next read pages as far again).
 */
export function applyFollowedThreads(
  db: Db,
  accountId: string,
  threads: readonly FollowedThreadInput[],
  read: { newest: string; reached: boolean },
  now: number,
): void {
  const upsert = stmt(
    db,
    `INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read,latest_reply) VALUES(?,?,?,?,?,?)
    ON CONFLICT(account_id,conversation_id,thread_ts) DO UPDATE SET subscribed=excluded.subscribed,
      last_read=coalesce(excluded.last_read,slack_threads.last_read),
      latest_reply=CASE WHEN slack_threads.latest_reply IS NULL OR excluded.latest_reply>slack_threads.latest_reply THEN excluded.latest_reply ELSE slack_threads.latest_reply END`,
  );
  db.transaction(() => {
    for (const t of threads)
      upsert.run(accountId, t.conversationId, t.threadTs, Number(t.subscribed), t.lastRead || null, t.latestReply);
    const until =
      read.reached && read.newest
        ? later(slackThreadsUntil(db, accountId), read.newest)
        : slackThreadsUntil(db, accountId);
    stmt(
      db,
      'UPDATE slack_accounts SET threads_checked_at=?,threads_until=?,threads_failed_at=NULL WHERE account_id=?',
    ).run(now, until, accountId);
  }).immediate();
}

/**
 * The view could not be read: try again at the next cadence, not at every
 * check, and remember the failure (migration 060) so Slack's thread unreads
 * wait out the cadence too (`slackThreadViewFailedRecently`).
 */
export function markSlackThreadCheck(db: Db, accountId: string, now: number): void {
  stmt(db, 'UPDATE slack_accounts SET threads_checked_at=?,threads_failed_at=? WHERE account_id=?').run(
    now,
    now,
    accountId,
  );
}

/** The view failed less than SLACK_THREAD_CHECK_MS ago: Slack's thread unreads are no reason to read it again yet. */
export function slackThreadViewFailedRecently(db: Db, accountId: string, now: number): boolean {
  const row = stmt(db, 'SELECT threads_failed_at FROM slack_accounts WHERE account_id=?').get(accountId) as
    { threads_failed_at: number | null } | undefined;
  return !!row && row.threads_failed_at !== null && now - row.threads_failed_at < SLACK_THREAD_CHECK_MS;
}

export interface SlackThreadFetch {
  conversationId: string;
  threadTs: string;
  since: string;
  through: string;
}

/**
 * The followed threads of selected conversations whose newest reply passed
 * what Brief holds: the newest reply it asked for (`fetched_through`), else
 * the newest message of the thread it imported. Each is read from that point
 * (inclusive), never from before `lower` (the import window's start); a thread
 * whose newest reply is older than the window has nothing to bring. Newest
 * reply first, at most `limit`.
 */
/** SQL: what Brief holds of thread `t`: the newest reply it asked for, else the newest message of it imported. */
const HELD_SQL = `coalesce(t.fetched_through, (SELECT max(m.ts) FROM slack_messages m INDEXED BY ${SLACK_THREAD_INDEX} WHERE m.account_id=t.account_id AND m.conversation_id=t.conversation_id AND m.thread_ts=t.thread_ts))`;

export function followedThreadsToFetch(db: Db, accountId: string, lower: string, limit: number): SlackThreadFetch[] {
  const rows = stmt(
    db,
    `SELECT t.conversation_id, t.thread_ts, t.latest_reply,
      ${HELD_SQL} held
    FROM slack_threads t JOIN slack_conversations c ON c.account_id=t.account_id AND c.conversation_id=t.conversation_id
    WHERE t.account_id=? AND t.latest_reply IS NOT NULL AND t.latest_reply>=? AND c.selected=1 AND c.unavailable_at IS NULL
    ORDER BY t.latest_reply DESC, t.conversation_id, t.thread_ts`,
  ).all(accountId, lower) as Array<{
    conversation_id: string;
    thread_ts: string;
    latest_reply: string;
    held: string | null;
  }>;
  return rows
    .filter((r) => r.held === null || r.latest_reply > r.held)
    .slice(0, limit)
    .map((r) => ({
      conversationId: r.conversation_id,
      threadTs: r.thread_ts,
      since: later(later(r.held, r.thread_ts), lower)!,
      through: r.latest_reply,
    }));
}

/** One thread's key in a check's reads. */
const threadKeyOf = (t: { conversationId: string; threadTs: string }): string =>
  `${t.conversationId}\u0000${t.threadTs}`;

/**
 * Which of these followed threads (`followedThreadsToFetch`) the user has not
 * read in Slack: a reply past the thread's read point (or no read point), or
 * one in a conversation whose followed threads client.counts reports unread
 * (`flagged`). They are the replies D122 brings within a check.
 */
export function unreadFollowedThreads(
  db: Db,
  accountId: string,
  threads: readonly SlackThreadFetch[],
  flagged: ReadonlySet<string>,
): SlackThreadFetch[] {
  const read = stmt(db, 'SELECT last_read FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?');
  return threads.filter((t) => {
    if (flagged.has(t.conversationId)) return true;
    const lastRead =
      (read.get(accountId, t.conversationId, t.threadTs) as { last_read: string | null } | undefined)?.last_read ??
      null;
    return lastRead === null || t.through > lastRead;
  });
}

/**
 * The threads one check reads, at most `limit`, so neither way of reaching a
 * late reply starves the other (D122), and threads Slack refused before are
 * tried again without starving either:
 *   1. unread followed threads, leaving at least half the budget (or every
 *      swept thread, when fewer) to the sweep while it has threads, and a
 *      quarter (or every refused thread, when fewer) to refused threads;
 *   2. swept threads by WHOLE conversation, in sweep order, each that fits:
 *      a conversation's sweep mark moves only once all its swept threads are
 *      read, so a part of one moves nothing;
 *   3. swept threads of conversations too big to fit whole, up to the sweep's
 *      share: each read thread is held afterwards, so the conversation
 *      shrinks until it fits;
 *   4. refused threads whose backoff is over (`slackRefusedThreadsToRetry`),
 *      up to their share;
 *   5. the rest of the unread followed threads, then refused threads, then
 *      other followed threads, then any swept thread left.
 * A thread in more than one list is read once, from its earliest point
 * through its latest.
 */
export function planSlackThreadReads(p: {
  unread: readonly SlackThreadFetch[];
  swept: readonly SlackThreadFetch[];
  followed: readonly SlackThreadFetch[];
  refused?: readonly SlackThreadFetch[];
  limit: number;
}): SlackThreadFetch[] {
  const refused = p.refused ?? [];
  const merged = new Map<string, SlackThreadFetch>();
  for (const t of [...p.unread, ...p.swept, ...refused, ...p.followed]) {
    const key = threadKeyOf(t),
      had = merged.get(key);
    merged.set(
      key,
      had
        ? {
            ...had,
            since: had.since < t.since ? had.since : t.since,
            through: had.through > t.through ? had.through : t.through,
          }
        : { ...t },
    );
  }
  const picked = new Set<string>();
  const add = (t: SlackThreadFetch, cap = p.limit): void => {
    if (picked.size < Math.min(cap, p.limit)) picked.add(threadKeyOf(t));
  };
  const sweptKeys = new Set(p.swept.map(threadKeyOf));
  const sweptShare = Math.min(sweptKeys.size, Math.floor(p.limit / 2));
  // Refused threads another list does not already bring.
  const unreadKeys = new Set(p.unread.map(threadKeyOf));
  const refusedOnly = refused.filter((t) => !sweptKeys.has(threadKeyOf(t)) && !unreadKeys.has(threadKeyOf(t)));
  const refusedShare = Math.min(new Set(refusedOnly.map(threadKeyOf)).size, Math.floor(p.limit / 4));
  for (const t of p.unread) add(t, p.limit - sweptShare - refusedShare);
  const groups = new Map<string, SlackThreadFetch[]>();
  for (const t of p.swept) {
    const g = groups.get(t.conversationId);
    if (g) g.push(t);
    else groups.set(t.conversationId, [t]);
  }
  for (const group of groups.values()) {
    const missing = new Set(group.map(threadKeyOf).filter((k) => !picked.has(k)));
    if (picked.size + missing.size <= p.limit) for (const k of missing) picked.add(k);
  }
  let sweptPicked = [...sweptKeys].filter((k) => picked.has(k)).length;
  for (const t of p.swept) {
    if (sweptPicked >= sweptShare || picked.size >= p.limit) break;
    const key = threadKeyOf(t);
    if (!picked.has(key)) {
      picked.add(key);
      sweptPicked++;
    }
  }
  let refusedPicked = 0;
  for (const t of refusedOnly) {
    if (refusedPicked >= refusedShare || picked.size >= p.limit) break;
    const key = threadKeyOf(t);
    if (!picked.has(key)) {
      picked.add(key);
      refusedPicked++;
    }
  }
  // Refused-only threads keep to their share; the rest of the budget goes to the other lists.
  for (const t of [...p.unread, ...p.followed, ...p.swept]) add(t);
  return [...merged].filter(([k]) => picked.has(k)).map(([, t]) => t);
}

/** The helper read these threads through `through`: they are read again only past it, and whatever Slack refused before is over. */
export function markSlackThreadsFetched(
  db: Db,
  accountId: string,
  threads: ReadonlyArray<{ conversationId: string; threadTs: string; through: string }>,
): void {
  const upsert = stmt(
    db,
    `INSERT INTO slack_threads(account_id,conversation_id,thread_ts,fetched_through) VALUES(?,?,?,?)
    ON CONFLICT(account_id,conversation_id,thread_ts) DO UPDATE SET
      fetched_through=CASE WHEN slack_threads.fetched_through IS NULL OR excluded.fetched_through>slack_threads.fetched_through THEN excluded.fetched_through ELSE slack_threads.fetched_through END,
      failed_at=NULL,failure_code=NULL,failure_count=NULL`,
  );
  db.transaction(() => {
    for (const t of threads) upsert.run(accountId, t.conversationId, t.threadTs, t.through);
  })();
}

/**
 * Slack refused these threads' replies (`thread_error`, migration 061): one
 * more refusal in a row each, from now. Nothing else of the thread moves: a
 * followed thread keeps its `latest_reply` and `fetched_through`, so it is
 * read again once its backoff passes (`slackThreadRefusals`). Returns each
 * thread's refusals in a row, by `conversation\0thread_ts`.
 */
export function markSlackThreadsRefused(
  db: Db,
  accountId: string,
  threads: ReadonlyArray<{ conversationId: string; threadTs: string; code: string }>,
  now: number,
): Map<string, number> {
  const upsert = stmt(
    db,
    `INSERT INTO slack_threads(account_id,conversation_id,thread_ts,failed_at,failure_code,failure_count) VALUES(?,?,?,?,?,1)
    ON CONFLICT(account_id,conversation_id,thread_ts) DO UPDATE SET failed_at=excluded.failed_at,failure_code=excluded.failure_code,
      failure_count=coalesce(slack_threads.failure_count,0)+1
    RETURNING failure_count`,
  );
  const counts = new Map<string, number>();
  db.transaction(() => {
    for (const t of threads)
      counts.set(
        threadKeyOf(t),
        (upsert.get(accountId, t.conversationId, t.threadTs, now, t.code) as { failure_count: number }).failure_count,
      );
  })();
  return counts;
}

/**
 * The threads Slack refused, by `conversation\0thread_ts`: how many times in a
 * row, and whether one is still waiting out its backoff at `now` (a check
 * reads it again only after; `slackRefusalBackoffMs`).
 */
export function slackThreadRefusals(
  db: Db,
  accountId: string,
  now: number,
): Map<string, { count: number; waiting: boolean }> {
  const rows = stmt(
    db,
    `SELECT conversation_id,thread_ts,coalesce(failure_count,1) count,NOT ${slackRefusalOverSql('t')} waiting
    FROM slack_threads t WHERE account_id=? AND failed_at IS NOT NULL`,
  ).all(now, accountId) as Array<{ conversation_id: string; thread_ts: string; count: number; waiting: number }>;
  return new Map(
    rows.map((r) => [
      threadKeyOf({ conversationId: r.conversation_id, threadTs: r.thread_ts }),
      { count: r.count, waiting: r.waiting === 1 },
    ]),
  );
}

/**
 * The threads Slack refused whose backoff is over, in selected conversations
 * that are not themselves waiting out a refusal: each row carries its own
 * retry, independent of the followed-threads view and of the sweep, so a
 * swept thread whose conversation's sweep mark moved past it (refused
 * SLACK_REFUSED_SET_ASIDE times in a row) is still read once Slack allows it.
 * Each is read from the newest reply a successful read covered
 * (`fetched_through`), else from its parent, never before `lower`: not from
 * the newest message held, since a walk can store a thread's broadcast
 * replies (thread_ts = parent) without its other replies having been read.
 * Read through its followed `latest_reply` when it has one; a read that
 * succeeds clears the refusal (`markSlackThreadsFetched`). Oldest refusal
 * first, at most `limit`.
 */
export function slackRefusedThreadsToRetry(
  db: Db,
  accountId: string,
  lower: string,
  now: number,
  limit: number,
): SlackThreadFetch[] {
  const rows = stmt(
    db,
    `SELECT t.conversation_id, t.thread_ts, t.latest_reply, t.fetched_through held
    FROM slack_threads t JOIN slack_conversations c ON c.account_id=t.account_id AND c.conversation_id=t.conversation_id
    WHERE t.account_id=? AND t.failed_at IS NOT NULL AND ${slackRefusalOverSql('t')} AND c.selected=1 AND c.unavailable_at IS NULL AND ${slackRefusalOverSql('c')}
    ORDER BY t.failed_at, t.conversation_id, t.thread_ts LIMIT ?`,
  ).all(accountId, now, now, Number.isFinite(limit) ? limit : -1) as Array<{
    conversation_id: string;
    thread_ts: string;
    latest_reply: string | null;
    held: string | null;
  }>;
  return rows.map((r) => {
    const since = later(later(r.held, r.thread_ts), lower)!;
    return { conversationId: r.conversation_id, threadTs: r.thread_ts, since, through: later(r.latest_reply, since)! };
  });
}

// ─── the sweep ─────────────────────────────────────────────────────────────

export interface SlackSweepPlan {
  conversationId: string;
  afterTs: string;
}

/**
 * The selected conversations this check sweeps, longest unswept first: each at
 * most every SLACK_SWEEP_EVERY_MS. One Slack refused to scope (`unsupported`)
 * waits until the catalog is read again; an error is retried at the next
 * round. A first sweep searches the last 48 hours.
 */
export function slackConversationsToSweep(db: Db, accountId: string, now: number, max: number): SlackSweepPlan[] {
  const rows = stmt(
    db,
    `SELECT c.conversation_id, c.swept_through FROM slack_conversations c JOIN slack_accounts a ON a.account_id=c.account_id
    WHERE c.account_id=? AND c.selected=1 AND c.unavailable_at IS NULL AND (c.swept_at IS NULL OR c.swept_at<=?)
      AND NOT (coalesce(c.sweep_status,'')='unsupported' AND c.swept_at>=coalesce(a.catalog_read_at,0))
    ORDER BY c.swept_at IS NOT NULL, c.swept_at, c.conversation_id LIMIT ?`,
  ).all(accountId, now - SLACK_SWEEP_EVERY_MS, max) as Array<{ conversation_id: string; swept_through: string | null }>;
  return rows.map((r) => ({
    conversationId: r.conversation_id,
    afterTs: r.swept_through ?? tsOf(now - SLACK_SWEEP_FIRST_SPAN_MS),
  }));
}

export interface SlackSweepOutcome {
  conversationId: string;
  status: 'ok' | 'unsupported' | 'error';
  newestHit: string | null;
}

/**
 * Record a round of sweeps. A conversation swept `ok` next searches after its
 * newest hit or, when that is older, a little before this sweep (search's
 * index lags); an unsupported or failed one keeps its point.
 */
export function applySlackSweep(
  db: Db,
  accountId: string,
  plans: readonly SlackSweepPlan[],
  outcomes: readonly SlackSweepOutcome[],
  now: number,
): void {
  const update = stmt(
    db,
    'UPDATE slack_conversations SET swept_at=?,sweep_status=?,swept_through=? WHERE account_id=? AND conversation_id=?',
  );
  const byId = new Map(outcomes.map((o) => [o.conversationId, o]));
  db.transaction(() => {
    for (const p of plans) {
      // A conversation the helper reported nothing for failed with the round.
      const o = byId.get(p.conversationId) ?? {
        conversationId: p.conversationId,
        status: 'error' as const,
        newestHit: null,
      };
      const through =
        o.status === 'ok' ? later(later(p.afterTs, o.newestHit), tsOf(now - SLACK_SWEEP_LAG_MS))! : p.afterTs;
      update.run(now, o.status, through, accountId, p.conversationId);
    }
  }).immediate();
}

/**
 * A sweep round whose conversations' marks wait on threads Slack refused
 * (fewer than SLACK_REFUSED_SET_ASIDE times in a row): each is recorded as
 * swept now, keeping the point this sweep searched from (`swept_through`
 * unchanged; a first sweep's 48-hour start is kept, so the refused reply
 * never slides out of it), so it is not due again before
 * SLACK_SWEEP_EVERY_MS. Without the stamp it would stay the longest unswept,
 * be searched again at every 30-second check while its threads wait out their
 * backoff (an hour or more), and take the sweep's slots from every other
 * conversation. The next sweep, from the unmoved point, finds the refused
 * replies again.
 */
export function holdSlackSweep(
  db: Db,
  accountId: string,
  plans: readonly SlackSweepPlan[],
  outcomes: readonly SlackSweepOutcome[],
  now: number,
): void {
  const update = stmt(
    db,
    'UPDATE slack_conversations SET swept_at=?,sweep_status=?,swept_through=? WHERE account_id=? AND conversation_id=?',
  );
  const byId = new Map(outcomes.map((o) => [o.conversationId, o]));
  db.transaction(() => {
    for (const p of plans)
      update.run(now, byId.get(p.conversationId)?.status ?? 'error', p.afterTs, accountId, p.conversationId);
  }).immediate();
}

/**
 * The threads to read for replies a sweep found that Brief does not hold: the
 * reply is not imported and its thread was not already read through it. Each
 * thread is read from its oldest such reply, never before `lower`.
 */
export function sweptThreadsToFetch(
  db: Db,
  accountId: string,
  hits: ReadonlyArray<{ conversationId: string; replyTs: string; threadTs: string }>,
  lower: string,
  limit: number,
): SlackThreadFetch[] {
  const held = stmt(db, 'SELECT 1 FROM slack_messages WHERE account_id=? AND conversation_id=? AND ts=?');
  const fetched = stmt(
    db,
    'SELECT fetched_through FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?',
  );
  const threads = new Map<string, SlackThreadFetch>();
  for (const h of hits) {
    if (h.replyTs < lower || held.get(accountId, h.conversationId, h.replyTs)) continue;
    const through =
      (fetched.get(accountId, h.conversationId, h.threadTs) as { fetched_through: string | null } | undefined)
        ?.fetched_through ?? null;
    if (through !== null && through >= h.replyTs) continue;
    const key = `${h.conversationId}\u0000${h.threadTs}`;
    const t = threads.get(key);
    if (!t)
      threads.set(key, {
        conversationId: h.conversationId,
        threadTs: h.threadTs,
        since: h.replyTs,
        through: h.replyTs,
      });
    else {
      if (h.replyTs < t.since) t.since = h.replyTs;
      if (h.replyTs > t.through) t.through = h.replyTs;
    }
  }
  return [...threads.values()].slice(0, limit);
}
