/**
 * The oldest record date an account holds inside its import window, for
 * Settings' folded line ("back to Oct 28, 2025", show-import-progress D4).
 * Restricted to dates at or after the window start, so one old record (a
 * recurring event created years ago, an old message carried in a thread) never
 * claims coverage the window does not have. One bounded MIN() per account over
 * each source's indexed (account_id, timestamp) column; the window start is
 * the one the source itself keeps durably.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { SourceKind } from '../../source/kinds';
import { sourceCheckpoint } from './sourceSync';
import {
  APPLE_CALENDAR_STREAM,
  GOOGLE_CALENDAR_STREAM,
  parseAppleCalendarCheckpoint,
  parseGoogleCalendarCheckpoint,
} from '../../source/checkpoints';

type WindowSource =
  'gmail' | 'apple-mail' | 'outlook-mail' | 'imessage' | 'whatsapp' | 'slack' | 'google-calendar' | 'apple-calendar';

/** The mail tables index `coalesce(timestamp,…)`; the query names the same expression so it seeks that index. */
const NULL_TIME = '-8640000000000001';
const coalesced = (table: string): string =>
  `SELECT min(coalesce(timestamp,${NULL_TIME})) oldest FROM ${table} WHERE account_id=? AND coalesce(timestamp,${NULL_TIME})>=?`;
const plain = (table: string): string =>
  `SELECT min(timestamp) oldest FROM ${table} WHERE account_id=? AND timestamp>=?`;

/** Each windowed source's query: parameters are the account id and the window start (epoch ms). */
export const OLDEST_IN_WINDOW_SQL: Record<WindowSource, string> = {
  gmail: coalesced('gmail_messages'),
  'apple-mail': coalesced('apple_mail_messages'),
  'outlook-mail': coalesced('outlook_mail_messages'),
  imessage: plain('imessage_messages'),
  whatsapp: plain('whatsapp_messages'),
  slack: plain('slack_messages'),
  'google-calendar': plain('google_calendar_events'),
  'apple-calendar': plain('apple_calendar_events'),
};

function lowerBound(db: Db, sql: string, accountId: string): number | undefined {
  const row = stmt(db, sql).get(accountId) as { lower: number | null } | undefined;
  return row?.lower ?? undefined;
}

/** The window start the source keeps for the account, or undefined before its first import set one. */
function windowStart(db: Db, source: WindowSource, accountId: string): number | undefined {
  switch (source) {
    case 'gmail':
      return lowerBound(db, 'SELECT lower_bound lower FROM gmail_cutover_state WHERE account_id=?', accountId);
    case 'apple-mail':
      return lowerBound(db, 'SELECT lower_bound lower FROM apple_mail_cutover_state WHERE account_id=?', accountId);
    case 'outlook-mail':
      return lowerBound(db, 'SELECT lower_bound lower FROM outlook_mail_account_state WHERE account_id=?', accountId);
    case 'imessage':
      return lowerBound(db, 'SELECT lower_bound lower FROM imessage_cutover_state WHERE account_id=?', accountId);
    case 'whatsapp':
      return lowerBound(db, 'SELECT lower_bound lower FROM whatsapp_account_coverage WHERE account_id=?', accountId);
    case 'slack':
      return lowerBound(db, 'SELECT lower_bound lower FROM slack_accounts WHERE account_id=?', accountId);
    case 'google-calendar':
      return parseGoogleCalendarCheckpoint(sourceCheckpoint(db, accountId, GOOGLE_CALENDAR_STREAM))?.lower;
    case 'apple-calendar':
      return parseAppleCalendarCheckpoint(sourceCheckpoint(db, accountId, APPLE_CALENDAR_STREAM))?.lower;
  }
}

const isWindowSource = (source: string): source is WindowSource => source in OLDEST_IN_WINDOW_SQL;

/** Undefined for a source without an import window, before the window is known, or with nothing inside it. */
export function oldestInWindow(db: Db, source: SourceKind | string, accountId: string): number | undefined {
  if (!isWindowSource(source)) return undefined;
  const start = windowStart(db, source, accountId);
  if (start === undefined) return undefined;
  const row = stmt(db, OLDEST_IN_WINDOW_SQL[source]).get(accountId, start) as { oldest: number | null };
  return row.oldest ?? undefined;
}
