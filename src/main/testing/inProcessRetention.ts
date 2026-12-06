/**
 * Test-only RetentionPorts that run the shared keep/delete Disconnect in
 * process, with the same per-source stages the modules supply: records page
 * by page, Apple Mail's journaled file cleanup, and the Contact projection
 * before an Apple Contacts deletion is final.
 */
import type { Db } from '../../db';
import { settleAppleContactsDeletion } from '../../db/apple/appleContactsLifecycle';
import { stepContactProjection } from '../../db/contacts/contactProjection';
import { removeSourceRecords } from '../../db/source/sourceRetention';
import { cleanupAppleMailAccountFiles } from '../storage/appleMailFileStore';
import type { RetentionPorts } from '../sourceRetention';

export function inProcessRetentionPorts(
  db: Db,
  o: { mailFilesRoot?: string; phoneRegion?: string; project?: () => Promise<{ status: string }> } = {},
): RetentionPorts {
  const project =
    o.project ??
    (async () => {
      await stepContactProjection(db, o.phoneRegion ?? 'US', new AbortController().signal);
      return { status: 'current' };
    });
  return {
    quiesce: async () => undefined,
    release: () => undefined,
    deleteRecords: async (source, accountId) => {
      removeSourceRecords(db, source, accountId);
    },
    cleanupFiles: async (source, accountId) => {
      if (source === 'apple-mail' && o.mailFilesRoot)
        await cleanupAppleMailAccountFiles(db, o.mailFilesRoot, accountId);
    },
    settle: async (source, accountId) => {
      if (source === 'apple-contacts') await settleAppleContactsDeletion(db, accountId, project);
    },
  };
}
