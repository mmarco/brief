/**
 * Gmail's exact-message star writer (complete-uat-ws03-chat-threads-stars D7; gmail-compose "Gmail writes stay inside
 * the draft boundary"): it adds or removes the STARRED label on one message, and nothing else.
 *
 * Its own `GogRunner` carries STAR_WRITER_FLAGS: `--json --no-input --enable-commands-exact=gmail.messages.modify`.
 * That exact-command list confines the helper to the one modify command; it shares no command with the draft writer
 * (gog-writer.ts) or the read client's `--readonly --gmail-no-send` list. Before anything is spawned the argv is
 * checked against the one allowed shape (`isAllowedGogStarCommand`): `gmail messages modify <id> --add STARRED` or
 * `--remove STARRED`, a Gmail message id that cannot be read as a flag, and no other label or command.
 *
 * Rules every write keeps:
 *   • the access token travels in GOG_ACCESS_TOKEN only (GogRunner.childEnv), never argv;
 *   • one write per call: rate limits and gog's retryable exit are not retried (`noRetry`), a 401 refreshes the token
 *     and runs the same idempotent label change once more;
 *   • success needs exit 0 and a response naming the same message whose labels hold STARRED exactly as chosen;
 *     anything else is `refused`, so a successful-looking answer never claims Synced;
 *   • failures are fixed codes (`StarFailure`), never message text: auth_required (4), permission_denied (6) and a
 *     revoked grant are `consent`; not_found (5) is `gone`; retryable (8), rate limits and an unreachable network are
 *     `network`.
 *
 * Main builds one per Gmail account, only for the user's Star, Unstar or Retry (src/main/stars/gmailStars.ts).
 */
import { GmailAuthRevokedError, GmailTokenExchangeError } from './auth.js';
import {
  GmailApiError,
  GmailNotFoundError,
  GogProcessError,
  GogRunner,
  sourceFailureReason,
  type GogRunnerOptions,
} from './gog-process.js';
import type { StarFailure } from '../../shared/web/messageStars.js';

export const GOG_STAR_COMMANDS = ['gmail.messages.modify'] as const;

export const STAR_WRITER_FLAGS: readonly string[] = [
  '--json',
  '--no-input',
  `--enable-commands-exact=${GOG_STAR_COMMANDS.join(',')}`,
];

/** No `beforeSpawn`: a star write is one short call and never waits on the compose read hold (D7). */
export type GogStarWriterOptions = Omit<GogRunnerOptions, 'flags' | 'beforeSpawn'>;

/** The one message a write targets: Gmail's message id. */
export interface GmailStarTarget {
  nativeMessageId: string;
}

export type GmailStarResult = { ok: true } | { ok: false; failure: StarFailure };

/** Gmail's message ids are short URL-safe tokens; one that starts with `-` could be read as a flag. */
const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const STARRED = 'STARRED';

/** The argv a star write runs before the runner's flags: the only shape the star path may spawn. */
function starArgs(id: string, starred: boolean): string[] {
  return ['gmail', 'messages', 'modify', id, starred ? '--add' : '--remove', STARRED];
}

/** Whether `args` is exactly a STARRED add or remove on one message id (the guard checked before every spawn). */
export function isAllowedGogStarCommand(args: readonly string[]): boolean {
  const [gmail, messages, modify, id, change, label, ...rest] = args;
  return (
    rest.length === 0 &&
    gmail === 'gmail' &&
    messages === 'messages' &&
    modify === 'modify' &&
    id !== undefined &&
    MESSAGE_ID.test(id) &&
    (change === '--add' || change === '--remove') &&
    label === STARRED
  );
}

export class GogStarWriter {
  private readonly runner: GogRunner;

  constructor(opts: GogStarWriterOptions) {
    this.runner = new GogRunner({ ...opts, flags: STAR_WRITER_FLAGS });
  }

  /** The tokens after any refresh this writer made (main stores them through its refresh fence). */
  get currentTokens(): GogRunner['currentTokens'] {
    return this.runner.currentTokens;
  }

  /**
   * Set the message's STARRED label to `starred`. Resolves with a fixed failure code rather than throwing; only an
   * aborted write rejects (the account started deletion, or quit), and it never claims success.
   */
  async write(target: GmailStarTarget, starred: boolean, signal: AbortSignal): Promise<GmailStarResult> {
    const args = starArgs(target.nativeMessageId, starred);
    if (!isAllowedGogStarCommand(args)) return { ok: false, failure: 'refused' };
    let json: unknown;
    try {
      json = await this.runner.run(args, 'star write', { noRetry: true, signal });
    } catch (error) {
      if (signal.aborted) throw error;
      return { ok: false, failure: starFailureOf(error) };
    }
    signal.throwIfAborted();
    return confirms(json, target.nativeMessageId, starred) ? { ok: true } : { ok: false, failure: 'refused' };
  }
}

/** Gmail's answer names the same message and its labels hold STARRED exactly as chosen (top level or `message`). */
function confirms(json: unknown, id: string, starred: boolean): boolean {
  if (!json || typeof json !== 'object') return false;
  const top = json as { id?: unknown; messageId?: unknown; labelIds?: unknown; message?: unknown };
  const nested =
    top.message && typeof top.message === 'object' ? (top.message as { id?: unknown; labelIds?: unknown }) : null;
  const answeredId = top.id ?? top.messageId ?? nested?.id;
  const labels = top.labelIds ?? nested?.labelIds;
  if (answeredId !== id || !Array.isArray(labels) || !labels.every((l) => typeof l === 'string')) return false;
  return labels.includes(STARRED) === starred;
}

/** A failed write's fixed code (message-stars "Not synced · Retry"). */
function starFailureOf(error: unknown): StarFailure {
  if (error instanceof GmailAuthRevokedError) return 'consent';
  if (error instanceof GmailNotFoundError) return 'gone';
  if (error instanceof GmailApiError) {
    if (error.status === 401) return 'consent';
    if (error.status === 403) return sourceFailureReason(error.body) === 'rate-limit' ? 'network' : 'consent';
    if (error.status === 404) return 'gone';
    if (error.status === 429 || error.status >= 500) return 'network';
    return 'refused';
  }
  if (error instanceof GmailTokenExchangeError) return 'network';
  if (error instanceof GogProcessError) return 'refused';
  // The token endpoint unreachable (fetch's TypeError) or any other transport failure.
  if (error instanceof TypeError) return 'network';
  return 'refused';
}
