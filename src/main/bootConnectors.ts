/**
 * Which connectors the boot backfill resumes, decided from what the user left
 * connected (docs/designs/contact-docs.md §4.4, D15). Pure, so the gate is
 * tested without Electron.
 *
 *   imessage         an enabled iMessage source account (master increment 4)
 *
 * iMessage no longer reads the Address Book or keeps a cursor file: a legacy
 * `imessage-backfill.json`, retained rows or a Full Disk Access grant never
 * resume it. Only Connect or Reimport Messages enables its account.
 *
 * The 4 Apple sources read iCloud in the browser and resume their own enabled
 * accounts (src/main/sources/apple/icloud.ts); no macOS grant gates them
 * (add-browser-session-sources task 17.10).
 */

import { sourceCapabilities } from './platform/capabilities';

export type BootConnectorId = 'imessage';

export interface BootFacts {
  /** An enabled iMessage source account exists (enabledImessageAccounts). */
  imessageEnabled: boolean;
}

export function bootConnectorPlan(
  input: BootFacts | (() => BootFacts),
  platform: string = 'darwin',
): BootConnectorId[] {
  if (!sourceCapabilities(platform).nativeApple) return [];
  const facts = typeof input === 'function' ? input() : input;
  return facts.imessageEnabled ? ['imessage'] : [];
}
