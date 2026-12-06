import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { briefContext, TOOL_GUIDE } from './context';
import { ASK_TOOL_RULES } from '../../shared/web/askPrompt';
import { BRIEF_TOOL_NAMES } from '../server';
import { fakeRetrieval, toolDeps } from './testing';
import type { SourcePayload } from '../../source/contract';
import { allDayKey } from '../../shared/web/allDayDate';
import { activateOutlookMail } from '../../db/outlook-mail/outlookMailAccounts';
import { upsertMicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import { microsoftAccountKey } from '../../source/accountKeys';
import { insertCreatedContact } from '../../db/contacts/contactProfiles';
import { createGroup, setContactGroupPresentation } from '../../db/contacts/contactGroups';
import { createGroupSuggestionRun, publishGroupSuggestions } from '../../db/contacts/contactGroupSuggestions';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const at = (ms: number) => (p: SourcePayload) => {
  const any = p as unknown as Record<string, unknown>;
  for (const k of ['timestamp', 'sentAt', 'receivedAt']) if (k in any) any[k] = ms;
};

it('reports the date, zone, accounts with counts and newest times, indexing and semantic state, and no record text', async () => {
  seedRecord(db, 'gmail', 'a', {
    edit: (p) => {
      at(Date.parse('2026-09-20T12:00:00Z'))(p);
      p.body = 'SECRET BODY TEXT';
    },
  });
  seedRecord(db, 'gmail', 'b', { edit: at(Date.parse('2026-09-21T12:00:00Z')) });
  seedRecord(db, 'imessage', 'c', { edit: at(Date.parse('2026-09-19T12:00:00Z')) });
  await indexAll(db);
  const out = await briefContext(
    toolDeps(
      db,
      fakeRetrieval(
        () => {
          throw Error('unused');
        },
        { semantic: 'disabled' },
      ),
    ),
  );
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.data).toMatchObject({
    now: '2026-09-22T10:00:00-04:00',
    timeZone: 'America/New_York',
    indexing: false,
    semanticSearch: 'disabled',
  });
  expect(out.data.accounts).toEqual([
    { source: 'gmail', account: 'gmail', connected: false, records: 2, newest: '2026-09-21T08:00:00-04:00' },
    { source: 'imessage', account: 'imessage', connected: false, records: 1, newest: '2026-09-19T08:00:00-04:00' },
  ]);
  expect(JSON.stringify(out.data)).not.toContain('SECRET');
  expect(out.sent).toEqual([]);
});

it('reports a calendar account whose newest record is all-day with that date', async () => {
  seedRecord(db, 'apple-calendar', 'holiday', {
    edit: (p) => {
      if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') return;
      Object.assign(p, {
        title: 'Founders day',
        allDay: true,
        timestamp: allDayKey('2026-10-03'),
        start: { instant: null, date: '2026-10-03', timeZone: null },
        end: { instant: null, date: '2026-10-04', timeZone: null },
      });
      if (p.source === 'apple-calendar') p.floating = false;
    },
  });
  await indexAll(db);
  const out = await briefContext(
    toolDeps(
      db,
      fakeRetrieval(
        () => {
          throw Error('unused');
        },
        { semantic: 'disabled' },
      ),
    ),
  );
  expect(out.ok && out.data.accounts).toEqual([
    { source: 'apple-calendar', account: 'apple-calendar', connected: false, records: 1, newest: '2026-10-03' },
  ]);
});

it('says there is nothing to search with no account, and semantic is unavailable without the worker', async () => {
  const out = await briefContext(toolDeps(db));
  expect(out.ok && out.data).toMatchObject({
    accounts: [],
    note: expect.stringContaining('nothing to search'),
    semanticSearch: 'unavailable',
  });
});

it('hides an account being deleted', async () => {
  const r = seedRecord(db, 'gmail', 'a');
  await indexAll(db);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(r.account_id);
  const out = await briefContext(toolDeps(db));
  expect(out.ok && out.data.accounts).toEqual([]);
});

it('describes every other tool, and says search finds people too (align-ask-tool-guidance)', () => {
  expect(Object.keys(TOOL_GUIDE).sort()).toEqual(BRIEF_TOOL_NAMES.filter((name) => name !== 'brief_context').sort());
  expect(TOOL_GUIDE.search).toMatch(/people/);
  expect(TOOL_GUIDE.search).toMatch(/as written/);
  expect(TOOL_GUIDE.search).toMatch(/Scope before ranking/);
  expect(TOOL_GUIDE.search).toMatch(/never typed into the query/);
  expect(TOOL_GUIDE.search).toMatch(/recent records pass a from date/);
  expect(TOOL_GUIDE.calendar_range).toMatch(/not UTC/);
  expect(TOOL_GUIDE.list_records).toMatch(/from date for recent records/);
  expect(TOOL_GUIDE.list_records).toMatch(/nextCursor with cursor alone/);
  expect(TOOL_GUIDE.get_record).toMatch(/attachment kind and availability/);
  // broaden-ask-tools: the guide covers threads, counts, batches and topic searches.
  expect(TOOL_GUIDE.get_record).toMatch(/up to 20 ids in one call/);
  expect(TOOL_GUIDE.search).toMatch(/people is false/);
  expect(TOOL_GUIDE.list_records).toMatch(/threadId.*whole: true/);
  expect(TOOL_GUIDE.list_threads).toMatch(/group chat/);
  expect(TOOL_GUIDE.count_records).toMatch(/who most/);
  // add-ask-attention-filters: unread's default window is named, with how to replace it.
  for (const tool of ['list_records', 'count_records'])
    expect(TOOL_GUIDE[tool], tool).toMatch(
      /unread defaults to the last 30 days; tell the user the default was used; when the user names a period, pass from\/to/,
    );
  expect(TOOL_GUIDE.find_people).toMatch(/need no Contact/);
});

// Value: protects=brief-mcp-tools "Outlook Mail records in the tools" (brief_context lists each connected Outlook Mail account with its source kind, and the guide names Outlook Mail's folder); fails_when=the account is missing, labelled by its key or the guide omits Outlook Mail; why_new=new source kind; seam=none
it('lists a connected Outlook Mail account by its address, and the guide names its folder (add-microsoft-outlook-mail)', async () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const key = microsoftAccountKey(tenantId, 'me@contoso.com');
  upsertMicrosoftAccount(
    db,
    { key, address: 'me@contoso.com', tenantId, type: 'work', tenantDomain: 'contoso.com', homeAccountId: 'home' },
    [],
    1,
  );
  const outlook = activateOutlookMail(db, key, 'me@contoso.com', 0);
  seedRecord(db, 'outlook-mail', 'o1', { accountId: outlook.id, edit: at(Date.parse('2026-09-21T12:00:00Z')) });
  await indexAll(db);
  const out = await briefContext(toolDeps(db));
  expect(out.ok && out.data.accounts).toEqual([
    {
      source: 'outlook-mail',
      account: 'me@contoso.com',
      connected: true,
      records: 1,
      newest: '2026-09-21T08:00:00-04:00',
    },
  ]);
  expect(TOOL_GUIDE.get_record).toContain(
    "Apple Mail's Mailbox and Outlook Mail's Folder metadata reflect the last committed folder check.",
  );
});

it('tells the model what an Obsidian note is (add-obsidian-source)', () => {
  expect(TOOL_GUIDE.search).toMatch(/Obsidian notes .* user's own writing/);
  expect(TOOL_GUIDE.search).toMatch(/links connect notes and never people/);
  expect(TOOL_GUIDE.search).toMatch(/missing from its vault is still returned, labelled Deleted at source/);
  expect(TOOL_GUIDE.search).toMatch(/excluded in Obsidian is not returned/);
  expect(TOOL_GUIDE.get_record).toMatch(/record id to read next/);
});

// complete-uat-ws05-search-drive D9 (REV-17): the model learns Drive reads are explicit and sent to its backend.
describe('Drive reads in the guidance', () => {
  it('guide says Drive reads are explicit', () => {
    expect(TOOL_GUIDE['get_record']).toContain('read_files');
    expect(ASK_TOOL_RULES).toContain('read_files: true when the user asks to read that file');
  });
  it('guide no longer says metadata-only', () => {
    for (const text of [TOOL_GUIDE['search']!, TOOL_GUIDE['get_record']!, TOOL_GUIDE['list_records']!, ASK_TOOL_RULES])
      expect(text).not.toMatch(/metadata only/);
  });
});

// refresh-people-and-suggest-groups D9: the read-only Ask surface is unchanged.
it('lists only committed Groups: a pending suggestion is not one, and pins or archive never hide a Group from Ask', async () => {
  const ana = db.transaction(() => insertCreatedContact(db, { name: 'Ana' }, 1))().contactId;
  const bo = db.transaction(() => insertCreatedContact(db, { name: 'Bo' }, 1))().contactId;
  const evidence = seedRecord(db, 'gmail', 'evidence');
  const runId = createGroupSuggestionRun(
    db,
    { trigger: 'automatic', promptHash: 'h', promptRevision: 0, route: 'llamacpp:default', settingsGeneration: 1 },
    1,
  );
  publishGroupSuggestions(
    db,
    {
      runId,
      promptHash: 'h',
      promptRevision: 0,
      coverage: {
        windowDays: 90,
        windowFrom: 0,
        windowTo: 1,
        eligibleConversations: 1,
        selectedConversations: 1,
        selectedRecords: 1,
        omittedRecords: 0,
        truncatedRecords: 0,
        textCodePoints: 1,
        textLimited: false,
        candidateContacts: 2,
        omittedCandidates: 0,
        importingAccounts: 0,
        partial: false,
      },
      suggestions: [
        { name: 'Pending idea', reason: 'r', memberIds: [ana, bo], evidence: [{ recordId: evidence.id, revision: 1 }] },
      ],
    },
    1,
  );
  const archived = createGroup(db, 'Recruiters', 1);
  setContactGroupPresentation(db, { groupId: archived.id, archived: true, favorite: true }, 2);
  const out = await briefContext(
    toolDeps(
      db,
      fakeRetrieval(
        () => {
          throw Error('unused');
        },
        { semantic: 'disabled' },
      ),
    ),
  );
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const groups = (out.data as unknown as { groups: Array<Record<string, unknown>> }).groups;
  expect(groups.map((g) => g.name)).toEqual(['Recruiters']);
  // The same fields as before: no presentation or suggestion field reaches the model.
  expect(Object.keys(groups[0]!).sort()).toEqual([
    'attention',
    'level',
    'members',
    'name',
    'origin',
    'readOnly',
    'scopeName',
  ]);
});

it('says when a message waits in Needs your attention, with no wait of its own for By priority (add-inbox-priorities D14)', async () => {
  const out = await briefContext(
    toolDeps(
      db,
      fakeRetrieval(
        () => {
          throw Error('unused');
        },
        { semantic: 'disabled' },
      ),
    ),
  );
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const note = (out.data as unknown as { groupsNote: string }).groupsNote;
  expect(note).toContain(
    "An incoming message waits in Needs your attention when no Never applies, no Done mark covers it, and either an Always setting (sender, conversation, star or message type) applies with no later reply, or priority matching is on and it matches an active priority on the user's Priorities page; a reply does not end a priority match. By priority (attention `priorities`) adds no wait of its own. A Done mark hides a message that would otherwise wait from every section. These tools cannot verify the Prioritized sections.",
  );
  expect(note).not.toContain('currently joins');
  expect(note).not.toContain('By priority alone does not');
  expect(note).not.toContain('By priority puts a message');
});
