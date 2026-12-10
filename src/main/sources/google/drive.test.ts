import { expect, it, vi } from 'vitest';
import { GoogleDriveError } from '../../../connectors/google-drive/source-client';
import type { GoogleShared, GoogleSourceBehavior } from './shared';
import { createGoogleDriveSource } from './drive';

// Value: protects=a failed Drive run leaves no note in memory and puts no provider text on the row: its row reads the
// recorded outcome (make-source-imports-resilient 7.5, D10); fails_when=the failure sets a row text of its own, such as
// "Google Drive permission-denied" or the error's message; why_new=7.5; seam=none
it('ends a failed Drive run with no row note of its own, and logs its code only', () => {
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
  createGoogleDriveSource(shared);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    behavior!.failure(shared, 'me@example.com', new GoogleDriveError('permission-denied', 403));
    expect(mark).toHaveBeenLastCalledWith('google-drive', 'me@example.com', null);
    expect(error).toHaveBeenLastCalledWith(
      '[google-drive] failure:',
      expect.stringContaining('google-drive-permission-denied'),
    );
    behavior!.failure(shared, 'me@example.com', new Error('private file title'));
    expect(mark).toHaveBeenLastCalledWith('google-drive', 'me@example.com', null);
    expect(JSON.stringify(error.mock.calls)).not.toContain('private file title');
  } finally {
    error.mockRestore();
  }
});
