import { slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { pendingSlackEmoji } from '../../../db/slack/slackEmoji.js';
import { SLACK_EMOJI_MAX_AGE_MS } from '../../slackSourceDriver.js';
import { safeSyncError } from '../../sourceSyncErrors.js';
import type { SlackRuntime } from './runtime.js';
import { emojiSlot } from './runtime.js';

/** The most runs of one drain (10 to 50 names each): far above a large workspace's emoji count. */
const MAX_BATCHES = 5000;
/** Between batches, so image request starts stay at most 120 a minute across runs too. */
const BATCH_GAP_MS = 500;

/**
 * The custom emoji runs of a workspace (add-slack-custom-emoji-images D5), on their own run slot and lane: the list
 * read when it is due, then image batches while one saves or refuses something. Started after each check and at
 * boot; a second start joins the running one. A drain ends quietly when nothing is due, when the workspace is in a
 * rate pause, or when no try reached the image host: the next check starts it again. A run that gave way to other
 * work is followed by the next run. A failure is one log line with a code. It never changes the workspace's status.
 */
export function createSlackEmoji(r: SlackRuntime) {
  const { ctx, runs, now, account, spec } = r;
  function startEmoji(a: SlackSourceAccount): void {
    const key = emojiSlot(a.id);
    if (runs.running(key)) return;
    const d = ctx.db;
    const row = d ? slackAccount(d, a.id) : undefined;
    if (!d || !row || row.session_lost_at || row.catalog_read_at === null) return;
    if (row.paused_until && row.paused_until > now()) return;
    const listDue = row.emoji_checked_at === null || now() - row.emoji_checked_at >= SLACK_EMOJI_MAX_AGE_MS;
    // The cheap check first: most checks find the list fresh and nothing to download, and start no run.
    if (!listDue && pendingSlackEmoji(d, a.id, new Set(), now(), 1).length === 0) return;
    const abort = new AbortController();
    runs.hold(key, abort);
    const run = (async (): Promise<void> => {
      try {
        type EmojiResult = { emojiPending?: boolean; emojiMoved?: boolean; yielded?: boolean; pausedUntil?: number };
        let pending = !listDue;
        if (listDue) {
          const s = await spec(account(a.id), 'emoji');
          if (!s) return;
          pending = ((await ctx.backfill(s, abort.signal, 'boot')) as EmojiResult).emojiPending === true;
        }
        for (let batch = 0; pending && batch < MAX_BATCHES && !abort.signal.aborted; batch++) {
          const s = await spec(account(a.id), 'emoji-files');
          if (!s) return;
          const result = (await ctx.backfill(s, abort.signal, 'boot')) as EmojiResult;
          if (!result.emojiPending || result.pausedUntil) return;
          // A run that gave way to other work is followed by the next one, which waits behind that work in the
          // worker (interleave-slack-emoji-downloads D2). A run that reached no image ends the drain.
          if (!result.emojiMoved && !result.yielded) return;
          await new Promise<void>((resolve) => setTimeout(resolve, BATCH_GAP_MS));
        }
      } catch (e) {
        if (!abort.signal.aborted) console.warn(`[slack-emoji] ${safeSyncError(e).code}`);
      } finally {
        runs.drop(key, abort);
      }
    })();
    void runs.track(key, run);
  }
  return { startEmoji };
}
