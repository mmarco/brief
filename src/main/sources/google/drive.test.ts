import { expect, it, vi } from 'vitest';
import type { GoogleShared, GoogleSourceBehavior } from './shared';
import { createGoogleDriveSource } from './drive';

it('does not put provider error details on a Drive account row', () => {
  let behavior: GoogleSourceBehavior | undefined;
  const mark = vi.fn();
  const shared = {
    register: (_kind: string, next: GoogleSourceBehavior) => {
      behavior = next;
    },
    linkOnly: () => ({ quiesce: async () => undefined, release: () => undefined, cleanupFiles: async () => undefined }),
    mark,
  } as unknown as GoogleShared;
  createGoogleDriveSource(shared);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    behavior!.failure(shared, 'me@example.com', new Error('private file title'));
    expect(mark).toHaveBeenCalledWith('google-drive', 'me@example.com', {
      state: 'interrupted',
      message: 'Google Drive import failed',
    });
  } finally {
    error.mockRestore();
  }
});
