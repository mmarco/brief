/**
 * The shared source acceptance suite over Obsidian's repository, so all
 * thirteen source repositories answer the same storage, sanitization and
 * retention contract (retain-deleted-source-records 2.3). Obsidian's own
 * removal marks are covered by obsidianSourceDriver.test.ts and
 * src/index/sourceRetainedDeletion.test.ts.
 */
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { obsidianRepository } from './obsidian';
import type { SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'obsidian',
  repository: () => obsidianRepository,
  snapshotScope: { kind: 'account' },
  accountKey: (name) => `obsidian:/fixture/${name}`,
  // A note's title follows its path, so an acquired edit changes its text.
  edit: (p) => ({ ...p, body: `${p.body} edited` }),
  payload: (key, accountKey = 'obsidian:/fixture/fixture') => ({
    ...(fixturePayload(key, 'obsidian') as SourcePayloads['obsidian']),
    accountKey,
  }),
  nativeKey: (key) => (fixturePayload(key, 'obsidian') as SourcePayloads['obsidian']).nativeKey,
});
