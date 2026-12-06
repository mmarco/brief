import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { fakeVec, indexAll, seedRecord, withVec } from './testing';
import { vecBlob } from './schema';
import { runRagSearch, slackCardChunks, SLACK_CARD_KNN_EXTRA_MAX } from './search';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { recordsOfContacts } from '../contacts/contactRelations';
import { addToGroup, createGroup } from '../contacts/contactGroups';

let db: Db;
beforeEach(() => {
  db = withVec(open(':memory:'));
});
afterEach(() => db.close());

it('applies source scope before lexical and vector candidate limits', async () => {
  for (let i = 0; i < 60; i++)
    seedRecord(db, 'gmail', `decoy-${i}`, {
      edit: (p) => {
        p.title = 'needle needle needle';
        p.body = 'needle needle needle';
      },
    });
  seedRecord(db, 'apple-notes', 'target', {
    edit: (p) => {
      p.title = 'needle';
      p.body = 'needle';
    },
  });
  await indexAll(db);
  const chunks = db.prepare('SELECT id,record_id FROM rag_chunks').all() as { id: number; record_id: string }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const row of chunks)
    insert.run(
      BigInt(row.id),
      vecBlob(fakeVec(row.record_id === 'apple-notes:target' ? 'needle secondary' : 'needle')),
    );
  const scope = { sources: ['apple-notes' as const] };
  const lexicalGlobal = runRagSearch(db, 'needle', 30, 'lexical', null).hits.map((h) => h.recordId);
  expect(lexicalGlobal).not.toContain('apple-notes:target');
  expect(
    runRagSearch(db, 'needle', 8, 'lexical', null, 'model-disabled', false, scope).hits.map((h) => h.recordId),
  ).toContain('apple-notes:target');
  const vector = fakeVec('needle');
  expect(runRagSearch(db, 'needle', 30, 'semantic', vector).hits.map((h) => h.recordId)).not.toContain(
    'apple-notes:target',
  );
  expect(
    runRagSearch(db, 'needle', 8, 'semantic', vector, 'model-unavailable', false, scope).hits.map((h) => h.recordId),
  ).toContain('apple-notes:target');
  expect(
    runRagSearch(db, 'needle', 8, 'hybrid', vector, 'model-unavailable', false, scope).hits.map((h) => h.recordId),
  ).toContain('apple-notes:target');
  expect(runRagSearch(db, 'needle', 8, 'hybrid', null, 'model-disabled', false, scope)).toMatchObject({
    modeUsed: 'lexical',
    warning: 'model-disabled',
  });
});

it('applies date, Contact role and image scope before every candidate limit and the person leg', async () => {
  await stepContactProjection(db, 'US');
  const timestamp = Date.parse('2026-09-21T12:00:00Z');
  for (const group of ['date', 'contact', 'role', 'media', 'target']) {
    const count = group === 'target' ? 1 : 35;
    for (let i = 0; i < count; i++)
      seedRecord(db, 'whatsapp', `${group}-${i}`, {
        edit: (p) => {
          if (p.source !== 'whatsapp') return;
          p.title = 'needle';
          p.body = 'needle';
          p.timestamp = group === 'date' ? timestamp - 86_400_000 : timestamp;
          if (group === 'contact')
            p.participants = p.participants.map((party) =>
              party.self
                ? party
                : {
                    ...party,
                    party: {
                      ...party.party,
                      jid: '14155552777@s.whatsapp.net',
                      value: '+14155552777',
                      name: 'Other Person',
                    },
                  },
            );
          if (group === 'role')
            p.participants = p.participants.map((party) => (party.self ? party : { ...party, role: 'to' }));
          p.attachments = [
            {
              key: 'a',
              mediaType: group === 'media' ? 'sticker' : 'image',
              mimeType: 'image/webp',
              filename: null,
              size: 42,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
        },
      });
  }
  await indexAll(db);
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  const contactId = db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='+14155552671'")
    .pluck()
    .get() as string;
  const chunks = db.prepare('SELECT id FROM rag_chunks').all() as { id: number }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const chunk of chunks) insert.run(BigInt(chunk.id), vecBlob(fakeVec('needle')));
  const scope = {
    from: timestamp,
    allDayFrom: timestamp,
    to: timestamp + 1,
    allDayTo: timestamp + 86_400_000,
    contactId,
    role: 'sender' as const,
    mediaKind: 'image' as const,
  };
  for (const mode of ['lexical', 'semantic', 'hybrid'] as const) {
    expect(
      runRagSearch(db, 'needle', 8, mode, fakeVec('needle'), 'model-unavailable', false, scope).hits.map(
        (h) => h.recordId,
      ),
    ).toEqual(['whatsapp:target-0']);
  }
  expect(recordsOfContacts(db, [contactId], 8, { indexed: scope }).map((r) => r.recordId)).toEqual([
    'whatsapp:target-0',
  ]);
});

it('applies thread scope before every candidate limit (broaden-ask-tools)', async () => {
  for (let i = 0; i < 60; i++)
    seedRecord(db, 'gmail', `decoy-${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') p.threadId = `other-${i}`;
        p.title = 'needle needle needle';
        p.body = 'needle needle needle';
      },
    });
  for (const key of ['in-1', 'in-2'])
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') p.threadId = 'the-thread';
        p.title = 'needle';
        p.body = 'needle';
      },
    });
  await indexAll(db);
  const threadKey = db
    .prepare("SELECT thread_key FROM rag_documents WHERE record_id='gmail:in-1'")
    .pluck()
    .get() as string;
  const chunks = db.prepare('SELECT id,record_id FROM rag_chunks').all() as { id: number; record_id: string }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const row of chunks)
    insert.run(BigInt(row.id), vecBlob(fakeVec(row.record_id.startsWith('gmail:in') ? 'needle secondary' : 'needle')));
  expect(runRagSearch(db, 'needle', 30, 'lexical', null).hits.map((h) => h.recordId)).not.toContain('gmail:in-1');
  for (const mode of ['lexical', 'semantic', 'hybrid'] as const) {
    expect(
      runRagSearch(db, 'needle', 8, mode, fakeVec('needle'), 'model-unavailable', false, { threadKey })
        .hits.map((h) => h.recordId)
        .sort(),
      mode,
    ).toEqual(['gmail:in-1', 'gmail:in-2']);
  }
});

// Value: protects=Ask's record-only search (an empty scope, add-slack-source) leaves Slack's profile cards out before fusion while keeping the global KNN, not an exact scan of every chunk; fails_when=the empty scope takes the vec_distance_L2 path, or profile chunks crowd the KNN pool; why_new=review finding on add-slack-source; seam=semanticSearch
it('keeps the global KNN for an empty scope, over-fetching past Slack profile chunks and dropping them before fusion', async () => {
  const profile = (i: number) =>
    seedRecord(db, 'slack', `p${i}`, {
      edit: (p) => {
        const target = p as unknown as Record<string, unknown>;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, {
          source: 'slack',
          type: 'profile',
          nativeKey: `profile:U9P${i}`,
          teamId: 'T0FIXTURE',
          userId: `U9P${i}`,
          handle: `slack:T0FIXTURE:U9P${i}`,
          realName: `Needle ${i}`,
          displayName: null,
          jobTitle: null,
          email: null,
          phone: null,
          bot: false,
          deactivated: false,
          external: false,
          self: false,
          context: 'work',
          title: `Needle ${i}`,
          timestamp: null,
          body: 'needle',
          bodyFormat: 'text',
          bodyStatus: 'ok',
        });
      },
    });
  for (let i = 0; i < 40; i++) profile(i);
  for (const key of ['m1', 'm2'])
    seedRecord(db, 'slack', key, {
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message') {
          p.ts = key === 'm1' ? '1790000000.000100' : '1790000100.000100';
          p.nativeKey = `message:D1:${p.ts}`;
          p.body = 'needle thread';
        }
      },
    });
  await indexAll(db);
  const chunks = db.prepare('SELECT id,record_id FROM rag_chunks').all() as { id: number; record_id: string }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const row of chunks)
    insert.run(BigInt(row.id), vecBlob(fakeVec(row.record_id.startsWith('slack:p') ? 'needle' : 'needle thread')));
  const vector = fakeVec('needle');
  const sql: string[] = [];
  const prepare = db.prepare.bind(db);
  (db as unknown as { prepare: (s: string) => unknown }).prepare = (s: string) => {
    sql.push(s);
    return prepare(s);
  };
  try {
    // Unscoped, the 40 nearer profiles fill the pool of 30.
    expect(runRagSearch(db, 'needle', 8, 'semantic', vector).hits.map((h) => h.recordId)).not.toContain('slack:m1');
    // The vector leg alone reaches the messages behind the profiles.
    expect(
      runRagSearch(db, 'needle', 8, 'semantic', vector, 'model-unavailable', false, {})
        .hits.map((h) => h.recordId)
        .sort(),
    ).toEqual(['slack:m1', 'slack:m2']);
    sql.length = 0;
    const empty = runRagSearch(db, 'needle', 8, 'hybrid', vector, 'model-unavailable', false, {});
    expect(empty.hits.map((h) => h.recordId).sort()).toEqual(['slack:m1', 'slack:m2']);
    const vectorLeg = sql.filter((s) => s.includes('rag_vec'));
    expect(vectorLeg).toHaveLength(1);
    expect(vectorLeg[0]).toMatch(/embedding MATCH \? AND k=\?/);
    expect(vectorLeg[0]).not.toMatch(/vec_distance_L2/);
    // A narrowing scope still measures exact distance over its candidates.
    sql.length = 0;
    runRagSearch(db, 'needle', 8, 'semantic', vector, 'model-unavailable', false, { sources: ['slack'] });
    expect(sql.filter((s) => s.includes('rag_vec'))[0]).toMatch(/vec_distance_L2/);
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
});

// Value: protects=the over-fetch count is a bounded, profile-driven read on the retrieval worker's one thread, never a pass over every chunk; fails_when=the count scans rag_chunks or rag_documents, or reads past the cap; why_new=review finding on add-slack-source; seam=slackCardChunks
it('counts Slack profile chunks from slack_profiles through the chunk key, stopping at the cap', async () => {
  for (let i = 0; i < 3; i++) seedRecord(db, 'gmail', `g${i}`);
  await indexAll(db);
  expect(slackCardChunks(db)).toBe(0);
  const sql: string[] = [];
  const prepare = db.prepare.bind(db);
  (db as unknown as { prepare: (s: string) => unknown }).prepare = (s: string) => {
    sql.push(s);
    return prepare(s);
  };
  try {
    slackCardChunks(db);
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
  expect(sql).toHaveLength(1);
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all(SLACK_CARD_KNN_EXTRA_MAX) as { detail: string }[]).map(
    (r) => r.detail,
  );
  expect(plan.some((d) => /^SCAN p\b/.test(d))).toBe(true);
  expect(plan.some((d) => /^SEARCH c USING (COVERING )?INDEX \S+ \(record_id=\?\)/.test(d))).toBe(true);
  expect(plan.filter((d) => /^SCAN (c|rag_chunks|rag_documents)\b/.test(d))).toEqual([]);
  expect(sql[0]).toMatch(/LIMIT \?/);
});

// Value: protects=a group- or relationship-scoped semantic search reaches the group's records however many closer records others wrote; fails_when=the people scope stops counting as narrowing and the vector leg takes the global KNN first; why_new=the other scope tests never filter by group or relationship; seam=none
it('applies group and relationship scope before the vector candidate limit (add-contact-management)', async () => {
  await stepContactProjection(db, 'US');
  for (let i = 0; i < 60; i++)
    seedRecord(db, 'gmail', `decoy-${i}`, {
      edit: (p) => {
        if (p.source === 'gmail')
          p.participants = [{ role: 'sender', kind: 'email', value: `stranger-${i}@else.test` }];
        p.title = 'needle';
        p.body = 'needle';
      },
    });
  seedRecord(db, 'gmail', 'target', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'ana@family.test', name: 'Ana Morgan' }];
      p.title = 'needle';
      p.body = 'needle';
    },
  });
  await indexAll(db);
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  const ana = db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@family.test'")
    .pluck()
    .get() as string;
  const family = createGroup(db, 'Close family', 1);
  addToGroup(db, family.id, ana, 1);
  db.prepare("UPDATE contact_profiles SET relationship='Partner',relationship_kind='partner'").run();
  const chunks = db.prepare('SELECT id,record_id FROM rag_chunks').all() as { id: number; record_id: string }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  // Every stranger's record sits closer to the query than Ana's.
  for (const row of chunks)
    insert.run(BigInt(row.id), vecBlob(fakeVec(row.record_id === 'gmail:target' ? 'needle secondary' : 'needle')));
  const vector = fakeVec('needle');
  expect(runRagSearch(db, 'needle', 30, 'semantic', vector).hits.map((h) => h.recordId)).not.toContain('gmail:target');
  for (const scope of [{ group: 'Close family' }, { relationship: 'partner' }]) {
    expect(
      runRagSearch(db, 'needle', 8, 'semantic', vector, 'model-unavailable', false, scope).hits.map((h) => h.recordId),
    ).toEqual(['gmail:target']);
  }
});
