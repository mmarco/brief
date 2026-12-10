/**
 * The body of a browser download, read in memory (add-browser-session-sources D5, D15). Some provider reads exist only
 * as a download: the page goes to an address, and the provider answers with `content-disposition: attachment` after
 * redirects to other hosts. A read in the page cannot get that body (another origin), and the provider refuses its
 * own APIs' media reads with the page's session (Google Drive, seen 2026-12-06).
 *
 * This module lets Chrome make the navigation with the page's own cookies, pauses each answer of it before Chrome acts
 * on it (CDP `Fetch` at the response stage), reads the final body as a stream up to a bound, and then cancels the
 * navigation. So:
 *
 * - Chrome writes no file: the download never starts, and no folder of the user is touched.
 * - The page does not leave its document: a cancelled navigation keeps the current page, and the page stays usable.
 * - No cookie or header value leaves Chrome. Only the body and the status, type and disposition of each answer do.
 * - Each redirect target is checked before Chrome follows it. A target that the caller does not allow stops the read.
 * - The read stops at `maxBytes` (`truncated`), at the caller's signal, or at the time limit.
 */
import type { CDPSession, Page } from 'playwright-core';

export interface NavigationBodyOptions {
  /** The most bytes to read. A longer body answers `truncated: true` with the first `maxBytes`. */
  maxBytes: number;
  signal: AbortSignal;
  /** Whether Chrome may follow a redirect to `url`. A refused target ends the read with `kind: 'redirect'`. */
  allowRedirect(url: URL): boolean;
  /** The time limit of the whole read. Default 60 s. */
  timeoutMs?: number;
}

/** One answer of the navigation: its status, type and disposition. It holds no header value of the session. */
export interface NavigationHop {
  status: number;
  /** The media type without parameters, lower case, or ''. */
  type: string;
  /** The answer has `content-disposition: attachment`: Chrome would download it. */
  attachment: boolean;
}

export type NavigationBody =
  | (NavigationHop & { kind: 'body'; bytes: Buffer; truncated: boolean; hops: number })
  | { kind: 'redirect'; status: number; to: URL; hops: number };

export class NavigationBodyTimeoutError extends Error {
  constructor() {
    super('the download did not answer in time');
    this.name = 'NavigationBodyTimeoutError';
  }
}

/** The size of 1 stream read. */
const CHUNK = 256 * 1024;
const MAX_HOPS = 10;

interface PausedResponse {
  requestId: string;
  request: { url: string };
  networkId?: string;
  responseStatusCode?: number;
  responseHeaders?: Array<{ name: string; value: string }>;
}

/** The path part of an address that names the navigation: its origin and path, without the query. */
const sameTarget = (a: string, b: URL): boolean => {
  try {
    const url = new URL(a);
    return url.origin === b.origin && url.pathname === b.pathname;
  } catch {
    return false;
  }
};

export async function readNavigationBody(
  page: Page,
  address: string,
  o: NavigationBodyOptions,
): Promise<NavigationBody> {
  o.signal.throwIfAborted();
  const target = new URL(address);
  if (!Number.isSafeInteger(o.maxBytes) || o.maxBytes < 0) throw new Error('invalid-max-bytes');
  const cdp: CDPSession = await page.context().newCDPSession(page);
  let networkId: string | null = null;
  let pending: string | null = null;
  let stream: string | null = null;
  let hops = 0;
  let settle!: { resolve(value: NavigationBody): void; reject(error: unknown): void };
  const done = new Promise<NavigationBody>((resolve, reject) => (settle = { resolve, reject }));
  done.catch(() => undefined);

  const cancel = async (requestId: string): Promise<void> => {
    await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => undefined);
  };

  async function readBody(event: PausedResponse, hop: NavigationHop): Promise<NavigationBody> {
    stream = (await cdp.send('Fetch.takeResponseBodyAsStream', { requestId: event.requestId })).stream;
    const parts: Buffer[] = [];
    let length = 0;
    for (;;) {
      o.signal.throwIfAborted();
      if (length > o.maxBytes) break;
      const part = await cdp.send('IO.read', { handle: stream, size: Math.min(CHUNK, o.maxBytes + 1 - length) });
      const bytes = Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8');
      parts.push(bytes);
      length += bytes.length;
      if (part.eof) break;
    }
    const body = Buffer.concat(parts, length);
    const truncated = length > o.maxBytes;
    return { kind: 'body', ...hop, bytes: truncated ? body.subarray(0, o.maxBytes) : body, truncated, hops };
  }

  async function onPaused(event: PausedResponse): Promise<void> {
    const mine = networkId === null ? sameTarget(event.request.url, target) : event.networkId === networkId;
    if (!mine) {
      // Another document of the page, such as a frame of the app: Chrome goes on with it unchanged.
      await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => undefined);
      return;
    }
    networkId ??= event.networkId ?? '';
    pending = event.requestId;
    hops++;
    const headers = new Map((event.responseHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    const status = event.responseStatusCode ?? 0;
    const location = headers.get('location');
    if (status >= 300 && status < 400 && location !== undefined) {
      let to: URL;
      try {
        to = new URL(location, event.request.url);
      } catch {
        await cancel(event.requestId);
        settle.resolve({ kind: 'redirect', status, to: new URL('about:blank'), hops });
        return;
      }
      if (hops >= MAX_HOPS || !o.allowRedirect(to)) {
        await cancel(event.requestId);
        settle.resolve({ kind: 'redirect', status, to, hops });
        return;
      }
      await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
      return;
    }
    const hop: NavigationHop = {
      status,
      type: (headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(),
      attachment: /^\s*attachment\b/i.test(headers.get('content-disposition') ?? ''),
    };
    const body = await readBody(event, hop);
    settle.resolve(body);
  }

  const listener = (event: PausedResponse): void => {
    onPaused(event).catch((error: unknown) => settle.reject(error));
  };
  const onAbort = (): void => settle.reject(o.signal.reason ?? new DOMException('aborted', 'AbortError'));
  o.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => settle.reject(new NavigationBodyTimeoutError()), o.timeoutMs ?? 60_000);
  try {
    cdp.on('Fetch.requestPaused', listener);
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }],
    });
    // Chrome makes the request with the page's cookies. The navigation ends when this module cancels it.
    void cdp.send('Page.navigate', { url: target.href }).catch(() => undefined);
    return await done;
  } catch (error) {
    // Stopped by the signal or the time limit, maybe while Chrome follows a redirect: stop that navigation too, so it
    // neither becomes a download nor replaces the page.
    await cdp.send('Page.stopLoading').catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener('abort', onAbort);
    cdp.off('Fetch.requestPaused', listener);
    if (stream !== null) await cdp.send('IO.close', { handle: stream }).catch(() => undefined);
    // The navigation never completes: the page keeps its document, and Chrome writes no download.
    if (pending !== null) await cancel(pending);
    await cdp.send('Fetch.disable').catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
}
