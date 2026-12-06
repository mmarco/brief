import { expect, it, vi } from 'vitest';
import { GoogleCalendarError } from '../../../connectors/google-calendar/errors';
import type { GoogleShared, GoogleSourceBehavior } from './shared';
import { createGoogleCalendarSource } from './calendar';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));

it('maps lost Calendar permission to this account’s missing-scope row', () => {
  let behavior: GoogleSourceBehavior | undefined;
  const mark = vi.fn();
  const shared = {
    register: (_kind: string, next: GoogleSourceBehavior) => {
      behavior = next;
    },
    linkOnly: () => ({ quiesce: async () => undefined, release: () => undefined, cleanupFiles: async () => undefined }),
    mark,
  } as unknown as GoogleShared;
  createGoogleCalendarSource(shared);
  behavior!.failure(shared, 'me@example.com', new GoogleCalendarError('google-calendar-permission-denied', 403));
  expect(mark).toHaveBeenCalledWith('google-calendar', 'me@example.com', null);
});
