import type { Db } from '../../db/index';
import { disableGmail } from '../../db/gmail/gmailAccounts';
import { disableGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { disableGoogleContacts } from '../../db/google/googleContactsAccounts';
import { disableGoogleDrive } from '../../db/google/googleDriveAccounts';

/**
 * One Google account's revoked credential fences that account's three
 * read-only Google sources before its local token is removed. Other Google
 * accounts keep their credentials and imports (add-multiple-google-accounts).
 */
export function disableGoogleSourcesOnRevocation(db: Db, key: string): void {
  disableGmail(db, key);
  disableGoogleCalendar(db, key);
  disableGoogleContacts(db, key);
  disableGoogleDrive(db, key);
}
