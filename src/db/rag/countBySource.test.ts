/** Keyword-match counts per source for the Search page's tabs (add-search-source-filters). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { vi } from 'vitest';
import { indexAll, seedRecord } from './testing';
import { countBySource, lexicalSearch } from './search';
import type { SourcePayload } from '../../source/contract';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

// Value: protects=tab counts are records (not chunks), current and eligible only, and agree with the keyword leg; fails_when=count joins skip eligibility or count chunks; why_new=new function; seam=none
it('counts each matching current, eligible record once per source, as the keyword leg finds them', async () => {
  seedRecord(db, 'gmail', 'long', {
    edit: (p) => {
      p.title = 'budget';
      p.body = Array.from({ length: 400 }, () => 'budget line').join('\n\n');
    },
  });
  seedRecord(db, 'gmail', 'short', {
    edit: (p) => {
      p.title = 'budget v3';
      p.body = 'budget';
    },
  });
  seedRecord(db, 'imessage', 'chat', {
    edit: (p) => {
      p.body = 'the budget is locked';
    },
  });
  seedRecord(db, 'apple-notes', 'other', {
    edit: (p) => {
      p.title = 'lunch';
      p.body = 'ramen';
    },
  });
  const gone = seedRecord(db, 'gmail', 'gone', {
    edit: (p) => {
      p.title = 'budget';
      p.body = 'budget';
    },
  });
  await indexAll(db);
  expect(db.prepare("SELECT count(*) FROM rag_chunks WHERE record_id='gmail:long'").pluck().get()).toBeGreaterThan(1);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
  expect(countBySource(db, 'budget')).toEqual({ counts: { gmail: 2, imessage: 1 }, capped: [] });
  // A record whose indexed text is behind its current revision is not counted until reindexed.
  db.prepare("UPDATE source_records SET revision=revision+1 WHERE id='imessage:chat'").run();
  expect(countBySource(db, 'budget')).toEqual({ counts: { gmail: 2 }, capped: [] });
  db.prepare("UPDATE source_records SET revision=revision-1 WHERE id='imessage:chat'").run();
  const lexical = new Set(lexicalSearch(db, 'budget', 1000).map((h) => h.recordId));
  expect(lexical).toEqual(new Set(['gmail:long', 'gmail:short', 'imessage:chat']));
});

// Value: protects=an Outlook message outside the held folders never inflates the Mail tab (add-microsoft-outlook-mail); fails_when=countBySource skips Outlook's held rule; why_new=carried from task 7.3; seam=none
it('counts a held Outlook message and not one outside the held folders', async () => {
  const edit = (p: SourcePayload) => {
    p.title = 'budget';
    p.body = 'budget';
  };
  seedRecord(db, 'outlook-mail', 'held', { edit });
  seedRecord(db, 'outlook-mail', 'junk', {
    edit,
    folder: { id: 'f-junk', role: 'junkemail', name: 'Junk Email', held: false },
  });
  await indexAll(db);
  expect(countBySource(db, 'budget')).toEqual({ counts: { 'outlook-mail': 1 }, capped: [] });
});

// Value: protects=a quoted phrase keeps only records holding it, in the keyword leg and in the tab counts (REV-29); fails_when=quotes are punctuation again or counts use a different expression; why_new=quoted phrases are new; seam=none
it('phrase excludes separated words and counts follow the phrase', async () => {
  const body = (text: string) => (p: SourcePayload) => {
    p.title = 'note';
    p.body = text;
  };
  seedRecord(db, 'gmail', 'exact', { edit: body('the budget review is on Friday') });
  seedRecord(db, 'gmail', 'apart', { edit: body('a budget for the review') });
  seedRecord(db, 'gmail', 'reversed', { edit: body('please review the budget') });
  seedRecord(db, 'gmail', 'single', { edit: body('the budget only') });
  await indexAll(db);
  expect(lexicalSearch(db, '"budget review"', 1000).map((h) => h.recordId)).toEqual(['gmail:exact']);
  expect(countBySource(db, '"budget review"')).toEqual({ counts: { gmail: 1 }, capped: [] });
  // Unquoted stays broad.
  expect(countBySource(db, 'budget review')).toEqual({ counts: { gmail: 4 }, capped: [] });
});

it('counts nothing for an empty or punctuation-only query', async () => {
  seedRecord(db, 'gmail', 'a');
  await indexAll(db);
  expect(countBySource(db, '')).toEqual({ counts: {}, capped: [] });
  expect(countBySource(db, '!!!')).toEqual({ counts: {}, capped: [] });
});

// Value: protects=one counting pass stops at a shared cap and marks every tab a lower bound, still once per record; fails_when=the LIMIT is dropped, applied to chunks, or capped per source; why_new=the cap is new; seam=none
it('stops one pass at the shared cap and marks every counted source as a lower bound, counting records not chunks', async () => {
  for (let i = 0; i < 4; i++)
    seedRecord(db, 'gmail', `m${i}`, {
      edit: (p) => {
        p.title = 'budget';
        p.body = Array.from({ length: 50 }, () => 'budget line').join('\n\n');
      },
    });
  seedRecord(db, 'imessage', 'one', {
    edit: (p) => {
      p.body = 'budget';
    },
  });
  seedRecord(db, 'apple-contacts', 'card', {
    edit: (p) => {
      if (p.source === 'apple-contacts') {
        p.displayName = 'Budget Desk';
        p.title = 'Budget Desk';
      }
    },
  });
  await indexAll(db);
  // Five matching records (the card is never counted): a cap of five reads them all exactly.
  expect(countBySource(db, 'budget', 5)).toEqual({ counts: { gmail: 4, imessage: 1 }, capped: [] });
  const capped = countBySource(db, 'budget', 3);
  // It stops one record past the cap: what it saw is real, and every tab is a lower bound.
  expect(Object.values(capped.counts).reduce((sum, n) => sum + (n ?? 0), 0)).toBe(4);
  expect(capped.capped).toEqual(expect.arrayContaining(['gmail', 'imessage', 'apple-mail', 'google-drive']));
  expect(capped.capped).not.toContain('apple-contacts');
});

// Value: protects=a few very long documents also stop the pass at the chunk cap and read as lower bounds; fails_when=only records are capped; why_new=the chunk cap is new; seam=none
it('stops at the chunk cap too, so long documents cannot stretch the pass', async () => {
  seedRecord(db, 'gmail', 'long', {
    edit: (p) => {
      p.title = 'budget';
      p.body = Array.from({ length: 800 }, () => 'budget line').join('\n\n');
    },
  });
  await indexAll(db);
  const chunks = db.prepare("SELECT count(*) FROM rag_chunks WHERE record_id='gmail:long'").pluck().get() as number;
  expect(chunks).toBeGreaterThan(1);
  expect(countBySource(db, 'budget', 5000, chunks + 10)).toEqual({ counts: { gmail: 1 }, capped: [] });
  const stopped = countBySource(db, 'budget', 5000, 1);
  expect(stopped.counts).toEqual({ gmail: 1 });
  expect(stopped.capped).toContain('gmail');
});

// Value: protects=a database failure surfaces instead of reading as zero matches; fails_when=countBySource swallows errors; why_new=the catch-all was removed on purpose; seam=none
it('lets a database error propagate rather than reporting zero', () => {
  const failing = {
    prepare: vi.fn(() => {
      throw new Error('SQLITE_IOERR');
    }),
  } as unknown as Db;
  expect(() => countBySource(failing, 'budget')).toThrow('SQLITE_IOERR');
});
