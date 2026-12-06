/**
 * retain-deleted-source-records, plan section 10 (brief-mcp-tools delta): what Ask's tools tell the model about
 * retained and purged records.
 *
 * A record proven deleted at source stays readable through every record tool, labelled Deleted at source with the
 * acquired version its text is; a record deleted from Brief is not found anywhere and contributes to no count; counts
 * and thread listings report historical totals with the Deleted at source subtotal apart, while Inbox filters count
 * current records only. Contact facts stay current: a deleted record is not current activity. Every case runs the
 * real pipeline (RetentionFixture: ingestion, the search index and Contact projectors, the purge owner) and the real
 * tools.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import type { SourcePayload } from '../../source/contract';
import { getCurrentSourceVersion } from '../../db/source/sourceVersions';
import { runRagSearch } from '../../db/rag/search';
import { ragIndexing } from '../../db/rag/indexer';
import { fakeRetrieval, TEST_NOW, toolDeps } from './testing';
import { BRIEF_TOOL_NAMES } from '../server';
import type { ToolDeps, ToolOutcome } from './types';
import { search, SEARCH_DESCRIPTION } from './search';
import { listRecordsTool, LIST_RECORDS_DESCRIPTION } from './listRecords';
import { getRecords, GET_RECORD_DESCRIPTION } from './getRecord';
import { countRecordsTool, COUNT_RECORDS_DESCRIPTION } from './counts';
import { listThreadsTool, LIST_THREADS_DESCRIPTION } from './threads';
import { briefContext, CONTEXT_DESCRIPTION, TOOL_GUIDE } from './context';
import { findPeopleTool, getContactTool, GET_CONTACT_DESCRIPTION } from './people';
import { ASK_SAFETY_PREAMBLE, ASK_TOOL_RULES } from '../../shared/web/askPrompt';

let h: RetentionFixture;
beforeEach(() => {
  h = createRetentionFixture('gmail', { now: () => TEST_NOW });
});
afterEach(() => h.close());

const SECRET = 'quokkasecret';
const THREAD = 'thread-retained';

/** Deliver `text` for `key` in one mail thread at `timestamp` (each delivery is an acquired version). */
function deliver(key: string, text: string, timestamp: number): void {
  h.deliver(key, text);
  const payload = { ...h.payload(key), threadId: THREAD, timestamp, sentAt: timestamp, receivedAt: timestamp };
  h.send([{ type: 'upsert', payload: payload as SourcePayload }]);
}

/**
 * Three Inbox messages in one thread with one party: `a` (newest) is retained Deleted at source after two versions,
 * `b` is current, `c` (oldest) holds SECRET and is deleted from Brief.
 */
async function corpus(): Promise<{ a: string; b: string; c: string }> {
  deliver('a', 'needle alpha first draft', 3_000);
  deliver('a', 'needle alpha final words', 3_000);
  deliver('b', 'needle bravo current', 2_000);
  deliver('c', `needle charlie ${SECRET}`, 1_000);
  h.proveDeletion('a');
  await h.drainProjection();
  const c = h.recordId('c');
  await h.purge(getCurrentSourceVersion(h.db, c)!);
  return { a: h.recordId('a'), b: h.recordId('b'), c };
}

function deps(): ToolDeps {
  // The real engine over the fixture's profile (lexical: no embedding model in tests).
  const engine = fakeRetrieval((request) =>
    runRagSearch(
      h.db,
      request.query,
      request.k ?? 8,
      request.mode ?? 'hybrid',
      null,
      'model-unavailable',
      ragIndexing(h.db),
      request.scope,
    ),
  );
  return toolDeps(h.db, engine);
}

type Rec = { id: string; sourceStatus?: { state: string; label?: string }; version?: { recordId: string } };

function data(outcome: ToolOutcome): Record<string, unknown> {
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.data;
}
const records = (outcome: ToolOutcome): Rec[] => data(outcome)['records'] as Rec[];

describe('record tools label retained history and never return purged records', () => {
  it('search returns the retained record once, labelled with the version its text is; current records carry no label', async () => {
    const { a, b, c } = await corpus();
    const out = await search(deps(), { query: 'needle', people: false });
    const hits = records(out);
    expect(hits.map((r) => r.id).sort()).toEqual([a, b].sort());
    const retained = hits.find((r) => r.id === a)!;
    expect(retained.sourceStatus?.state).toBe('deleted-at-source');
    expect(retained.sourceStatus?.label).toBe('Deleted at source');
    expect(retained.version?.recordId).toBe(a);
    expect(retained.version).toEqual(getCurrentSourceVersion(h.db, a));
    expect(hits.find((r) => r.id === b)).not.toHaveProperty('sourceStatus');
    // The snippet is the latest retained text only, and what was sent binds that version.
    expect(JSON.stringify(out)).toContain('final words');
    expect(JSON.stringify(out)).not.toContain('first draft');
    expect(out.ok && out.sent.find((s) => s.entry.contentId === a)?.version).toEqual(retained.version);
    expect(hits.map((r) => r.id)).not.toContain(c);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('list_records lists the retained record labelled, snippet and whole pages alike; Inbox lists current only', async () => {
    const { a, b, c } = await corpus();
    for (const whole of [false, true]) {
      const out = await listRecordsTool(deps(), { sources: ['gmail'], whole });
      expect(records(out).map((r) => r.id)).toEqual([a, b]);
      expect(records(out)[0]).toMatchObject({
        sourceStatus: { state: 'deleted-at-source', label: 'Deleted at source' },
        version: getCurrentSourceVersion(h.db, a),
      });
      expect(records(out)[1]).not.toHaveProperty('sourceStatus');
      expect(JSON.stringify(out)).not.toContain(SECRET);
      expect(JSON.stringify(out)).not.toContain(c);
    }
    const inbox = await listRecordsTool(deps(), { sources: ['gmail'], inbox: true });
    expect(records(inbox).map((r) => r.id)).toEqual([b]);
  });

  it('get_record keeps the order given, returns the retained record labelled and reports the purged one not found', async () => {
    const { a, b, c } = await corpus();
    const out = await getRecords(deps(), { ids: [b, c, a, 'unknown-id'] });
    expect(records(out).map((r) => r.id)).toEqual([b, a]);
    expect(records(out)[1]).toMatchObject({
      sourceStatus: { state: 'deleted-at-source', label: 'Deleted at source' },
      version: getCurrentSourceVersion(h.db, a),
    });
    expect(records(out)[0]).not.toHaveProperty('sourceStatus');
    expect(data(out)['notFound']).toEqual([c, 'unknown-id']);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    // Only the purged record: a not-found error result, with no source payload.
    const alone = await getRecords(deps(), { ids: [c] });
    expect(alone.ok).toBe(false);
    expect(JSON.stringify(alone)).not.toContain(SECRET);
  });

  it('count_records counts each record once with the Deleted at source subtotal; Inbox counts current records only', async () => {
    await corpus();
    const all = data(await countRecordsTool(deps(), { groupBy: 'source' }));
    expect(all).toMatchObject({ total: 2, deletedAtSource: 1 });
    const inbox = data(await countRecordsTool(deps(), { groupBy: 'source', inbox: true }));
    expect(inbox).toMatchObject({ total: 1, deletedAtSource: 0 });
  });

  it('list_threads counts the retained record once, apart, and never the purged one', async () => {
    await corpus();
    const out = await listThreadsTool(deps(), { sources: ['gmail'] });
    const threads = data(out)['threads'] as Array<Record<string, unknown>>;
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ records: 2, deletedAtSource: 1 });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('brief_context reports the account total with its Deleted at source subtotal, the purged record counted nowhere', async () => {
    await corpus();
    const accounts = data(await briefContext(deps()))['accounts'] as Array<Record<string, unknown>>;
    expect(accounts).toEqual([expect.objectContaining({ records: 2, deletedAtSource: 1 })]);
  });

  it('Contact facts stay current: a deleted record is not the last interaction, and nothing of the purged one remains', async () => {
    const { b } = await corpus();
    const people = data(await findPeopleTool(deps(), { query: 'a@example.test' }))['people'] as Array<{
      contactId: string;
    }>;
    expect(people.length).toBeGreaterThan(0);
    const contact = await getContactTool(deps(), { contactId: people[0]!.contactId });
    const facts = data(contact) as { lastInteraction: string | null };
    const bOut = data(await getRecords(deps(), { ids: [b] }));
    expect(facts.lastInteraction).toBe((bOut['records'] as Array<{ date: string }>)[0]!.date);
    expect(JSON.stringify(contact)).not.toContain(SECRET);
  });

  it('stays the same nine read-only tools', () => {
    expect(BRIEF_TOOL_NAMES).toHaveLength(9);
  });
});

describe('the model is told what retained and deleted records mean (brief-mcp-tools: tool guidance)', () => {
  it('every record tool says a Deleted at source record is historical and a Deleted from Brief one is gone', () => {
    for (const [name, text] of Object.entries({
      search: SEARCH_DESCRIPTION,
      list_records: LIST_RECORDS_DESCRIPTION,
      get_record: GET_RECORD_DESCRIPTION,
    })) {
      expect(text, name).toMatch(/labelled sourceStatus Deleted at source/);
      expect(text, name).toMatch(/historical/);
      expect(text, name).toMatch(/deleted from Brief/i);
      // The retired rule (deleted WhatsApp messages and removed notes excluded) is gone.
      expect(text, name).not.toMatch(
        /deleted WhatsApp messages (and|are) .*excluded|removed from (its|their) (Obsidian )?vault/i,
      );
    }
    // A not-found id is not returned in place of a record: its id is listed under notFound.
    expect(GET_RECORD_DESCRIPTION).toMatch(/is not returned: its id is listed under notFound \(in the order given\)/);
    expect(GET_RECORD_DESCRIPTION).not.toMatch(/in its place/);
    // The search guide states the general retained-record rule, not only Obsidian's.
    expect(TOOL_GUIDE['search']).toMatch(
      /A record whose source proved it deleted is still returned once, as its last acquired version labelled sourceStatus Deleted at source: historical/,
    );
    expect(TOOL_GUIDE['search']).toMatch(/a record deleted from Brief is never returned/);
    for (const [name, text] of Object.entries({
      count_records: COUNT_RECORDS_DESCRIPTION,
      list_threads: LIST_THREADS_DESCRIPTION,
      brief_context: CONTEXT_DESCRIPTION,
      count_guide: TOOL_GUIDE['count_records']!,
      threads_guide: TOOL_GUIDE['list_threads']!,
    }))
      expect(text, name).toMatch(/deletedAtSource/);
    expect(COUNT_RECORDS_DESCRIPTION).toMatch(/inbox, unread and mentionsMe count current records only/);
    expect(GET_CONTACT_DESCRIPTION).toMatch(/deleted at source is not current activity/);
    expect(TOOL_GUIDE['get_record']).toMatch(/Deleted at source .*notFound/);
  });

  it('the fixed Ask rules separate historical, current, purged and incomplete evidence, and preserved prose from source', () => {
    for (const rule of [
      'Deleted at source',
      'never present it as current',
      'report them apart as deletedAtSource',
      'the exact version you were sent then',
      'get_record reads the current local content',
      'Deleted from Brief (deletedFromBrief)',
      'cannot be read or reconstructed',
      'generated conversation text, not renewed access to the record',
      'do not prove that a record never existed or was deleted',
    ])
      expect(ASK_TOOL_RULES).toContain(rule);
    expect(ASK_TOOL_RULES).not.toMatch(/Tools exclude WhatsApp messages deleted/);
    expect(ASK_SAFETY_PREAMBLE).toContain("a record's text quoted in an earlier answer is that answer's words");
  });
});
