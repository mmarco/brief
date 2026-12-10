import { expect, it, vi } from 'vitest';
import { open } from '../../../db/index';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { GOOGLE_CONTACTS_STREAM } from '../../../connectors/google-contacts/source-connector';
import { GoogleContactsError } from '../../../connectors/google-contacts/errors';
import type { GoogleShared, GoogleSourceBehavior } from './shared';
import { createGoogleContactsSource } from './contacts';

it('starts a full source operation only for an explicit Contacts reimport', () => {
  let behavior: GoogleSourceBehavior | undefined;
  const shared = {
    register: (_kind: string, next: GoogleSourceBehavior) => {
      behavior = next;
    },
    linkOnly: () => ({ quiesce: async () => undefined, release: () => undefined, cleanupFiles: async () => undefined }),
  } as unknown as GoogleShared;
  createGoogleContactsSource(shared);
  const db = open(':memory:');
  try {
    const initial = behavior!.activate(db, 'me@example.com', false);
    expect(getSourceConnection(db, initial.id).stream_id).toBeNull();
    const reimport = behavior!.activate(db, 'me@example.com', true);
    expect(getSourceConnection(db, reimport.id).stream_id).toBe(GOOGLE_CONTACTS_STREAM);
  } finally {
    db.close();
  }
});

// Value: protects=a failed Contacts run leaves no note in memory: its row reads the recorded outcome
// (make-source-imports-resilient 6.3, D10); fails_when=the failure sets a row text of its own, such as the error's
// message; why_new=6.3; seam=none
it('ends a failed Contacts run with no row note of its own, and logs its code only', () => {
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
  createGoogleContactsSource(shared);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    behavior!.failure(shared, 'me@example.com', new GoogleContactsError('google-contacts-unavailable', 503));
    expect(mark).toHaveBeenCalledWith('google-contacts', 'me@example.com', null);
    expect(error).toHaveBeenCalledWith(
      '[google-contacts] failure:',
      expect.stringContaining('google-contacts-unavailable'),
    );
  } finally {
    error.mockRestore();
  }
});
