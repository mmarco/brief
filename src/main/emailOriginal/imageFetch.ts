/**
 * One remote email image, downloaded for the original view (native-email-rendering D3). Main makes the request on
 * its own, cookie-less session: no cookies, no referrer, no Brief identifier. A download is bounded by size, time and
 * redirects, never reaches this Mac or the local network, sends a plain Chrome User-Agent, and keeps only bytes whose leading bytes are an image type the frame can decode; anything else is no
 * image (null), and the frame shows its alternative text.
 */
import { sniffImageType } from '../../shared/node/imageType.js';

export { sniffImageType };

export const EMAIL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const EMAIL_IMAGE_TIMEOUT_MS = 10_000;
export const EMAIL_IMAGE_MAX_REDIRECTS = 3;

/** A plain Chrome User-Agent: image requests name neither Electron nor Brief. */
export const EMAIL_IMAGE_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const ipv4 = (host: string): number[] | null => {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const n = parts.map(Number);
  return n.every((x) => x <= 255) ? n : null;
};
const privateIpv4 = ([a, b]: number[]): boolean =>
  a === 0 ||
  a === 10 ||
  a === 127 ||
  (a === 100 && b! >= 64 && b! <= 127) ||
  (a === 169 && b === 254) ||
  (a === 172 && b! >= 16 && b! <= 31) ||
  (a === 192 && b === 168);

/**
 * Whether a URL names this Mac or the local network (code review, native-email-rendering): `localhost`, `.localhost`,
 * `.local` and `.internal` names, and loopback, private, link-local, CGNAT and IPv6 unique-local literals, IPv4-mapped
 * ones included. Main never fetches such an address for an email. A public name that resolves to a private address is
 * not caught here; it is out of scope, as for any mail client.
 */
export function isPrivateAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (host === 'localhost' || /\.(localhost|local|internal)$/.test(host)) return true;
  const v4 = ipv4(host);
  if (v4) return privateIpv4(v4);
  if (host.startsWith('[') && host.endsWith(']')) {
    const v6 = host.slice(1, -1);
    if (v6 === '::1' || v6 === '::') return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(v6) || /^fe[89ab][0-9a-f]?:/.test(v6)) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6)?.[1] ?? null;
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (mapped) return privateIpv4(ipv4(mapped) ?? [0]);
    if (hex) {
      const hi = parseInt(hex[1]!, 16);
      return privateIpv4([hi >> 8, hi & 255]);
    }
  }
  return false;
}

/** The fetch this owner needs: Electron's `session.fetch` in production, Node's in tests. */
export type ImageFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchedImage {
  bytes: Buffer;
  contentType: string;
}

async function readCapped(response: Response, signal: AbortSignal): Promise<Buffer | null> {
  const declared = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > EMAIL_IMAGE_MAX_BYTES) return null;
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) return null;
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > EMAIL_IMAGE_MAX_BYTES) return null;
      chunks.push(Buffer.from(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}

/**
 * Download one image; null for any failure (status, timeout, abort, size, redirects, not an image). Never throws.
 * Redirects are followed by hand, at most EMAIL_IMAGE_MAX_REDIRECTS, and only to http(s).
 */
export async function fetchEmailImage(
  fetch: ImageFetch,
  url: string,
  signal: AbortSignal,
  options: { allowOrigin?: string | undefined } = {},
): Promise<FetchedImage | null> {
  // Only the dev and e2e fixture image server may be on this Mac.
  const refused = (target: string): boolean =>
    isPrivateAddress(target) && !(options.allowOrigin && new URL(target).origin === options.allowOrigin);
  const timeout = AbortSignal.timeout(EMAIL_IMAGE_TIMEOUT_MS);
  const combined = AbortSignal.any([signal, timeout]);
  let current = url;
  try {
    for (let hop = 0; hop <= EMAIL_IMAGE_MAX_REDIRECTS; hop++) {
      if (refused(current)) return null;
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8',
          'User-Agent': EMAIL_IMAGE_USER_AGENT,
        },
        signal: combined,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        void response.body?.cancel().catch(() => undefined);
        if (!location) return null;
        const next = new URL(location, current);
        if (next.protocol !== 'https:' && next.protocol !== 'http:') return null;
        current = next.href;
        continue;
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      const bytes = await readCapped(response, combined);
      if (!bytes || combined.aborted) return null;
      const contentType = sniffImageType(bytes);
      return contentType ? { bytes, contentType } : null;
    }
    return null;
  } catch {
    return null;
  }
}
