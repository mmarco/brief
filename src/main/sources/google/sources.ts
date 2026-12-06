/** Compose the four Google source modules over one account coordinator. */
import type { SourceContext } from '../context.js';
import { createGmailSource, retryGmailFiles } from './gmail.js';
import { createGoogleCalendarSource } from './calendar.js';
import { createGoogleContactsSource } from './contacts.js';
import { createGoogleDriveSource } from './drive.js';
import { GoogleShared } from './shared.js';

export function createGoogleSources(ctx: SourceContext) {
  const shared = new GoogleShared(ctx);
  return {
    modules: {
      gmail: createGmailSource(shared),
      'google-calendar': createGoogleCalendarSource(shared),
      'google-contacts': createGoogleContactsSource(shared),
      'google-drive': createGoogleDriveSource(shared),
    },
    retryGmailFiles: (accountId: string) => retryGmailFiles(shared, accountId),
  };
}

export type GoogleSources = ReturnType<typeof createGoogleSources>;
