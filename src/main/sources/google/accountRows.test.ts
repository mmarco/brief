import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));

import { open } from '../../../db/index';
import { setBrowserAccountState } from '../../../db/browser/browserAccounts';
import { activateGmail } from '../../../db/gmail/gmailAccounts';
import { activateGoogleCalendar } from '../../../db/google/googleCalendarAccounts';
import { activateGoogleContacts } from '../../../db/google/googleContactsAccounts';
import { activateGoogleDrive } from '../../../db/google/googleDriveAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { markSourceCommitted } from '../../../db/source/sourceSync';
import type { BackfillSpec } from '../../workers/backfill-protocol';
import { recordExplicitSyncFailure } from '../../sourceSyncRuntime';
import type { SourceContext } from '../context.js';
import { RunSlots } from '../runSlots';
import { GoogleAccountRows } from './accountRows.js';
import type { GoogleBrowserPort } from './browserGmail';
import { createGoogleCalendarSource } from './calendar';
import { createGoogleContactsSource } from './contacts';
import { createGoogleDriveSource } from './drive';
import { createGmailSource } from './gmail';
import { GoogleShared } from './shared';

it('publishes a live account change even when the aggregate row stays disconnected', () => {
  const setStatus = vi.fn(() => ({ id: 'gmail', status: 'not-connected' as const }));
  const statusChanged = vi.fn();
  const status = new GoogleAccountRows({ db: undefined, setStatus, statusChanged } as unknown as SourceContext);
  status.mark('gmail', 'one@example.com', { state: 'interrupted', message: 'interrupted' });
  expect(setStatus).toHaveBeenCalledWith('gmail', 'not-connected', undefined);
  expect(statusChanged).toHaveBeenCalledOnce();
  expect(status.accountRows('gmail')).toEqual([]);
});

const KEY = 'ana@example.com';

// Value: protects=a Gmail, Calendar, Contacts or Drive row reads its failure from the recorded run outcome and the 1 catalog of
// texts, with no note in memory (make-source-imports-resilient 4.4, 5.4, 6.3, 7.5, D10, D11); fails_when=the row keeps the
// failure of a launch run after a later check committed a page, or shows a text that is not the catalog's;
// why_new=make-source-imports-resilient 4.4, 5.4, 6.3 and 7.5; seam=the worker (ctx.backfill)
describe.each([
  ['gmail', 'gmail-unavailable', 'Importing Gmail stopped'],
  ['google-calendar', 'google-calendar-unavailable', 'Importing Google Calendar stopped'],
  ['google-contacts', 'google-contacts-unavailable', 'Importing Google Contacts stopped'],
  ['google-drive', 'google-drive-unavailable', 'Importing Google Drive stopped'],
] as const)('the %s row (make-source-imports-resilient 4.4, 5.4, 6.3, 7.5)', (kind, code, text) => {
  it('a failed launch run followed by a scheduled check that commits a page shows no failure', async () => {
    const db = open(':memory:');
    try {
      setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
      const account =
        kind === 'gmail'
          ? activateGmail(db, KEY, 0)
          : kind === 'google-calendar'
            ? activateGoogleCalendar(db, KEY)
            : kind === 'google-contacts'
              ? activateGoogleContacts(db, KEY)
              : activateGoogleDrive(db, KEY);
      const backfill = vi.fn();
      const ctx = {
        db,
        runs: new RunSlots(),
        backfill,
        setStatus: (id: string, status: string) => ({ id, status }),
        statusChanged: () => undefined,
        connectorStatus: new Map(),
        scheduledAborts: new Map(),
        scheduledSettlements: new Map(),
      } as unknown as SourceContext;
      const browser = {
        spec: async () => ({}),
        state: () => 'connected',
      } as unknown as GoogleBrowserPort;
      const shared = new GoogleShared(ctx, browser);
      createGmailSource(shared);
      createGoogleCalendarSource(shared);
      createGoogleContactsSource(shared);
      createGoogleDriveSource(shared);
      const row = () => shared.accountRows(kind)[0]!;
      const generation = getSourceConnection(db, account.id).generation;
      const failedAt = Date.now();

      // The launch run fails. The backfill owner records its outcome on the schedule row, as createSourceBackfill does.
      backfill.mockImplementationOnce(async (spec: BackfillSpec) => {
        const error = Object.assign(new Error(code), { code });
        recordExplicitSyncFailure(db, spec, error, failedAt, failedAt);
        throw error;
      });
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await shared.start(kind, { id: account.id, key: KEY, generation });
      } finally {
        error.mockRestore();
      }
      expect(row()).toMatchObject({ state: 'interrupted', message: expect.stringContaining(text) });
      expect(row().message).not.toContain(code);

      // A scheduled check commits a page and yields. Nothing records a new outcome yet: the commit alone ends the news.
      backfill.mockImplementationOnce(async () => {
        markSourceCommitted(db, account.id, failedAt + 1);
        return { batchesProcessed: 1, contactsSeen: 0, contentSeen: 1, durationMs: 1, yielded: true };
      });
      await shared.runScheduledGoogleSource(account.id, generation, kind, 'k-scheduled');
      expect(row().state).not.toBe('interrupted');
      expect(row().message).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
