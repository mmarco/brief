/** Search IPC: one hit per held message, whatever source it comes from (unify-teams-shared-surfaces). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { TeamsStore } from '../../db/teams/store';
import { indexAll } from '../../db/rag/testing';
import { countBySource, runRagSearch } from '../../db/rag/search';
import { createSearchIpc } from './search';
import type { IpcMainInvokeEvent } from 'electron';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('returns a Teams message once, as the shared record of its source', async () => {
  const accountKey = 'tenant:alex@example.org';
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
    accountKey,
    'alex@example.org',
    'tenant',
  );
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  new TeamsStore(db, accountKey).commit({
    accountKey,
    stream: 's',
    previous: null,
    next: '1',
    conversations: [{ id: 'channel', kind: 'channel', teamId: 't', name: 'Design' }],
    messages: [
      {
        conversation: 'channel',
        id: 'reply',
        body: 'Let us group them by task.',
        sentAt: 10,
        author: 'other',
        parent: 'post',
        revision: 1,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [],
      },
    ],
  });
  await indexAll(db);
  const recordId = db.prepare("SELECT record_id FROM teams_messages WHERE message='reply'").pluck().get() as string;
  const retrieval = {
    query: async (r: { query: string; k?: number }) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null),
    counts: async (query: string) => ({ ...countBySource(db, query), indexing: false }),
  };
  const ipc = createSearchIpc({ db: () => db, retrieval: () => retrieval, region: () => 'US' });
  const event = {} as IpcMainInvokeEvent;
  const results = await ipc.search(event, 'group', { group: 'messages' });
  const teams = [
    ...(results.sourceHits ?? []).filter((hit) => hit.source === 'teams').map((hit) => hit.recordId),
    ...((results as { teamsHits?: unknown[] }).teamsHits ?? []),
  ];
  expect(teams).toEqual([recordId]);
  // microsoft-teams "Inspect a search result or citation": the hit names its conversation and thread, so the row
  // opens the exact message in context.
  expect(results.sourceHits?.find((hit) => hit.source === 'teams')?.chatTarget).toEqual({
    nativeConversationId: 'channel',
    parentId: 'post',
  });
  const counts = await ipc.searchCounts(event, 'group', undefined);
  expect(counts.counts.messages).toBe(1);
});
