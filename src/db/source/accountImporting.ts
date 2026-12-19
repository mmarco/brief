/**
 * Whether a source account's first import (or a Reimport or window extension,
 * which reset it) has not finished: the durable fact Settings' import entry
 * opens on (show-import-progress D2, D8). Each source keeps it in its own
 * state row, the same one its Content inspection reads for `phase`; this is
 * one primary-key lookup per account, so main can ask it at every dispatch.
 * A routine check of a caught-up account reads false.
 */
import type { Db } from '../index';
import type { SourceKind } from '../../source/kinds';
import { sourceCheckpoint } from './sourceSync';
import {
  APPLE_CALENDAR_STREAM,
  GOOGLE_CALENDAR_STREAM,
  parseAppleCalendarCheckpoint,
  parseGoogleCalendarCheckpoint,
} from '../../source/checkpoints';
import { appleCalendarAccountState } from '../apple/appleCalendarAccounts';
import { obsidianAccountState } from '../obsidian/obsidian';
import { whatsappAccountCoverage } from '../whatsapp/whatsappAccounts';
import { slackAccount } from '../slack/slackAccounts';
import { slackConversationsImporting } from '../slack/slackConversations';

/** A cutover phase that is still walking: importing, or an import that stopped and Brief retries. */
function walking(db: Db, sql: string, accountId: string): boolean {
  const row = db.prepare(sql).get(accountId) as { phase: string } | undefined;
  return row === undefined || row.phase === 'importing' || row.phase === 'error';
}

export function accountImporting(db: Db, source: SourceKind, accountId: string): boolean {
  switch (source) {
    case 'gmail':
      return walking(db, 'SELECT phase FROM gmail_cutover_state WHERE account_id=?', accountId);
    case 'apple-mail':
      return walking(db, 'SELECT phase FROM apple_mail_cutover_state WHERE account_id=?', accountId);
    case 'apple-notes':
      return walking(db, 'SELECT phase FROM apple_notes_cutover_state WHERE account_id=?', accountId);
    case 'imessage':
      return walking(db, 'SELECT phase FROM imessage_cutover_state WHERE account_id=?', accountId);
    case 'outlook-mail':
      return walking(db, 'SELECT phase FROM outlook_mail_account_state WHERE account_id=?', accountId);
    case 'apple-contacts':
      return walking(db, 'SELECT cutover_phase phase FROM apple_contacts_account_state WHERE account_id=?', accountId);
    case 'google-contacts':
    case 'google-drive': {
      const table = source === 'google-drive' ? 'google_drive_account_state' : 'google_contacts_account_state';
      const row = db.prepare(`SELECT last_success_at FROM ${table} WHERE account_id=?`).get(accountId) as
        { last_success_at: number | null } | undefined;
      return !row?.last_success_at;
    }
    case 'google-calendar': {
      const cp = parseGoogleCalendarCheckpoint(sourceCheckpoint(db, accountId, GOOGLE_CALENDAR_STREAM));
      return cp === null || cp.walkCompletedAt === null;
    }
    case 'apple-calendar': {
      const cp = parseAppleCalendarCheckpoint(sourceCheckpoint(db, accountId, APPLE_CALENDAR_STREAM));
      return (
        cp === null || appleCalendarAccountState(db, accountId).first_walk_complete !== 1 || cp.sliceStart < cp.upper
      );
    }
    case 'obsidian':
      return !obsidianAccountState(db, accountId)?.last_walk_at;
    case 'whatsapp':
      return !whatsappAccountCoverage(db, accountId)?.walk_completed_at;
    case 'slack': {
      const row = slackAccount(db, accountId);
      return !row?.first_import_done_at || slackConversationsImporting(db, accountId) > 0;
    }
    case 'teams':
      return (
        db.prepare('SELECT phase FROM teams_account_state WHERE account_id=?').pluck().get(accountId) === 'importing'
      );
  }
}
