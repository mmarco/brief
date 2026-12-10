/** Compose the four Google source modules over one account coordinator. */
import type { SourceContext } from '../context.js';
import { createGmailSource, retryGmailFiles } from './gmail.js';
import { createGoogleCalendarSource } from './calendar.js';
import { createGoogleContactsSource } from './contacts.js';
import { createGoogleDriveSource } from './drive.js';
import { GoogleShared } from './shared.js';
import type { GoogleBrowserPort } from './browserGmail.js';

export function createGoogleSources(ctx: SourceContext, browser: GoogleBrowserPort | null = null) {
  const shared = new GoogleShared(ctx, browser);
  return {
    modules: {
      gmail: createGmailSource(shared),
      'google-calendar': createGoogleCalendarSource(shared),
      'google-contacts': createGoogleContactsSource(shared),
      'google-drive': createGoogleDriveSource(shared),
    },
    retryGmailFiles: (accountId: string) => retryGmailFiles(shared, accountId),
    /** After Repair sign-ins bound the account (add-browser-session-sources D17): its enabled apps resume. */
    resumeBrowserAccount: (accountKey: string) => shared.resumeBrowserAccount(accountKey),
  };
}

export type GoogleSources = ReturnType<typeof createGoogleSources>;
