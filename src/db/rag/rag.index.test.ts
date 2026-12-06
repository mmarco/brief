import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { SOURCE_KINDS } from '../../source/contract';
import { getSourceRecord, putSourceRecord } from '../source/sourceRecords';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { setSourceEnabled } from '../source/sourceAccounts';
import { documentText, documentTitle, rebuildRagIndex } from './indexer';
import { drainVecCleanup, reconcileVectors, stepEmbed, type ChunkEmbedder } from './embed';
import { activateRagModel, ragModelState } from './model';
import { lexicalSearch, runRagSearch, snippet } from './search';
import { vecBlob, vecRowid } from './schema';
import { enableNomic, fakeEmbedder, fakeVec, indexAll, seedAllSources, seedRecord, withVec } from './testing';
import { allDayKey } from '../../shared/web/allDayDate';

let db: Db;
beforeEach(() => {
  db = withVec(open(':memory:'));
});
afterEach(() => db.close());
const ids = (query: string) => runRagSearch(db, query, 50, 'lexical', null).hits.map((h) => h.recordId);

describe('vec0 tables (worker start)', () => {
  it('drops the old caches and accepts a 768-float row keyed by BigInt', () => {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'semantic_vec%'").all()).toEqual([]);
    db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)').run(vecRowid(7), vecBlob(fakeVec('hello')));
    expect(db.prepare('SELECT rowid FROM rag_vec').all()).toEqual([{ rowid: 7 }]);
    expect(() =>
      db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)').run(vecRowid(8), vecBlob(new Float32Array(4))),
    ).toThrow();
  });
});

describe('document text', () => {
  it('renders every source kind from the sanitized reader, never raw payload fields', () => {
    for (const record of seedAllSources(db)) {
      const read = readRetrievalSource(db, getSourceRecord(db, record.id)!)!;
      const text = documentText(read);
      expect(text.length, record.kind).toBeGreaterThan(0);
      // An Obsidian note's vault path and minted key never reach the index.
      for (const raw of [
        'fixture-store',
        'fixture-account',
        'calendar-account:fixture',
        'cal-1',
        'nativeKey',
        '/fixture/vault',
        'note:',
      ])
        expect(text, record.kind).not.toContain(raw);
    }
    expect(SOURCE_KINDS).toHaveLength(13);
  });

  // Value: protects=a Slack record's indexed text (and so every snippet and excerpt) names its parties and never shows a raw `slack:<team>:<user>` handle; fails_when=handles are rendered as words; why_new=live-run finding on add-slack-source; seam=indexFields
  it('names Slack parties and never writes their handles into the text', () => {
    seedRecord(db, 'slack', 'image-only', {
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message') {
          p.body = '';
          p.bodyStatus = 'source-empty';
        }
      },
    });
    const text = documentText(readRetrievalSource(db, getSourceRecord(db, 'slack:image-only')!)!);
    expect(text).toContain('Ana');
    expect(text).not.toMatch(/slack:T/);
  });

  it('uses the preview when there is no body, and the card name when there is no title', () => {
    seedRecord(db, 'apple-notes', 'preview', {
      edit: (p) => {
        p.body = '';
        p.bodyStatus = 'not-downloaded';
        p.preview = 'Only the preview';
        p.title = 'Note';
      },
    });
    seedRecord(db, 'apple-contacts', 'nameless', {
      edit: (p) => {
        p.title = null;
        if (p.source === 'apple-contacts') p.displayName = 'Ana Card';
      },
    });
    const note = readRetrievalSource(db, getSourceRecord(db, 'apple-notes:preview')!)!;
    expect(documentText(note)).toContain('Only the preview');
    const card = readRetrievalSource(db, getSourceRecord(db, 'apple-contacts:nameless')!)!;
    expect(documentTitle(card)).toBe('Ana Card');
  });

  it('indexes records of every kind, keeps cards separate, and serves preview-only records', async () => {
    seedAllSources(db);
    seedRecord(db, 'apple-contacts', 'twin', {
      edit: (p) => {
        if (p.source === 'apple-contacts')
          p.identifiers = [{ kind: 'phone', label: 'home', value: '555 0199', normalizedValue: '+15555550199' }];
      },
    });
    seedRecord(db, 'google-contacts', 'twin', {
      edit: (p) => {
        if (p.source === 'google-contacts')
          p.identifiers = [{ kind: 'phone', label: 'home', value: '555 0199', normalizedValue: '+15555550199' }];
      },
    });
    await indexAll(db);
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 15 });
    expect(ids('15555550199').sort()).toEqual(['apple-contacts:twin', 'google-contacts:twin']);
  });
});

describe('indexing', () => {
  it('replaces the chunk set on an edit and leaves it alone when the text is unchanged', async () => {
    seedRecord(db, 'apple-notes', 'n', {
      edit: (p) => {
        p.body = 'alpha bravo';
      },
    });
    enableNomic(db);
    await indexAll(db, fakeEmbedder());
    const first = db.prepare('SELECT id,embedded FROM rag_chunks').all();
    seedRecord(db, 'apple-notes', 'n', {
      revision: 2,
      edit: (p) => {
        p.body = 'alpha bravo';
      },
    });
    const embedder = fakeEmbedder();
    await indexAll(db, embedder);
    expect(db.prepare('SELECT id,embedded FROM rag_chunks').all()).toEqual(first);
    expect(db.prepare('SELECT revision FROM rag_documents').get()).toEqual({ revision: 2 });
    expect(embedder.calls).toBe(0);

    seedRecord(db, 'apple-notes', 'n', {
      revision: 3,
      edit: (p) => {
        p.body = 'charlie delta';
      },
    });
    await indexAll(db, fakeEmbedder());
    expect(ids('bravo')).toEqual([]);
    expect(ids('charlie')).toEqual(['apple-notes:n']);
    expect(db.prepare('SELECT count(*) n FROM rag_vec_cleanup').get()).toEqual({ n: 1 });
    drainVecCleanup(db);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 1 });
  });

  it('keeps the old chunk set when writing the new one fails partway', async () => {
    const long = Array.from({ length: 6 }, (_, i) => `para${i} ` + 'x'.repeat(1500)).join('\n\n');
    seedRecord(db, 'apple-notes', 'n', {
      edit: (p) => {
        p.body = long;
      },
    });
    await indexAll(db);
    const before = db.prepare('SELECT id,text FROM rag_chunks ORDER BY id').all();
    expect(before.length).toBeGreaterThan(1);
    db.exec(
      "CREATE TEMP TRIGGER crash BEFORE INSERT ON rag_chunks WHEN new.seq=1 BEGIN SELECT RAISE(ABORT,'crash'); END",
    );
    seedRecord(db, 'apple-notes', 'n', {
      revision: 2,
      edit: (p) => {
        p.body = long.replace('para0', 'edited');
      },
    });
    await indexAll(db);
    expect(db.prepare('SELECT id,text FROM rag_chunks ORDER BY id').all()).toEqual(before);
    db.exec('DROP TRIGGER crash');
  });

  it('keeps retained records after a keep disconnect and drops deleted ones', async () => {
    const note = seedRecord(db, 'apple-notes', 'kept', {
      edit: (p) => {
        p.body = 'retained words';
      },
    });
    await indexAll(db);
    setSourceEnabled(db, note.account_id, false);
    await indexAll(db);
    expect(ids('retained')).toEqual(['apple-notes:kept']);
    putSourceRecord(db, { ...getSourceRecord(db, note.id)!, revision: 2, state: 'deleted' });
    db.prepare(
      "INSERT INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe) SELECT 'del',?,2,'delete',generation,'rag',1,'rag-v1' FROM source_connections WHERE account_id=?",
    ).run(note.id, note.account_id);
    await indexAll(db);
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 0 });
  });

  it('rebuild clears only the derived index and re-indexes', async () => {
    seedAllSources(db);
    await indexAll(db);
    const sources = db.prepare('SELECT * FROM source_records ORDER BY id').all();
    rebuildRagIndex(db);
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 0 });
    await indexAll(db);
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 13 });
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(sources);
  });
});

describe('all-day occurrences', () => {
  it('marks an all-day occurrence in the index and on its hit, and a timed one not', async () => {
    for (const source of ['apple-calendar', 'google-calendar'] as const) {
      seedRecord(db, source, 'holiday', {
        edit: (p) => {
          if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') return;
          p.title = `Harvest holiday ${source}`;
          p.allDay = true;
          if (p.source === 'apple-calendar') p.floating = false;
          p.start = { instant: null, date: '2026-10-03', timeZone: null };
          p.end = { instant: null, date: '2026-10-04', timeZone: null };
          p.timestamp = allDayKey('2026-10-03');
        },
      });
      seedRecord(db, source, 'meeting', {
        edit: (p) => {
          p.title = `Harvest meeting ${source}`;
        },
      });
    }
    await indexAll(db);
    const rows = db
      .prepare(
        "SELECT record_id,all_day,timestamp FROM rag_documents WHERE kind IN ('apple-calendar','google-calendar') ORDER BY 1",
      )
      .all();
    expect(rows).toEqual(
      expect.arrayContaining([
        { record_id: 'apple-calendar:holiday', all_day: 1, timestamp: allDayKey('2026-10-03') },
        { record_id: 'google-calendar:holiday', all_day: 1, timestamp: allDayKey('2026-10-03') },
        expect.objectContaining({ record_id: 'apple-calendar:meeting', all_day: 0 }),
        expect.objectContaining({ record_id: 'google-calendar:meeting', all_day: 0 }),
      ]),
    );
    const hits = new Map(runRagSearch(db, 'harvest', 50, 'lexical', null).hits.map((h) => [h.recordId, h.allDay]));
    expect(Object.fromEntries(hits)).toEqual({
      'apple-calendar:holiday': true,
      'google-calendar:holiday': true,
      'apple-calendar:meeting': false,
      'google-calendar:meeting': false,
    });
  });
});

describe('embedding', () => {
  beforeEach(async () => {
    seedRecord(db, 'apple-notes', 'n', {
      edit: (p) => {
        p.body = 'embedded text';
      },
    });
    await indexAll(db);
    enableNomic(db);
    reconcileVectors(db);
  });

  it('does not store a vector for a chunk replaced mid-batch', async () => {
    const slow: ChunkEmbedder = {
      async embed(_id, inputs) {
        seedRecord(db, 'apple-notes', 'n', {
          revision: 2,
          edit: (p) => {
            p.body = 'replaced text';
          },
        });
        await indexAll(db);
        return inputs.map((t) => fakeVec(t));
      },
    };
    expect(await stepEmbed(db, slow)).toBe(0);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 0 });
  });

  it('stores nothing when the model is disabled mid-batch', async () => {
    const disabling: ChunkEmbedder = {
      async embed(_id, inputs) {
        activateRagModel(db, null);
        return inputs.map((t) => fakeVec(t));
      },
    };
    expect(await stepEmbed(db, disabling)).toBe(0);
    expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE embedded=1').get()).toEqual({ n: 0 });
  });

  it('leaves chunks unembedded on abort and embeds them on a later step', async () => {
    const controller = new AbortController();
    const aborting: ChunkEmbedder = {
      async embed(_id, inputs) {
        controller.abort();
        return inputs.map((t) => fakeVec(t));
      },
    };
    expect(await stepEmbed(db, aborting, controller.signal)).toBe(0);
    expect(await stepEmbed(db, fakeEmbedder())).toBe(1);
  });

  it('keeps vectors across disable and re-enable, and discards them for another artifact', async () => {
    await stepEmbed(db, fakeEmbedder());
    activateRagModel(db, null);
    enableNomic(db);
    reconcileVectors(db);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 1 });
    db.prepare("UPDATE rag_model_state SET artifact_digest='other' WHERE singleton=1").run();
    reconcileVectors(db);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE embedded=1').get()).toEqual({ n: 0 });
    expect(ragModelState(db).vector_digest).toBe('other');
  });

  it('removes vectors of deleted chunks', async () => {
    await stepEmbed(db, fakeEmbedder());
    db.prepare('DELETE FROM rag_documents').run();
    expect(drainVecCleanup(db)).toBe(1);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 0 });
  });
});

describe('eligibility and results', () => {
  it("hides a deleting account's records at once and serves a retained disconnected one", async () => {
    const a = seedRecord(db, 'apple-notes', 'a', {
      edit: (p) => {
        p.body = 'shared word';
      },
    });
    seedRecord(db, 'gmail', 'b', {
      edit: (p) => {
        p.body = 'shared word';
      },
    });
    await indexAll(db);
    setSourceEnabled(db, a.account_id, false);
    expect(ids('shared').sort()).toEqual(['apple-notes:a', 'gmail:b']);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.account_id);
    expect(ids('shared')).toEqual(['gmail:b']);
  });

  it('does not serve a record edited since it was indexed', async () => {
    seedRecord(db, 'apple-notes', 'n', {
      edit: (p) => {
        p.body = 'oldword';
      },
    });
    await indexAll(db);
    seedRecord(db, 'apple-notes', 'n', {
      revision: 2,
      edit: (p) => {
        p.body = 'newword';
      },
    });
    expect(ids('oldword')).toEqual([]);
    await indexAll(db);
    expect(ids('newword')).toEqual(['apple-notes:n']);
  });

  it('returns a long record once, with its best chunk snippet', async () => {
    const body = Array.from({ length: 5 }, (_, i) => `needle section ${i} ` + 'filler '.repeat(500)).join('\n\n');
    seedRecord(db, 'apple-notes', 'long', {
      edit: (p) => {
        p.body = body;
      },
    });
    await indexAll(db);
    expect(lexicalSearch(db, 'needle', 30).length).toBeGreaterThan(1);
    const hits = runRagSearch(db, 'needle', 50, 'lexical', null).hits;
    expect(hits).toHaveLength(1);
    expect(Array.from(hits[0]!.snippet).length).toBeLessThanOrEqual(302);
    expect(hits[0]!.snippet.endsWith(' …')).toBe(true);
  });

  it('cuts snippets at a word boundary like upstream', () => {
    expect(snippet('  a   b\n c ')).toBe('a b c');
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const cut = snippet(words);
    expect(cut.endsWith(' …')).toBe(true);
    expect(words.startsWith(cut.slice(0, -2))).toBe(true);
  });
});

describe('identifiers typed as written (match-identifiers-in-search)', () => {
  it('finds a body mentioning an address or a reference by its typed form, and keeps the joined form', async () => {
    seedRecord(db, 'apple-notes', 'invoice', {
      edit: (p) => {
        p.title = 'Billing';
        p.body = 'Please send INV-2041 to ana@work.com by Friday.';
      },
    });
    seedRecord(db, 'apple-notes', 'emails', {
      edit: (p) => {
        p.title = 'Inbox';
        p.body = 'Too many emails today.';
      },
    });
    seedRecord(db, 'apple-notes', 'other', {
      edit: (p) => {
        p.title = 'Other';
        p.body = 'Nothing relevant here.';
      },
    });
    await indexAll(db);
    for (const typed of ['ana@work.com', 'ana@work.co', 'INV-2041', 'inv-20'])
      expect(ids(typed), typed).toEqual(['apple-notes:invoice']);
    expect(ids('e-mails')).toEqual(['apple-notes:emails']);
    expect(ids('bob@work.com')).toEqual([]);
  });
});
