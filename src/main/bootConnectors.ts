/**
 * Which connectors the boot backfill resumes, decided from what the user left
 * connected (docs/designs/contact-docs.md §4.4, D15). Pure, so the gates are
 * tested without Electron; runRealBackfill builds the connectors in this order.
 *
 *   apple-contacts   enabled typed source account, binding loaded, and
 *                    permissions.contacts is 'granted'
 *   apple-notes      resumed separately from enabled source accounts
 *   apple-calendar   an enabled Apple Calendar source account whose EventKit
 *                    account this launch's store still exposes
 *   apple-mail       status connected OR its config file exists
 *   imessage         an enabled iMessage source account (master increment 4)
 *
 * iMessage no longer reads the Address Book or keeps a cursor file: a legacy
 * `imessage-backfill.json`, retained rows or a Full Disk Access grant never
 * resume it. Only Connect or Reimport Messages enables its account.
 *
 * Apple Calendar follows the same rule since its source cutover: a macOS
 * Calendars grant, a saved permission preference or legacy Content rows never
 * resume it, and boot never enables an account the user has not connected —
 * including one that appeared in macOS for the first time this launch.
 *
 * A legacy permission grant alone never enables the typed Contacts import.
 */

import { sourceCapabilities } from './platform/capabilities';
import type { PermissionState } from '../shared/web/types.js';

export type BootConnectorId = 'apple-contacts' | 'apple-calendar' | 'apple-mail' | 'imessage';

export interface BootFacts {
  /** The Contacts binding loaded. */
  contactsBinding: boolean;
  /** Only an explicitly enabled typed Apple Contacts account may resume. */
  contactsEnabled: boolean;
  permissions: { contacts: PermissionState; calendars: PermissionState };
  /**
   * At least one enabled Apple Calendar source account whose EventKit account
   * this launch's store exposes (enabledAppleCalendarAccounts ∩ discovery).
   */
  calendarEnabled: boolean;
  mailConnected: boolean;
  mailConfigExists: boolean;
  /** An enabled iMessage source account exists (enabledImessageAccounts). */
  imessageEnabled: boolean;
}

export function bootConnectorPlan(
  input: BootFacts | (() => BootFacts),
  platform: string = 'darwin',
): BootConnectorId[] {
  if (!sourceCapabilities(platform).nativeApple) return [];
  const facts = typeof input === 'function' ? input() : input;
  const plan: BootConnectorId[] = [];
  // Only explicit source activation can resume Contacts. Historical legacy
  // rows and permission preferences remain untouched until the later cutover.
  if (facts.contactsEnabled && facts.contactsBinding && addressBookConnected(facts.permissions))
    plan.push('apple-contacts');
  if (facts.calendarEnabled) plan.push('apple-calendar');
  if (facts.mailConnected || facts.mailConfigExists) plan.push('apple-mail');
  if (facts.imessageEnabled) plan.push('imessage');
  return plan;
}

/**
 * Whether Apple Contacts is connected, so iMessage entity resolution may read
 * the Address Book (D10). The one definition the boot gate and every iMessage
 * connector share.
 */
export function addressBookConnected(permissions: { contacts: PermissionState }): boolean {
  return permissions.contacts === 'granted';
}

/** What boot knows about the shared Google credential and the Google Calendar account. */
export interface GoogleCalendarBootFacts {
  /** A Google credential is stored and readable. */
  credential: boolean;
  /** That credential holds the Calendar scope. */
  calendarScope: boolean;
  /** A Google Calendar source account is enabled. */
  calendarEnabled: boolean;
}
/**
 * Whether boot resumes Google Calendar (design decision 5). Only an enabled
 * account whose credential holds the Calendar scope resumes: a credential, a
 * Gmail connection, retained records or a checkpoint never enable it. A
 * credential without the scope makes Settings offer "Add Google Calendar".
 */
export function googleCalendarBootPlan(facts: GoogleCalendarBootFacts): 'resume' | 'scope-missing' | 'idle' {
  if (!facts.credential) return 'idle';
  if (!facts.calendarScope) return 'scope-missing';
  return facts.calendarEnabled ? 'resume' : 'idle';
}
