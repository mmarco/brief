/**
 * Outlook's exact-message star writer (complete-uat-ws03-chat-threads-stars D7): it sets or clears the Outlook flag of
 * one message, and nothing else. A Brief star is Outlook's `flagged`; an unstar is `notFlagged` (Outlook's `complete`
 * imports as not starred and is never written).
 *
 * Its own guard (`isAllowedGraphStarWrite`), separate from the read client's GET-only guard (graph-client.ts) and the
 * compose writer's (graph-writer.ts), admits exactly one request shape before anything is sent: `PATCH
 * https://graph.microsoft.com/v1.0/me/messages/{id}` with no query, fragment, port or credentials, an id in Graph's
 * URL-safe alphabet, and the body exactly `{"flag":{"flagStatus":"flagged"}}` or `{"flag":{"flagStatus":"notFlagged"}}`.
 *
 * Rules every write keeps:
 *   • plain fetch, the access token in the Authorization header only, Graph's immutable ids (`Prefer`);
 *   • one write per call: a 429 or 5xx is not retried; a 401 renews the token once and sends the same idempotent flag
 *     again;
 *   • success needs a 2xx response naming the same message with `flag.flagStatus` exactly as chosen; anything else is
 *     `refused`, so a successful-looking answer never claims Synced;
 *   • failures are fixed codes (`StarFailure`), never message text: 404 is `gone`; 401 (after the renewal) and 403 are
 *     `consent`; 429, 5xx and an unreachable network are `network`; a token that cannot be had is the host's
 *     `tokenFailure` (network by default); an aborted write rejects, so the caller records `removing`.
 *
 * Main builds one per write, only for the user's Star, Unstar or Retry (src/main/stars/outlookStars.ts). Connectors
 * never import main, so this matches main's StarWriter structurally.
 */
import type { StarFailure } from '../../shared/web/messageStars.js';

/** Graph's v1.0 root (graph-transport.ts's GRAPH_ROOT), restated so the star path loads no Graph SDK module. */
const GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';
/** Graph's immutable message ids are URL-safe base64; nothing in them needs escaping in a path. */
const MESSAGE_ID = /^[A-Za-z0-9_+=-]{1,1024}$/;
const STAR_PATH = /^\/v1\.0\/me\/messages\/[A-Za-z0-9_+=-]{1,1024}$/;
const flagBody = (starred: boolean): string =>
  JSON.stringify({ flag: { flagStatus: starred ? 'flagged' : 'notFlagged' } });
const BODIES: ReadonlySet<string> = new Set([flagBody(true), flagBody(false)]);

/** The one request the star path may send: PATCH of one message's flag, nothing else. */
export function isAllowedGraphStarWrite(method: string | undefined, raw: string, body: unknown): boolean {
  if (method?.toUpperCase() !== 'PATCH' || typeof body !== 'string' || !BODIES.has(body)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.href === raw &&
    url.origin === 'https://graph.microsoft.com' &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    STAR_PATH.test(url.pathname)
  );
}

/** The one message a write targets: Outlook's Graph message id. */
export interface OutlookStarTarget {
  nativeMessageId: string;
}

export type OutlookStarResult = { ok: true } | { ok: false; failure: StarFailure };

export interface GraphStarWriterOptions {
  /** A short-lived access token that allows star sync; `true` asks for a renewed one after a 401. */
  accessToken: (forceRefresh?: boolean) => Promise<string>;
  fetchImpl: typeof fetch;
  /** The failure a token that cannot be had stands for (main: a refused or missing grant is `consent`). */
  tokenFailure?: (error: unknown) => StarFailure;
}

const fail = (failure: StarFailure): OutlookStarResult => ({ ok: false, failure });

export class GraphStarWriter {
  constructor(private readonly options: GraphStarWriterOptions) {}

  async write(target: OutlookStarTarget, starred: boolean, signal: AbortSignal): Promise<OutlookStarResult> {
    const id = target.nativeMessageId;
    const url = `${GRAPH_ROOT}/me/messages/${id}`;
    const body = flagBody(starred);
    if (!MESSAGE_ID.test(id) || !isAllowedGraphStarWrite('PATCH', url, body)) return fail('refused');
    for (const renewed of [false, true]) {
      signal.throwIfAborted();
      let token: string;
      try {
        token = renewed ? await this.options.accessToken(true) : await this.options.accessToken();
      } catch (error) {
        signal.throwIfAborted();
        return fail(this.options.tokenFailure?.(error) ?? 'network');
      }
      signal.throwIfAborted();
      let response: Response;
      try {
        response = await this.options.fetchImpl(url, {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            prefer: 'IdType="ImmutableId"',
          },
          body,
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        return fail('network');
      }
      if (response.status === 401 && !renewed) {
        await response.body?.cancel();
        continue;
      }
      return confirmed(response, id, starred);
    }
    return fail('consent');
  }
}

/** The write's outcome from Graph's answer: Synced only when it names the message with the flag as chosen. */
async function confirmed(response: Response, id: string, starred: boolean): Promise<OutlookStarResult> {
  const status = response.status;
  if (status === 404) return fail('gone');
  if (status === 401 || status === 403) return fail('consent');
  if (status === 429 || status >= 500) return fail('network');
  if (status < 200 || status >= 300) return fail('refused');
  let message: unknown;
  try {
    message = await response.json();
  } catch {
    return fail('refused');
  }
  const m = message as { id?: unknown; flag?: { flagStatus?: unknown } } | null;
  const wanted = starred ? 'flagged' : 'notFlagged';
  return m && m.id === id && m.flag?.flagStatus === wanted ? { ok: true } : fail('refused');
}
