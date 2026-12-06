/** Microsoft accounts and their sources (add-microsoft-outlook-mail): renderer-safe names and copy. */
export const MICROSOFT_SOURCES = ['outlook-mail'] as const;
export type MicrosoftSource = (typeof MICROSOFT_SOURCES)[number];
export type MicrosoftConsentState = 'granted' | 'admin-approval-needed' | 'reconnect-needed' | 'permission-missing';
export type MailWriteConsentState = MicrosoftConsentState | 'not-enabled';
/** Outlook star sync's consent (complete-uat-ws03-chat-threads-stars D7): Mail.ReadWrite, or a compose grant. */
export type StarWriteConsentState = 'not-enabled' | 'granted' | 'permission-missing' | 'admin-approval-needed';
export type MicrosoftAccountType = 'personal' | 'work';
/** BRIEF_OUTLOOK_MAIL_FIXTURE's scenarios (D139). */
export type OutlookFixtureMode = 'default' | 'admin-approval' | 'oauth-pending';
/**
 * The one reading of BRIEF_OUTLOOK_MAIL_FIXTURE, shared by the dev fixtures and main's Microsoft wiring:
 * '1' is the default grant, the two named scenarios are themselves, and anything else is off.
 */
export function outlookFixtureMode(raw: string | undefined | null): OutlookFixtureMode | null {
  return raw === '1' ? 'default' : raw === 'admin-approval' || raw === 'oauth-pending' ? raw : null;
}
export const MICROSOFT_REVOKE_URL: Record<MicrosoftAccountType, string> = {
  personal: 'https://account.live.com/consent/Manage',
  work: 'https://myapps.microsoft.com',
};
export const MICROSOFT_UNAVAILABLE = 'Microsoft sign-in is unavailable in this build.';
/** A packaged build without a built-in client (self-contained-mac-install D2) has no `.env` to set one in. */
export const MICROSOFT_NOT_BUILT_IN =
  'This build of Brief has no Microsoft sign-in configured. Rebuild it with a Microsoft client ID.';
/** The no-client text main reports: `packaged` is a real package, not Brief-Dev.app. */
export function microsoftUnavailableText(packaged: boolean): string {
  return packaged ? MICROSOFT_NOT_BUILT_IN : MICROSOFT_UNAVAILABLE;
}
/** Whether a status error is the no-client text of either build; the page then states it and offers no sign-in. */
export function isMicrosoftUnavailable(error: string | undefined | null): boolean {
  return error === MICROSOFT_UNAVAILABLE || error === MICROSOFT_NOT_BUILT_IN;
}
export const MICROSOFT_SIGN_IN_ADMIN_TEXT =
  'Your organization requires an administrator to approve Brief before you can sign in. Copy the approval link and send it to your IT team; then add the account again.';
export const MICROSOFT_ADMIN_APPROVAL_TEXT =
  'Your organization requires an administrator to approve Brief for mail. Copy the approval link and send it to your IT team; then choose Try again.';
