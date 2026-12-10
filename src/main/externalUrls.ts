/**
 * Single predicate for every renderer-originated external-URL open:
 * the `brief:openExternal` IPC and `setWindowOpenHandler` (window.open /
 * target=_blank). Both paths must agree, otherwise user-controlled content
 * rendered in the renderer could reach `shell.openExternal` through the
 * looser one.
 *
 * Allowed protocols (Inc 12 decision, plan-eng-review 2026-09-10):
 *   https:                        — Google's account permissions page, Gmail
 *                                   open-in-source links
 *   x-apple.systempreferences:    — System Settings privacy deep-links
 *
 * Every URI is still parsed by `new URL` before it can reach
 * `shell.openExternal`. The `message:` scheme of the removed local Apple Mail
 * reader ("Open in Mail") and the `applenotes:` scheme of the removed local
 * Apple Notes reader ("Open in Notes") are refused: iCloud records link to
 * https pages.
 *
 * Everything else (http:, file:, javascript:, vscode:, mailto:, other custom
 * schemes) is refused. Pure function — no Electron import — so it is
 * unit-testable under vitest.
 */

import { requireSourceExternalUrl } from './platform/capabilities';

export const ALLOWED_EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'x-apple.systempreferences:']);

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
