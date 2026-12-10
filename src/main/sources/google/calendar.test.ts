import { expect, it, vi } from 'vitest';
import { GoogleCalendarError } from '../../../connectors/google-calendar/errors';
import type { GoogleShared, GoogleSourceBehavior } from './shared';
import { createGoogleCalendarSource } from './calendar';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));

// Value: protects=a failed Calendar run leaves no note in memory: its row reads the recorded outcome
// (make-source-imports-resilient 5.4, D10); fails_when=the failure sets a row text of its own; why_new=5.4; seam=none
it('ends a failed Calendar run with no row note of its own, and logs its code only', () => {
  let behavior: GoogleSourceBehavior | undefined;
  const mark = vi.fn();
  const shared = {
    register: (_kind: string, next: GoogleSourceBehavior) => {
      behavior = next;
    },
    linkOnly: () => ({ quiesce: async () => undefined, release: () => undefined, cleanupFiles: async () => undefined }),
    mark,
    ctx: { db: undefined },
  } as unknown as GoogleShared;
  createGoogleCalendarSource(shared);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    behavior!.failure(shared, 'me@example.com', new GoogleCalendarError('google-calendar-unavailable', 503));
    expect(mark).toHaveBeenCalledWith('google-calendar', 'me@example.com', null);
    expect(error).toHaveBeenCalledWith(
      '[google-calendar] failure:',
      expect.stringContaining('google-calendar-unavailable'),
    );
  } finally {
    error.mockRestore();
  }
});
