/**
 * Gmail message stars through the account's signed-in Gmail page (add-browser-session-sources D6; message-stars
 * "Supported stars sync to the provider with truthful status"). The writer uses Gmail's own star controls, as a person
 * does, and the web app makes the label change itself (real app, 2026-12-06):
 *
 * - The last message of its thread: the star of the thread's row in a Message-ID search list. The thread stays closed.
 *   A removal this way removes every star of the thread, so it is used only when no other message has a star.
 * - Any other message: the star of that exact message (`[data-legacy-message-id]`) in the thread view. A thread view
 *   marks the thread's unread messages as read, so a thread with an unread message is refused (`refused`).
 *
 * The writer then confirms the label state from Gmail's own list of that message. It writes once: a missing
 * confirmation is a failure (`interrupted`), never a second write. Brief's own requests are reads only.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer, PACING } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import type { StarFailure } from '../../../shared/web/messageStars';
import { GmailApiError, GmailRateLimitError } from '../errors';
import { GmailSourceAbsentError } from '../source-client';
import { createGmailAppSession, type GmailAppSession } from './app';
import { openThreadView, pressMessageStar, pressRowStar } from './composeForm';
import { parseSyncListPage } from './shapes';
import { assertGmailWriteCall } from './writer';

const STARRED = 'STARRED';
/** Gmail's hex message ids. */
const MESSAGE_ID = /^[0-9a-f]{1,16}$/;
const CONFIRM_POLL_MS = 1_000;

/** The one message a write targets: Gmail's message id. */
export interface GmailStarTarget {
  nativeMessageId: string;
}

export type GmailStarResult = { ok: true } | { ok: false; failure: StarFailure };

/** The only calls the star path makes itself: the app, the raw message, the list and the detail calls. All read. */
export function assertGmailStarCall(method: string, pathWithQuery: string): void {
  assertGmailWriteCall(method, pathWithQuery);
}

export interface GmailBrowserStarWriterOptions {
  origins: ProviderOriginSet;
  clock: Clock;
  account?: string;
  /** How long the thread view and the confirmation may take. Default 30 s. */
  timeoutMs?: number;
}

/** The Message-ID of a raw message, as its header gives it. */
function messageIdHeaderOf(raw: Buffer): string | null {
  const end = raw.indexOf('\r\n\r\n');
  const head = raw.subarray(0, end < 0 ? Math.min(raw.length, 65_536) : end).toString('latin1');
  return /^Message-ID:[ \t]*(?:\r?\n[ \t]+)?<?([^\s<>"]{1,900})>?[ \t]*$/im.exec(head)?.[1] ?? null;
}

/** The message's thread and labels, from a Message-ID search; null when Gmail does not list it. */
async function factsOf(
  app: GmailAppSession,
  id: string,
): Promise<{
  threadSync: string;
  header: string;
  labels: string[];
  threadUnread: boolean;
  last: boolean;
  othersStarred: boolean;
} | null> {
  let raw: Buffer;
  try {
    raw = await app.raw(id);
  } catch (error) {
    if (error instanceof GmailSourceAbsentError) return null;
    throw error;
  }
  const header = messageIdHeaderOf(raw);
  if (!header) return null;
  const list = parseSyncListPage(await app.search(`in:anywhere rfc822msgid:${header}`, 0, 5));
  for (const thread of list.threads) {
    const found = thread.messages.find((m) => m.id === id);
    if (found) {
      const newest = [...thread.messages].sort((a, b) => Number(b.internalDate) - Number(a.internalDate))[0];
      return {
        threadSync: thread.syncId,
        header,
        labels: found.labelIds,
        threadUnread: thread.messages.some((m) => m.labelIds.includes('UNREAD')),
        last: newest?.id === id,
        othersStarred: thread.messages.some((m) => m.id !== id && m.labelIds.includes(STARRED)),
      };
    }
  }
  return null;
}

export function createGmailBrowserStarWriter(
  page: Page,
  o: GmailBrowserStarWriterOptions,
): { write(target: GmailStarTarget, starred: boolean, signal: AbortSignal): Promise<GmailStarResult> } {
  const timeoutMs = o.timeoutMs ?? 30_000;
  return {
    async write(target, starred, signal) {
      const id = target.nativeMessageId;
      if (!MESSAGE_ID.test(id)) return { ok: false, failure: 'refused' };
      const app = createGmailAppSession(page, {
        origins: o.origins,
        pacer: createPacer({ delayMs: 0, maxBackoffMs: PACING.google.maxBackoffMs, clock: o.clock }),
        signal,
        ...(o.account ? { account: o.account } : {}),
        assertCall: (method, path) => assertGmailStarCall(method, path),
        what: 'star-write',
      });
      let facts: Awaited<ReturnType<typeof factsOf>>;
      try {
        facts = await factsOf(app, id);
      } catch (error) {
        return { ok: false, failure: failureBefore(error) };
      }
      if (!facts) return { ok: false, failure: 'gone' };
      if (facts.labels.includes(STARRED) === starred) return { ok: true };
      const thread = { messageIdHeader: facts.header, threadSync: facts.threadSync };
      // The row's star acts on the thread's last message (and its removal on every star of the thread), without
      // opening the thread. Otherwise the thread view acts on the message itself, but it would mark the thread's
      // unread messages as read: a thread with an unread message is refused.
      const byRow = facts.last && (starred || !facts.othersStarred);
      if (!byRow && facts.threadUnread) return { ok: false, failure: 'refused' };
      try {
        // The page must show the account's own identity immediately before the press (review 14.1, finding 2).
        await app.assertAccount();
        if (byRow) await pressRowStar(page, thread, starred, timeoutMs, signal);
        else {
          await openThreadView(page, thread, timeoutMs, signal);
          await pressMessageStar(page, id, starred, timeoutMs, signal);
        }
      } catch (error) {
        return { ok: false, failure: failureBefore(error) };
      }
      // Confirmed only from Gmail's own list of that exact message, never from the page alone.
      const deadline = o.clock.now() + timeoutMs;
      try {
        for (;;) {
          const now = await factsOf(app, id);
          if (!now) return { ok: false, failure: 'gone' };
          if (now.labels.includes(STARRED) === starred) return { ok: true };
          if (o.clock.now() >= deadline) return { ok: false, failure: 'interrupted' };
          await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
        }
      } catch {
        return { ok: false, failure: 'interrupted' };
      } finally {
        // Leave the thread view.
        await page.evaluate(`location.hash = "#inbox"`).catch(() => undefined);
      }
    },
  };
}

/** The failure of a write that changed nothing at Gmail. */
function failureBefore(error: unknown): 'consent' | 'refused' | 'network' {
  if (error instanceof BrowserSignInNeededError) return 'consent';
  if (error instanceof BrowserNeedsUpdateError) return 'refused';
  if (error instanceof GmailRateLimitError || error instanceof GmailApiError) return 'network';
  return 'network';
}
