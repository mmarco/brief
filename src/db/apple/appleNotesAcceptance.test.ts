import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { bindAppleNotesAccount, appleNotesRepository } from './appleNotes';
import type { SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'apple-notes',
  repository: () => appleNotesRepository,
  snapshotScope: { kind: 'account' },
  configureAccount(db, accountId, accountKey) {
    db.prepare(
      `INSERT OR IGNORE INTO apple_notes_stores(epoch,path,device,inode,active)
      VALUES('fixture-store','/fixture/NoteStore.sqlite','1','2',1)`,
    ).run();
    bindAppleNotesAccount(db, accountId, 'fixture-store', accountKey);
  },
  payload(key, accountKey = 'fixture'): SourcePayloads['apple-notes'] {
    return {
      source: 'apple-notes',
      nativeKey: key,
      storeEpoch: 'fixture-store',
      accountKey,
      folderKey: 'folder',
      folderName: 'Inbox',
      folderParentKey: null,
      pinned: false,
      createdAt: 100,
      modifiedAt: 100,
      timestamp: 100,
      context: 'personal',
      title: 'Test note',
      body: 'Full note body',
      bodyFormat: 'text',
      bodyStatus: 'ok',
      preview: 'Snippet',
    };
  },
});
