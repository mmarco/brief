/**
 * The per-conversation streams of the Teams history read (import-full-teams-history, design decision 3). Each selected
 * conversation has 1 stream, `history:<conversation id>`, and 1 checkpoint in `teams_checkpoints`. The checkpoint is a
 * small versioned JSON cursor: the older-page link that Teams returned (`_metadata.backwardLink`), the oldest saved
 * message time and `done`. The link holds a page position and no credential; the client guards it again before it
 * requests it. The module is part of the source contract, so the Teams history worker and the Teams source state in
 * `src/db/teams` share the completeness rule and neither imports the other.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

const PREFIX = 'history:';

/** The stream of 1 conversation. */
export function historyStream(conversation: string): string {
  return PREFIX + conversation;
}

/** The conversation of a history stream, or null for any other stream. */
export function streamConversation(stream: string): string | null {
  return stream.startsWith(PREFIX) && stream.length > PREFIX.length ? stream.slice(PREFIX.length) : null;
}

const time = z.number().int().nonnegative().safe();

/** Why a conversation stopped for a run: a `TeamsHistoryStopError` reason of the client, or an access-denied answer. */
export const HISTORY_STOP_REASONS = [
  'guard',
  'link',
  'status',
  'shape',
  'throttled',
  'timeout',
  'access-denied',
] as const;
export type HistoryStopReason = (typeof HISTORY_STOP_REASONS)[number];

const scopeKey = z.string().regex(/^[0-9a-f]{64}$/);

/** A stop of 1 conversation (design decision 9): the reason, the time, the consecutive stops, the retry time, the scope. */
const stopSchema = z
  .object({
    reason: z.enum(HISTORY_STOP_REASONS),
    at: time,
    attempts: z.number().int().positive().safe(),
    retryAt: time,
    scope: scopeKey,
  })
  .strict();

const cursorSchema = z
  .object({
    v: z.literal(1),
    /** The older-page link of the last saved page; absent before the first page and after the last one. */
    link: z.string().min(1).max(8192).optional(),
    /** The oldest saved message time of the conversation, in milliseconds. */
    oldest: time.optional(),
    /**
     * `window`: a page reached the window start `start`. `origin`: an answer had no older-page link, so no older message
     * exists. Absent: the read continues from `link`.
     */
    done: z.enum(['window', 'origin']).optional(),
    start: time.optional(),
    /** The last stop of the conversation, until a page is read after its retry time. */
    stop: stopSchema.optional(),
  })
  .strict()
  .refine((c) => (c.done === 'window') === (c.start !== undefined));

export type HistoryCursor = z.infer<typeof cursorSchema>;

/** The cursor of a saved checkpoint, or null before the first page. Throws `teams-history-cursor` for another form. */
export function parseHistoryCursor(text: string | null): HistoryCursor | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('teams-history-cursor');
  }
  const parsed = cursorSchema.safeParse(value);
  if (!parsed.success) throw new Error('teams-history-cursor');
  return parsed.data;
}

/** The checkpoint text of `cursor`, with a fixed key order, so that the same cursor always gives the same text. */
export function serializeHistoryCursor(cursor: HistoryCursor): string {
  const c = cursorSchema.parse(cursor);
  return JSON.stringify({
    v: c.v,
    ...(c.link !== undefined ? { link: c.link } : {}),
    ...(c.oldest !== undefined ? { oldest: c.oldest } : {}),
    ...(c.done !== undefined ? { done: c.done } : {}),
    ...(c.start !== undefined ? { start: c.start } : {}),
    ...(c.stop !== undefined
      ? {
          stop: {
            reason: c.stop.reason,
            at: c.stop.at,
            attempts: c.stop.attempts,
            retryAt: c.stop.retryAt,
            scope: c.stop.scope,
          },
        }
      : {}),
  });
}

/**
 * True when the conversation is complete for the window that starts at `windowStart` (milliseconds): Teams reported no
 * older message, or a page reached a window start at or before `windowStart`. A stopped conversation is not complete.
 * A longer window reopens a conversation that stopped at a later start, and the read continues from its saved link.
 */
export function historyComplete(cursor: HistoryCursor | null, windowStart: number): boolean {
  if (!cursor || cursor.stop) return false;
  if (cursor.done === 'origin') return true;
  return cursor.done === 'window' && cursor.start !== undefined && cursor.start <= windowStart;
}

/** 1 selected conversation as the store holds it: its saved catalog row's access and its checkpoint. */
export interface HistorySelected {
  id: string;
  accessible: boolean;
  cursor: HistoryCursor | null;
}

/**
 * The selection rule of the history read, shared by the worker and the Teams source state (design decision 6): a
 * conversation counts when it is selected, saved and accessible. A conversation whose access is gone counts nowhere: no
 * read can complete it, so it is not eligible, it does not keep the run partial and it causes no cold clear. The
 * caller passes the saved rows of the selection; a selected id with no saved row cannot exist, because the selection
 * refers to the saved conversation (`teams_import_choices`, migration 127).
 */
export function historyCounted<T extends { accessible: boolean }>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.accessible);
}

/** The counted conversations, the complete ones, and whether every counted conversation is complete. */
export function historyCoverage(
  rows: readonly HistorySelected[],
  windowStart: number,
): { selectedCount: number; completeCount: number; complete: boolean } {
  const counted = historyCounted(rows);
  const completeCount = counted.filter((row) => historyComplete(row.cursor, windowStart)).length;
  return { selectedCount: counted.length, completeCount, complete: completeCount === counted.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Bounds of the cold clear (design decision 9)

/** The wait after the first stop or the first pass with no progress. */
export const RETRY_BASE_MS = 3_600_000;
/** The longest wait. */
export const RETRY_CAP_MS = 86_400_000;

/** The wait after `attempts` consecutive stops: 1 h, doubled each time, at most 24 h. */
export function retryDelay(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return n > 6 ? RETRY_CAP_MS : Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (n - 1));
}

/**
 * The scope key of a run: a SHA-256 of the window days and the sorted selection. A change of either is the user's own
 * action: a stop or a pass state of another scope does not block, and the attempts count from 1 again.
 */
export function historyScope(windowDays: number, selected: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([windowDays, [...new Set(selected)].sort()]))
    .digest('hex');
}

/**
 * `cursor` with a stop at `at` for `reason`. The saved position stays; the attempts continue within the same scope. A
 * stop changes no link and a committed page removes the stop, so consecutive stops are on the same saved link. A
 * second `status` stop in a row drops that link: the next read starts at the newest page, and the pages that are saved
 * already change nothing.
 */
export function stoppedCursor(
  cursor: HistoryCursor | null,
  reason: HistoryStopReason,
  at: number,
  scope: string,
): HistoryCursor {
  const last = cursor?.stop?.scope === scope ? cursor.stop : undefined;
  const attempts = last ? last.attempts + 1 : 1;
  const stop = { reason, at, attempts, retryAt: at + retryDelay(attempts), scope };
  const { link, ...rest } = cursor ?? { v: 1 as const };
  const drop = reason === 'status' && last?.reason === 'status';
  return { ...rest, ...(link !== undefined && !drop ? { link } : {}), stop };
}

/** True when the conversation's stop still blocks it: same scope, and `now` before the retry time. */
export function stopBlocks(cursor: HistoryCursor | null, now: number, scope: string): boolean {
  return !!cursor?.stop && cursor.stop.scope === scope && now < cursor.stop.retryAt;
}

/** The state of the last history pass of an account: the `history-pass` row of `teams_checkpoints`. */
const passSchema = z
  .object({
    v: z.literal(1),
    /** The consecutive passes with no progress; 0 after a pass with progress. */
    attempts: z.number().int().nonnegative().safe(),
    at: time,
    retryAt: time,
    scope: scopeKey,
  })
  .strict();

export type HistoryPass = z.infer<typeof passSchema>;

/** The saved pass state, or null when there is none or its form is unknown (then no pass is blocked). */
export function parseHistoryPass(text: string | null): HistoryPass | null {
  if (text === null) return null;
  try {
    const parsed = passSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function serializeHistoryPass(pass: HistoryPass): string {
  const p = passSchema.parse(pass);
  return JSON.stringify({ v: p.v, attempts: p.attempts, at: p.at, retryAt: p.retryAt, scope: p.scope });
}

/** The pass state after a pass that ended at `at`, with or without progress. */
export function passAfter(previous: HistoryPass | null, progress: boolean, at: number, scope: string): HistoryPass {
  if (progress) return { v: 1, attempts: 0, at, retryAt: at, scope };
  const attempts = previous && previous.scope === scope ? previous.attempts + 1 : 1;
  return { v: 1, attempts, at, retryAt: at + retryDelay(attempts), scope };
}

/** True when the last pass made no progress, has the same scope, and `now` is before its retry time. */
export function passBlocks(pass: HistoryPass | null, now: number, scope: string): boolean {
  return !!pass && pass.attempts > 0 && pass.scope === scope && now < pass.retryAt;
}
