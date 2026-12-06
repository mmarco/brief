import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_SOURCE_STATUS } from '../shared/web/sourceLifecycle';
import { open, type Db } from '../db/index';
import { indexAll, seedRecord } from '../db/rag/testing';
import { connectInProcess, type BriefToolClient } from './inProcess';
import { BRIEF_TOOL_NAMES } from './server';
import { fakeRetrieval, toolDeps } from './tools/testing';

let db: Db;
let client: BriefToolClient;
const logs: string[] = [];
beforeEach(async () => {
  db = open(':memory:');
  seedRecord(db, 'apple-notes', 'offsite', {
    edit: (p) => {
      p.title = 'Lisbon offsite';
      p.body = 'We decided on Lisbon in May.';
    },
  });
  await indexAll(db);
  const retrieval = fakeRetrieval(() => ({
    hits: [
      {
        recordId: 'apple-notes:offsite',
        accountId: 'x',
        source: 'apple-notes',
        kind: 'content',
        revision: 1,
        title: 'Lisbon offsite',
        timestamp: 100,
        allDay: false,
        context: 'work',
        bodyStatus: 'ok',
        snippet: 'We decided on Lisbon',
        score: 1,
        matchedBy: 'lexical',
        version: null,
        sourceStatus: CURRENT_SOURCE_STATUS,
      },
    ],
    modeRequested: 'hybrid',
    modeUsed: 'hybrid',
    indexing: false,
  }));
  client = await connectInProcess(toolDeps(db, retrieval), (line) => logs.push(line));
});
afterEach(async () => {
  await client.close();
  db.close();
  logs.length = 0;
});

describe('Brief MCP server through the in-process client', () => {
  it('lists exactly the nine read-only tools with input schemas', async () => {
    const tools = await client.tools();
    expect(tools).toHaveLength(9);
    expect(BRIEF_TOOL_NAMES).toContain('list_threads');
    expect(BRIEF_TOOL_NAMES).toContain('count_records');
    expect(tools.map((t) => t.name).sort()).toEqual([...BRIEF_TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).toMatchObject({ type: 'object' });
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
    }
    expect((tools.find((t) => t.name === 'search')!.inputSchema as { required?: string[] }).required).toEqual([
      'query',
    ]);
    const searchProperties = (
      tools.find((t) => t.name === 'search')!.inputSchema as { properties: Record<string, unknown> }
    ).properties;
    for (const key of ['contactId', 'role', 'mediaKind']) expect(searchProperties).toHaveProperty(key);
    expect(tools.find((t) => t.name === 'search')!.description).toMatch(/before ranking|before candidate/i);
    expect(tools.find((t) => t.name === 'search')!.description).toMatch(/\* is not a wildcard/);
    expect(tools.find((t) => t.name === 'brief_context')!.description).toMatch(/only to refresh/);
    expect(tools.find((t) => t.name === 'calendar_range')!.description).toMatch(/not UTC/);
    expect(tools.find((t) => t.name === 'list_records')!.description).toMatch(/pass a from date/);
    expect(tools.find((t) => t.name === 'list_records')!.description).toMatch(/nextCursor alone/);
    expect(tools.find((t) => t.name === 'get_record')!.description).toMatch(/attachment descriptors/);
    expect(JSON.stringify(searchProperties)).toMatch(/image|sticker/);
    // broaden-ask-tools: filters say to leave them out, and search offers people: false for topics.
    for (const key of ['contactId', 'mediaKind', 'threadId'])
      expect(JSON.stringify(searchProperties[key]), key).toMatch(/Leave it out/);
    expect(JSON.stringify(searchProperties.people)).toMatch(/topic/);
    expect(tools.find((t) => t.name === 'find_people')!.description).toMatch(/needs no Contact/);
    expect(tools.find((t) => t.name === 'get_record')!.description).toMatch(/every id you need in one call/);
    const listProperties = (
      tools.find((t) => t.name === 'list_records')!.inputSchema as { properties: Record<string, unknown> }
    ).properties;
    expect(JSON.stringify(listProperties.cursor)).toMatch(
      /original source, date, Contact, role, group, relationship, thread, reply chain, media, inbox, unread and mentionsMe filters and whole/i,
    );
    // add-ask-attention-filters: list_records and count_records take the attention filters and a reply chain; search does not.
    for (const name of ['list_records', 'count_records']) {
      const properties = (
        tools.find((t) => t.name === name)!.inputSchema as { properties: Record<string, { type?: unknown }> }
      ).properties;
      for (const key of ['replyThreadId', 'inbox', 'unread', 'mentionsMe'])
        expect(JSON.stringify(properties[key]), `${name}.${key}`).toMatch(/Leave it out/);
      for (const key of ['inbox', 'unread', 'mentionsMe'])
        expect(JSON.stringify(properties[key]), `${name}.${key}`).toMatch(/"boolean"/);
      expect(JSON.stringify(properties.unread)).toMatch(/implies inbox.*Nothing is marked read/);
      expect(JSON.stringify(properties.unread)).toMatch(
        /defaults to the last 30 days; tell the user the default was used; when the user names a period, pass from\/to/,
      );
      expect(JSON.stringify(properties.mentionsMe)).toMatch(/@here, @channel and @everyone do not count/);
      expect(JSON.stringify(properties.replyThreadId)).toMatch(/replyThreadId of a Slack record/);
    }
    for (const key of ['replyThreadId', 'inbox', 'unread', 'mentionsMe'])
      expect(searchProperties).not.toHaveProperty(key);
    const listDescription = tools.find((t) => t.name === 'list_records')!.description;
    for (const words of [
      /inbox: true/,
      /unread: true/,
      /mentionsMe: true/,
      /replyThreadId/,
      /Without inbox or unread this is not limited to Brief's Inbox/,
    ])
      expect(listDescription).toMatch(words);
    expect(tools.find((t) => t.name === 'count_records')!.description).toMatch(/inbox, unread and mentionsMe/);
    for (const name of ['list_records', 'count_records'])
      expect(tools.find((t) => t.name === name)!.description, name).toMatch(
        /unread defaults to the last 30 days; tell the user the default was used/,
      );
    expect(tools.find((t) => t.name === 'get_record')!.description).toMatch(/replyThreadId/);
    expect(tools.find((t) => t.name === 'search')!.description).toMatch(/replyThreadId/);
  });

  // Value: protects=brief-mcp-tools "Outlook Mail records in the tools" (the descriptions name Outlook Mail among the mail sources); fails_when=a description or the list_threads sources text omits Outlook Mail or miscounts the thread sources; why_new=new source kind; seam=in-process MCP client -> registered descriptions and schemas
  it('names Outlook Mail among the mail sources (add-microsoft-outlook-mail)', async () => {
    const tools = await client.tools();
    const listThreads = tools.find((t) => t.name === 'list_threads')!;
    expect(listThreads.description).toMatch(
      /^List mail threads \(Gmail, Apple Mail, Outlook Mail\), chats \(iMessage, WhatsApp; direct or group\) and Slack conversations/,
    );
    const sources = (listThreads.inputSchema as { properties: Record<string, { description?: string }> }).properties
      .sources!;
    expect(sources.description).toMatch(/outlook-mail/);
    expect(sources.description!.endsWith('Leave it out for all six.')).toBe(true);
    expect(tools.find((t) => t.name === 'get_record')!.description).toContain(
      "Apple Mail's Mailbox and Outlook Mail's Folder metadata reflect the last committed folder check.",
    );
  });

  // Value: protects=the brief-mcp-tools "Null filters" scenario through the real schema: null, false and placeholders mean "not given" and are echoed, and an unknown chain names replyThreadId; fails_when=zod refuses a null or false, or a placeholder narrows; why_new=the filters are new; seam=in-process MCP client -> zod -> tool
  it('accepts the attention filters as null, false or placeholders, and names an unknown reply chain (add-ask-attention-filters)', async () => {
    const listed = await client.call('list_records', {
      sources: ['apple-notes'],
      contactId: null,
      threadId: null,
      replyThreadId: null,
      mediaKind: null,
      unread: false,
      inbox: null,
      mentionsMe: false,
    });
    expect(listed.ok).toBe(true);
    const data = JSON.parse(listed.text);
    expect(data.records.map((r: { id: string }) => r.id)).toEqual(['apple-notes:offsite']);
    expect(data.scope).toEqual({ sources: ['apple-notes'] });
    expect(data.ignored).toEqual(['unread', 'mentionsMe']);
    const placeholder = await client.call('count_records', { groupBy: 'source', replyThreadId: 'none', inbox: false });
    expect(placeholder.ok && JSON.parse(placeholder.text)).toMatchObject({
      total: 1,
      ignored: ['replyThreadId', 'inbox'],
      scope: {},
    });
    for (const name of ['list_records', 'count_records']) {
      const unknown = await client.call(name, { groupBy: 'source', replyThreadId: 'rt:0000000000000000' });
      expect(unknown.ok, name).toBe(false);
      expect(unknown.text, name).toMatch(/^replyThreadId: no such Slack reply chain.*Slack record/);
    }
  });

  it('accepts null for every optional filter of search and list_records (broaden-ask-tools)', async () => {
    const tools = await client.tools();
    for (const name of ['search', 'list_records', 'list_threads', 'count_records']) {
      const schema = tools.find((t) => t.name === name)!.inputSchema as {
        properties: Record<string, unknown>;
        required?: string[];
      };
      for (const [key, property] of Object.entries(schema.properties)) {
        if (schema.required?.includes(key)) continue;
        expect(JSON.stringify(property), `${name}.${key}`).toMatch(/"null"/);
      }
    }
    // The 2026-10-03 call shape, with nulls the way strict schemas send them.
    const out = await client.call('search', {
      query: 'Lisbon',
      contactId: 'none',
      role: 'any',
      k: null,
      sources: null,
      from: null,
    });
    expect(out.ok).toBe(true);
    expect(JSON.parse(out.text).ignored).toEqual(['contactId', 'role']);
    const listed = await client.call('list_records', { contactId: null, mediaKind: null, cursor: null, limit: null });
    expect(listed.ok).toBe(true);
  });

  it('marks every tool read-only and not destructive', async () => {
    // Annotations travel with tools/list; the ToolDefinition view drops them, so list raw.
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createBriefMcpServer } = await import('./server');
    const server = createBriefMcpServer(toolDeps(db));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const raw = new Client({ name: 't', version: '1' });
    await Promise.all([server.connect(b), raw.connect(a)]);
    const { tools } = await raw.listTools();
    for (const tool of tools)
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    await raw.close();
    await server.close();
  });

  it('calls each tool and returns JSON text plus the records it sent', async () => {
    const searched = await client.call('search', { query: 'Lisbon' });
    expect(searched.ok).toBe(true);
    expect(JSON.parse(searched.text).records[0]).toMatchObject({
      id: 'apple-notes:offsite',
      cite: '{{cite:content:apple-notes:offsite}}',
    });
    expect(searched.sent.map((s) => s.sentAs)).toEqual(['snippet']);

    const read = await client.call('get_record', { ids: ['apple-notes:offsite'] });
    expect(JSON.parse(read.text).records[0].text).toContain('Lisbon in May');
    expect(read.sent.map((s) => s.sentAs)).toEqual(['whole']);

    for (const [name, args] of [
      ['brief_context', {}],
      ['list_records', {}],
      ['list_threads', {}],
      ['count_records', { groupBy: 'source' }],
      ['find_people', { query: 'Ana' }],
      ['get_contact', { contactId: 'nobody' }],
      ['calendar_range', { from: '2026-09-01', to: '2026-09-02' }],
    ] as const) {
      const out = await client.call(name, args);
      expect(typeof out.text, name).toBe('string');
      expect(out.ok, name).toBe(name !== 'get_contact');
    }
  });

  it('refuses invalid arguments with an error naming them, without running the tool', async () => {
    const out = await client.call('search', { query: 'x', k: 500 });
    expect(out.ok).toBe(false);
    expect(out.text).toMatch(/k/);
    expect(out.sent).toEqual([]);
    expect((await client.call('get_record', {})).ok).toBe(false);
    // broaden-ask-tools: the batch limit counts ids, and is refused before anything is read.
    const tooMany = await client.call('get_record', { ids: Array.from({ length: 21 }, (_, i) => `gmail:${i}`) });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.text).toMatch(/ids/);
    expect((await client.call('search', { query: 'x', mediaKind: 'imaginary' })).text).toMatch(/mediaKind/);
  });

  it('turns an unexpected failure into an error result and logs no record text', async () => {
    db.exec('DROP TABLE rag_documents');
    const out = await client.call('list_records', {});
    expect(out).toEqual({ ok: false, text: expect.stringContaining('failed unexpectedly'), sent: [] });
    // broaden-ask-tools: an error names what to do instead, never "try again".
    expect(out.text).toMatch(/another tool/);
    expect(out.text).not.toMatch(/try again/i);
    expect(logs).toEqual(['[mcp] list_records failed: SqliteError']);
  });
});

describe('no error invites repeating the same call (broaden-ask-tools)', () => {
  it('has no "try again" in any Ask tool or loop source text', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(__dirname, 'tools');
    const files = [
      ...readdirSync(dir)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
        .map((f) => join(dir, f)),
      join(__dirname, 'server.ts'),
      join(__dirname, 'inProcess.ts'),
      join(__dirname, '..', 'ask', 'runner.ts'),
    ];
    for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/try again/i);
  });

  it('names the tools that keep working when search is unavailable', async () => {
    const { SEARCH_UNAVAILABLE } = await import('./tools/search');
    expect(SEARCH_UNAVAILABLE).toMatch(/list_records.*count_records/);
  });
});
