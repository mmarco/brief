import { it, expect } from 'vitest';
import { open } from '../index';
import { TeamsStore } from './store';
import { indexAll } from '../rag/testing';
import { countBySource } from '../rag/search';
import { getSourceRecord } from '../source/sourceRecords';
import { availableAskContextRecord, readProvenancedRetrievalSource } from '../source/sourceRetrieval';

// unify-teams-shared-surfaces task 3.3: Teams records are ordinary records of the retrieval projection.
it('lists Teams records in the retrieval projection after a rebuild, and no deleted or inaccessible one', async () => {
  const db = open(':memory:');
  try {
    const accountKey = 'tenant:alex@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
      accountKey,
      'alex@example.org',
      'tenant',
    );
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
    const store = new TeamsStore(db, accountKey);
    const message = (conversation: string, id: string, body: string, revision = 1, deleted = false) => ({
      conversation,
      id,
      body,
      sentAt: 10,
      author: 'other',
      parent: null,
      revision,
      deleted,
      mentions: [],
      files: [],
      reactions: [],
    });
    store.commit({
      accountKey,
      stream: 's',
      previous: null,
      next: '1',
      conversations: [
        { id: 'chat', kind: 'direct', name: 'Avery' },
        { id: 'channel', kind: 'channel', teamId: 't', name: 'General' },
      ],
      messages: [
        message('chat', 'one', 'budget one'),
        message('chat', 'two', 'budget two'),
        message('channel', 'three', 'budget three'),
      ],
    });
    await indexAll(db);
    expect(countBySource(db, 'budget')).toEqual({ counts: { teams: 3 }, capped: [] });
    const recordOf = (id: string) =>
      getSourceRecord(
        db,
        db.prepare('SELECT record_id FROM teams_messages WHERE message=?').pluck().get(id) as string,
      )!;
    expect(readProvenancedRetrievalSource(db, recordOf('one'))).toMatchObject({
      source: 'teams',
      body: 'budget one',
      metadata: { source: 'teams', chatName: 'Avery', chatKind: 'direct' },
    });
    store.commit({
      accountKey,
      stream: 's',
      previous: '1',
      next: '2',
      conversations: [],
      messages: [message('chat', 'one', '', 2, true)],
    });
    await indexAll(db);
    expect(countBySource(db, 'budget')).toEqual({ counts: { teams: 2 }, capped: [] });
    expect(readProvenancedRetrievalSource(db, recordOf('one'))).toBeUndefined();
    // A conversation the account no longer reaches is out of Search and Ask until a verified page restores it.
    store.commit({
      accountKey,
      stream: 's',
      previous: '2',
      next: '3',
      conversations: [],
      messages: [],
      accessLost: ['channel'],
    });
    expect(countBySource(db, 'budget')).toEqual({ counts: { teams: 1 }, capped: [] });
    expect(availableAskContextRecord(db, recordOf('three').id)).toBe(false);
    expect(availableAskContextRecord(db, recordOf('two').id)).toBe(true);
  } finally {
    db.close();
  }
});
