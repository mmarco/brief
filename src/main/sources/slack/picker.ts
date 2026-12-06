import type { ConnectorState } from '../../../shared/web/types.js';
import { type SlackPicker, type SlackPickerReadState } from '../../../shared/web/slack.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { setSlackWindow, slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { setSlackSelection, slackPickerRows, slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import { setSlackAccountWindow } from '../../../connectors/slack/config.js';
import { SourceContractError } from '../../../source/contract.js';
import { connectorStateDir } from '../../env.js';
import { SLACK_CATALOG_MAX_AGE_MS } from '../../slackSourceDriver.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import type { SlackRuntime } from './runtime.js';
import { slot } from './runtime.js';
/**
 * The picker's suggestion search runs only while the picker needs it (D119):
 * when it is opened with suggestions older than this, or on Check again, and
 * never more often than the minimum interval per workspace (the helper paces
 * its own searches at 10 a minute inside a run).
 */
export const SLACK_SUGGEST_MAX_AGE_MS = 6 * 60 * 60_000;
export const SLACK_SUGGEST_MIN_INTERVAL_MS = 60_000;
/**
 * The catalog (client.userBoot) is read at sign-in and then at most every 6
 * hours (D119). After a failed read, Try again may read it again once this
 * long has passed since the last attempt, the same minute as suggestions, and
 * never within 6 hours of a successful read.
 */
export const SLACK_CATALOG_RETRY_MS = 60_000;

export function createSlackPicker(r: SlackRuntime, startImport: (account: SlackSourceAccount) => void) {
  const { ctx, runs, pickerReads, catalogStarted, suggestStarted, unreadable, now, db, account, spec, settle } = r;
  /** Whether the picker may ask Slack anything for this workspace now: enabled, signed in, not paused. */
  function pickerCanRead(accountId: string): boolean {
    const d = db();
    const row = slackAccount(d, accountId);
    return (
      !!row &&
      !row.session_lost_at &&
      !unreadable.has(accountId) &&
      !(row.paused_until && row.paused_until > now()) &&
      getSourceConnection(d, accountId).enabled === 1
    );
  }

  /** The picker's catalog or suggestion read, in the background through the worker; the picker polls its state. */
  function startPickerRead(accountId: string, step: 'catalog' | 'suggest'): void {
    const key = `${slot(accountId)}:picker`;
    if (runs.running(key)) return;
    (step === 'suggest' ? suggestStarted : catalogStarted).set(accountId, now());
    // A catalog read searches suggestions too.
    if (step === 'catalog') suggestStarted.set(accountId, now());
    const abort = new AbortController();
    runs.hold(key, abort);
    pickerReads.set(accountId, step);
    const run = (async (): Promise<void> => {
      try {
        const s = await spec(account(accountId), step);
        if (s) await ctx.backfill(s, abort.signal, 'manual');
      } catch (e) {
        // Recorded by the driver (catalog_failed_at, suggest_failed_at); the picker says so.
        console.warn(`[slack] picker ${step} read failed:`, describeSyncError(e));
      } finally {
        pickerReads.delete(accountId);
        runs.drop(key, abort);
        ctx.statusChanged?.();
      }
    })();
    void runs.track(key, run); // track returns run itself, which catches its failures
  }

  /** The channel picker for one workspace: its catalog, the suggestion ranking and whether each could be read. */
  function picker(accountId: string, includeRows = true): SlackPicker {
    const d = db();
    const row = slackAccount(d, accountId);
    const at = now();
    // Opened with suggestions missing or old: search again, at most once a minute (D119).
    const stale =
      !!row &&
      row.catalog_read_at !== null &&
      (row.suggest_read_at === null || at - row.suggest_read_at > SLACK_SUGGEST_MAX_AGE_MS);
    if (stale && !pickerReads.has(accountId) && pickerCanRead(accountId) && suggestDue(accountId))
      startPickerRead(accountId, 'suggest');
    const reading = pickerReads.get(accountId);
    const catalog: SlackPickerReadState =
      reading === 'catalog' ? 'loading' : row?.catalog_read_at ? 'ready' : 'unavailable';
    const suggestions: SlackPickerReadState = reading
      ? 'loading'
      : row?.suggest_read_at && !row.suggest_failed_at
        ? 'ready'
        : 'unavailable';
    return {
      rows: includeRows ? slackPickerRows(d, accountId, at) : [],
      windowDays: row?.window_days ?? 0,
      catalog: { state: catalog, readAt: row?.catalog_read_at ?? null, failedAt: row?.catalog_failed_at ?? null },
      suggestions: { state: suggestions, readAt: row?.suggest_read_at ?? null },
    };
  }

  /**
   * The picker's retry (D119): read the catalog again when it was never read,
   * its last read failed or it is older than 6 hours; search suggestions again
   * at most once a minute. Returns the picker, its states loading while the
   * read runs.
   */
  function refreshPicker(accountId: string, part: 'catalog' | 'suggestions'): SlackPicker {
    const row = slackAccount(db(), accountId);
    if (row && !pickerReads.has(accountId) && pickerCanRead(accountId)) {
      if (part === 'catalog') {
        if (catalogDue(accountId)) startPickerRead(accountId, 'catalog');
      } else if (row.catalog_read_at && suggestDue(accountId)) startPickerRead(accountId, 'suggest');
    }
    return picker(accountId);
  }

  /**
   * When a workspace's last picker read began: this process's own record, else
   * what the database kept (a failure's time, or the last successful read), so
   * pacing holds across a restart too.
   */
  function lastAttempt(accountId: string, what: 'catalog' | 'suggest'): number {
    const row = slackAccount(db(), accountId);
    const kept =
      what === 'catalog'
        ? [row?.catalog_failed_at, row?.catalog_read_at]
        : [row?.suggest_failed_at, row?.suggest_read_at];
    return Math.max(
      -Infinity,
      (what === 'catalog' ? catalogStarted : suggestStarted).get(accountId) ?? -Infinity,
      ...kept.map((t) => t ?? -Infinity),
    );
  }
  /** A catalog read may run: never within 6 hours of a successful one, and at most once a minute after a failure (D119). */
  function catalogDue(accountId: string): boolean {
    const row = slackAccount(db(), accountId);
    if (row?.catalog_read_at && now() - row.catalog_read_at < SLACK_CATALOG_MAX_AGE_MS) return false;
    return now() - lastAttempt(accountId, 'catalog') >= SLACK_CATALOG_RETRY_MS;
  }
  /** A suggestion search may run: at most once a minute per workspace, however it was started (D119). */
  function suggestDue(accountId: string): boolean {
    return now() - lastAttempt(accountId, 'suggest') >= SLACK_SUGGEST_MIN_INTERVAL_MS;
  }

  /** Save the picker: the selection, then the first (or next) check. Refused until the catalog has been read once. */
  function setSelection(
    accountId: string,
    choices: ReadonlyArray<{ conversationId: string; selected: boolean }>,
  ): ConnectorState {
    const d = db();
    // An unread catalog is not an empty workspace: confirming it would import nothing and claim a choice.
    if (!slackAccount(d, accountId)?.catalog_read_at) throw new SourceContractError('slack-catalog-unavailable');
    setSlackSelection(d, accountId, choices, now());
    if (getSourceConnection(d, accountId).enabled) startImport(account(accountId));
    return settle();
  }

  /** Change the import window (Settings); a wider one walks every conversation back again. */
  function setWindow(accountId: string, days: number): ConnectorState {
    const d = db();
    setSlackWindow(d, accountId, days, now());
    setSlackAccountWindow(connectorStateDir(), getSourceAccount(d, accountId).account_key, days);
    if (getSourceConnection(d, accountId).enabled && slackSelectionConfirmed(d, accountId))
      startImport(account(accountId));
    return settle();
  }
  return { picker, refreshPicker, setSelection, setWindow };
}
