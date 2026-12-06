/**
 * Single predicate for every renderer-originated external-URL open:
 * the `brief:openExternal` IPC and `setWindowOpenHandler` (window.open /
 * target=_blank). Both paths must agree, otherwise user-controlled content
 * rendered in the renderer could reach `shell.openExternal` through the
 * looser one.
 *
 * Allowed protocols (Inc 12 decision, plan-eng-review 2026-09-10):
 *   https:                        — Google OAuth revoke page, Gmail
 *                                   open-in-source links
 *   x-apple.systempreferences:    — System Settings privacy deep-links
 *   message:                      — Apple Mail / Messages, "Open in Mail"
 *   applenotes:                   — Apple Notes, "Open in Notes"
 *
 * The two Apple schemes were added when the Content detail screen's
 * "Open in <source>" button stopped being a placeholder. Both are handed
 * ONLY `content.deep_link_uri`, which Brief's own connectors build and
 * percent-encode; the identifier inside is sender-influenced (an RFC 2822
 * Message-ID), which is why they are listed as exact scheme matches rather
 * than by any prefix rule, and why the URI is still parsed by `new URL`
 * before it can reach `shell.openExternal`.
 *
 * Everything else (http:, file:, javascript:, vscode:, mailto:, other custom
 * schemes) is refused. Pure function — no Electron import — so it is
 * unit-testable under vitest.
 */

import { requireSourceExternalUrl } from './platform/capabilities';

export const ALLOWED_EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set([
  'https:',
  'x-apple.systempreferences:',
  'message:',
  'applenotes:',
]);

export function isAllowedExternalUrl(url: unknown, platform: string = process.platform): url is string {
  if (typeof url !== 'string' || url.length === 0) return false;
  try {
    requireSourceExternalUrl(platform, url);
    const protocol = new URL(url).protocol;
    return ALLOWED_EXTERNAL_PROTOCOLS.has(protocol);
  } catch {
    return false;
  }
}
