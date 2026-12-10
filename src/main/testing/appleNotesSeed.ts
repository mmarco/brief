/**
 * Test-only: the earlier local Apple Notes data of a profile, as the removed NoteStore reader of this Mac left it
 * (add-browser-session-sources task 17.10): 1 store binding, 2 source accounts keyed `[epoch, account key]`, and 1 note
 * in each, committed through the real ingestion and repository.
 */
import type { Db } from '../../db';
import {
  appleNotesRepository,
  bindAppleNotesStore,
  completeAppleNotesCutover,
  selectAppleNotesAccounts,
  type AppleNotesAccount,
} from '../../db/apple/appleNotes';
import { beginSourceOperation } from '../../db/source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import type { SourcePayloads } from '../../source/contract';

/** The stream of the removed NoteStore reader. */
const LOCAL_NOTES_STREAM = 'apple-notes-source-v1';

/** 1 note of the earlier local store. Its body was never on this Mac, so it is empty and `not-downloaded`. */
interface LocalNote {
  key: string;
  title: string;
  pinned: boolean;
  folderKey: string;
}

/** The 2 Notes accounts of the earlier local store, each with 1 note that has the same native key. */
const LOCAL_NOTES: Readonly<Record<string, readonly LocalNote[]>> = {
  'account-a': [{ key: 'same-native-key', title: 'Alpha', pinned: true, folderKey: 'folder-a' }],
  'account-b': [{ key: 'same-native-key', title: 'Beta', pinned: false, folderKey: 'folder-b' }],
};
const CREATED_AT = Date.UTC(2001, 0, 1, 0, 1, 40);
const MODIFIED_AT = Date.UTC(2001, 0, 1, 0, 3, 20);

/** Seeds the earlier local Apple Notes data. Returns the 2 accounts in account key order. */
export function seedLocalAppleNotes(db: Db): AppleNotesAccount[] {
  const store = bindAppleNotesStore(
    db,
    { path: '/Users/fixture/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite', device: '1', inode: '2' },
    true,
  );
  const accounts = selectAppleNotesAccounts(db, store, Object.keys(LOCAL_NOTES), true);
  const ingest = new SourceIngestion(
    db,
    { 'apple-notes': appleNotesRepository },
    { limits: { records: 200, bytes: 1_000_000 } },
  );
  for (const account of accounts) {
    const op = beginSourceOperation(db, account.id, LOCAL_NOTES_STREAM);
    ingest.accept(
      {
        contractVersion: 1,
        source: 'apple-notes',
        accountId: account.id,
        streamId: LOCAL_NOTES_STREAM,
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: `local-notes-${account.native_key}`,
        sequence: 0,
        // The last checkpoint of the removed reader: its walk of the account is done.
        checkpoint: {
          version: 1,
          phase: 'done',
          epoch: store.epoch,
          accountKey: account.native_key,
          through: 0,
          after: 0,
        },
        type: 'batch',
        terminal: true,
        mutations: (LOCAL_NOTES[account.native_key] ?? []).map((note) => {
          const payload: SourcePayloads['apple-notes'] = {
            ...(fixturePayload(note.key, 'apple-notes') as SourcePayloads['apple-notes']),
            storeEpoch: store.epoch,
            accountKey: account.native_key,
            folderKey: note.folderKey,
            folderName: 'Inbox',
            folderParentKey: null,
            createdAt: CREATED_AT,
            modifiedAt: MODIFIED_AT,
            timestamp: MODIFIED_AT,
            pinned: note.pinned,
            context: 'personal',
            title: note.title,
            body: '',
            bodyStatus: 'not-downloaded',
            preview: note.title.slice(0, 1),
          };
          return { type: 'upsert' as const, payload };
        }),
      },
      'available',
    );
    completeAppleNotesCutover(db, account.id, Date.now());
  }
  return accounts;
}
