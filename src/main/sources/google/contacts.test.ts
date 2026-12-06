import { expect, it } from 'vitest';
import { open } from '../../../db/index';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { GOOGLE_CONTACTS_STREAM } from '../../../connectors/google-contacts/source-connector';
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
