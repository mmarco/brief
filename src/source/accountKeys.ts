/**
 * Account identity rules shared by connectors, repositories and main, so no
 * layer imports another's runtime for a key (refactor-reliability-foundation 10.1).
 */
import { requireSource } from './contract';

/**
 * A Google account's identity, shared by Gmail, Google Calendar and Google
 * Contacts because they share one Google sign-in: the verified address,
 * trimmed and lowercased. Plus tags and dots are never collapsed, since
 * Google treats them as the same mailbox only for gmail.com and Brief does
 * not guess.
 */
export function googleAccountKey(address: string): string {
  const key = address.trim().toLowerCase();
  requireSource(/^[^\s@]+@[^\s@]+$/.test(key), 'invalid-gmail-account');
  return key;
}
/** Gmail's account key is the Google account key. */
export const gmailMailboxKey = googleAccountKey;

export const APPLE_CALENDAR_ACCOUNT_PREFIX = 'calendar-account:';
/** `calendar-account:<EKSource.sourceIdentifier>`: one EventKit source is one account. */
export function appleCalendarAccountKey(sourceIdentifier: string): string {
  const trimmed = sourceIdentifier.trim();
  requireSource(trimmed.length > 0, 'apple-calendar-account-identity');
  return `${APPLE_CALENDAR_ACCOUNT_PREFIX}${trimmed}`;
}

/** Microsoft's directory for personal accounts (outlook.com, hotmail.com, live.com). */
export const MICROSOFT_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A Microsoft account: its directory and verified sign-in address (D136). One address in two directories is two accounts. */
export function microsoftAccountKey(tenantId: string, address: string): string {
  const tenant = tenantId.trim().toLowerCase();
  const mail = address.trim().toLowerCase();
  requireSource(TENANT.test(tenant) && /^[^\s@]+@[^\s@]+$/.test(mail), 'invalid-microsoft-account');
  return `${tenant}:${mail}`;
}
export function microsoftAccountType(tenantId: string): 'personal' | 'work' {
  return tenantId.trim().toLowerCase() === MICROSOFT_CONSUMER_TENANT ? 'personal' : 'work';
}
