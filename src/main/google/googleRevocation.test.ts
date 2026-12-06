import { it, expect } from 'vitest';
import { open } from '../../db/index';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { activateGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { activateGoogleContacts } from '../../db/google/googleContactsAccounts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { disableGoogleSourcesOnRevocation } from './googleRevocation';

it("fences the revoked Google account's three sources and leaves another account running", () => {
  const db = open(':memory:');
  try {
    const gmail = activateGmail(db, 'me@example.test', 0);
    const calendar = activateGoogleCalendar(db, 'me@example.test');
    const contacts = activateGoogleContacts(db, 'me@example.test');
    const other = [activateGmail(db, 'me@work.test', 0), activateGoogleCalendar(db, 'me@work.test')];
    const before = [gmail, calendar, contacts].map((a) => getSourceConnection(db, a.id).generation);
    const otherBefore = other.map((a) => getSourceConnection(db, a.id));
    disableGoogleSourcesOnRevocation(db, 'me@example.test');
    for (const [i, account] of [gmail, calendar, contacts].entries())
      expect(getSourceConnection(db, account.id)).toMatchObject({ enabled: 0, generation: before[i]! + 1 });
    expect(other.map((a) => getSourceConnection(db, a.id))).toEqual(otherBefore);
  } finally {
    db.close();
  }
});
