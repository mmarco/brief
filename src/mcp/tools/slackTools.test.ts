/**
 * Slack in the Ask tools (add-slack-source, brief-mcp-tools "Slack records in
 * tool results"): a conversation is a thread, files are attachment facts, a
 * reply names its imported parent, and Slack's profile cards fold into
 * Contacts instead of coming back as records unless a card source is named.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { countBySource, runRagSearch } from '../../db/rag/search';
import { searchCurrentSources } from '../../db/search';
import { party, slackMessage, slackTs, ME, TEAM, type MessageSpec } from '../../db/testing/slack';
import { listThreadsTool } from './threads';
import { listRecordsTool } from './listRecords';
import { countRecordsTool } from './counts';
import { findPeopleTool } from './people';
import { getRecords } from './getRecord';
import { search } from './search';
import { briefContext } from './context';
import { fakeRetrieval, toolDeps } from './testing';
import type { SourcePayload, SourcePayloads } from '../../source/contract';

let db: Db;
beforeEach(async () => {
  db = open(':memory:');
  await stepContactProjection(db, 'US');
});
afterEach(() => db.close());

/** Replaces the fixture payload wholesale (seedRecord keys the record by the edited native key). */
const replace = (next: SourcePayload) => (p: SourcePayload) => {
  const target = p as unknown as Record<string, unknown>;
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, next);
};
const message = (key: string, spec: MessageSpec) => seedRecord(db, 'slack', key, { edit: replace(slackMessage(spec)) });
const profile = (key: string, userId: string, over: Partial<SourcePayloads['slack']>) =>
  seedRecord(db, 'slack', key, {
    edit: replace({
      source: 'slack',
      type: 'profile',
      nativeKey: `profile:${userId}`,
      teamId: TEAM,
      userId,
      handle: `slack:${TEAM}:${userId}`,
      realName: null,
      displayName: null,
      jobTitle: null,
      email: null,
      phone: null,
      bot: false,
      deactivated: false,
      external: false,
      self: false,
      context: 'work',
      title: null,
      timestamp: null,
      body: '',
      bodyFormat: 'text',
      bodyStatus: 'source-empty',
      ...over,
    } as SourcePayload),
  });

const ANA = party('U1ANA', 'Ana Costa');
const DEV = party('U2DEV', 'Dev Patel');
const t = (minutes: number) => slackTs(1_790_000_000 + minutes * 60);
const PARENT = t(0);

async function settle(): Promise<void> {
  await indexAll(db);
  for (
    let i = 0;
    i < 40 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}

/** Ana Costa on Slack and in mail; #design with a thread whose reply attaches a PDF; #random; a DM; Ana's and the user's profiles. */
async function workspace(): Promise<void> {
  profile('p-ana', 'U1ANA', { realName: 'Ana Costa', email: 'ana@example.test', title: 'Ana Costa' });
  profile('p-me', 'U0ME', { realName: 'Marco Morgan', self: true, title: 'Marco Morgan' });
  message('parent', {
    conversation: 'C1',
    name: '#design',
    ts: PARENT,
    from: DEV,
    threadTs: PARENT,
    replyCount: 1,
    body: 'New onboarding mockups',
  });
  message('reply', {
    conversation: 'C1',
    name: '#design',
    ts: t(5),
    from: ANA,
    threadTs: PARENT,
    body: 'Spec attached',
    attachments: [
      {
        key: 'F1',
        name: 'onboarding.pdf',
        title: 'Onboarding',
        mimeType: 'application/pdf',
        size: 4096,
        mode: 'hosted',
        downloadable: true,
        externalUrl: null,
      },
    ],
  });
  message('random', { conversation: 'C2', name: '#random', ts: t(10), from: DEV, body: 'Lunch?' });
  message('dm', {
    conversation: 'D1',
    kind: 'im',
    name: 'Ana Costa',
    ts: t(20),
    from: ANA,
    to: [ME],
    body: 'Can we talk tomorrow',
  });
  seedRecord(db, 'gmail', 'ana-mail', {
    edit: (p) => {
      p.timestamp = 1_789_000_000_000;
      p.title = 'Contract';
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Costa' }];
    },
  });
  // The reply's file is available on demand until the user chooses Download.
  db.prepare("UPDATE slack_attachment_downloads SET state='on-demand'").run();
  await settle();
}

const ids = (out: Awaited<ReturnType<typeof listRecordsTool>>): string[] =>
  out.ok ? (out.data.records as { id: string }[]).map((r) => r.id) : [];

describe('Slack conversations are threads', () => {
  // Value: protects=the brief-mcp-tools "Channel as a thread" scenario; fails_when=Slack is not a thread source, a channel is not kind channel, or its threadId does not scope list_records; why_new=Slack is a new source; seam=list_threads -> list_records
  it('lists #design as a channel with its count and newest time, and its threadId lists its records', async () => {
    await workspace();
    const out = await listThreadsTool(toolDeps(db), { sources: ['slack'], query: 'design' });
    const hashed = await listThreadsTool(toolDeps(db), { sources: ['slack'], query: '#design' });
    expect(hashed.ok && hashed.data.threads).toEqual(out.ok && out.data.threads);
    expect(out.ok).toBe(true);
    const threads = out.ok
      ? (out.data.threads as Array<{
          threadId: string;
          source: string;
          name: string;
          kind: string;
          records: number;
          newest: string | null;
        }>)
      : [];
    expect(threads.map((x) => ({ source: x.source, name: x.name, kind: x.kind, records: x.records }))).toEqual([
      { source: 'slack', name: '#design', kind: 'channel', records: 2 },
    ]);
    expect(threads[0]!.newest).toMatch(/^2026-09-21T/);
    const listed = await listRecordsTool(toolDeps(db), { threadId: threads[0]!.threadId });
    expect(ids(listed)).toEqual(['slack:reply', 'slack:parent']);
  });

  it('names a DM by the other person and counts conversations by kind', async () => {
    await workspace();
    const out = await listThreadsTool(toolDeps(db), { sources: ['slack'] });
    const threads = out.ok ? (out.data.threads as Array<{ name: string; kind: string; members?: number }>) : [];
    expect(threads.map((x) => [x.name, x.kind, x.members])).toEqual([
      ['Ana Costa', 'direct', 2],
      ['#random', 'channel', undefined],
      ['#design', 'channel', undefined],
    ]);
    const counted = await countRecordsTool(toolDeps(db), { groupBy: 'thread', sources: ['slack'] });
    expect(
      counted.ok &&
        (counted.data.groups as Array<{ count: number; kind: string }>).map((g) => `${g.count} ${g.kind}`).sort(),
    ).toEqual(['1 channel', '1 direct', '2 channel']);
  });
});

describe('Slack records', () => {
  // Value: protects=the "Slack file facts" scenario and the reply's parent reference; fails_when=get_record omits Slack files, sends a path or URL, or loses the parent; why_new=Slack is a new source; seam=get_record
  it('reads a thread reply with its file facts and the message it replies to', async () => {
    await workspace();
    const out = await getRecords(toolDeps(db), { ids: ['slack:reply', 'slack:parent'] });
    const [reply, parent] = out.ok ? (out.data.records as Array<Record<string, unknown>>) : [];
    expect(reply).toMatchObject({
      id: 'slack:reply',
      source: 'slack',
      context: 'work',
      repliesTo: { id: 'slack:parent', cite: '{{cite:content:slack:parent}}' },
      attachments: {
        coverage: 'complete',
        attachments: [
          {
            kind: 'document',
            filename: 'onboarding.pdf',
            mimeType: 'application/pdf',
            declaredSize: 4096,
            availability: 'not-downloaded',
          },
        ],
      },
    });
    expect(reply?.threadId).toBe(parent?.threadId);
    expect(parent).not.toHaveProperty('repliesTo');
    expect(JSON.stringify(reply)).not.toMatch(/https?:|source-files/);
  });

  // Value: protects=brief-mcp-tools "Slack reply chains": every Slack record in a chain carries one opaque replyThreadId in search, list_records and get_record, and nothing else does; fails_when=a path omits it, parent and reply differ, or a top-level message or card gets one; why_new=add-ask-attention-filters; seam=search, list_records, get_record
  it('gives a reply and its parent the same replyThreadId in every tool, and a top-level message, a DM and a card none', async () => {
    await workspace();
    const chainOf = (records: unknown) =>
      Object.fromEntries(
        (records as Array<{ id: string; replyThreadId?: string }>).map((r) => [r.id, r.replyThreadId]),
      );
    const listed = await listRecordsTool(toolDeps(db), { sources: ['slack', 'apple-contacts'], limit: 50 });
    const fromList = chainOf(listed.ok && listed.data.records);
    expect(fromList['slack:reply']).toMatch(/^rt:[0-9a-f]{16}$/);
    expect(fromList['slack:parent']).toBe(fromList['slack:reply']);
    expect(fromList['slack:reply']).not.toBe(
      listed.ok &&
        (listed.data.records as Array<{ id: string; threadId?: string }>).find((r) => r.id === 'slack:reply')!.threadId,
    );
    for (const id of ['slack:random', 'slack:dm', 'slack:p-ana']) {
      expect(fromList).toHaveProperty([id]);
      expect(fromList[id], id).toBeUndefined();
    }
    const read = await getRecords(toolDeps(db), {
      ids: ['slack:reply', 'slack:parent', 'slack:random', 'slack:p-ana', 'gmail:ana-mail'],
    });
    expect(chainOf(read.ok && read.data.records)).toEqual({
      'slack:reply': fromList['slack:reply'],
      'slack:parent': fromList['slack:reply'],
      'slack:random': undefined,
      'slack:p-ana': undefined,
      'gmail:ana-mail': undefined,
    });
    const engine = fakeRetrieval((r) =>
      runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope),
    );
    const found = await search(toolDeps(db, engine), { query: 'mockups spec', people: false });
    expect(chainOf(found.ok && found.data.records)).toEqual({
      'slack:reply': fromList['slack:reply'],
      'slack:parent': fromList['slack:reply'],
    });
  });

  // Value: protects=the "Colleague across mail and Slack" scenario; fails_when=a Slack handle does not join the Contact its profile card's email holds; why_new=Slack is a new source; seam=find_people -> list_records
  it("lists a colleague's emails and Slack messages under one Contact, newest first", async () => {
    await workspace();
    const found = await findPeopleTool(toolDeps(db), { query: 'Ana Costa' });
    const people = found.ok ? (found.data.people as Array<{ contactId: string }>) : [];
    expect(people).toHaveLength(1);
    expect(ids(await listRecordsTool(toolDeps(db), { contactId: people[0]!.contactId }))).toEqual([
      'slack:dm',
      'slack:reply',
      'gmail:ana-mail',
    ]);
  });

  // Value: protects=D117 and brief-mcp-tools: Slack profile cards are never records unless a card source is asked for, with sources ["slack"] or none at all, while Apple's cards keep appearing unscoped; fails_when=profile cards come back from a default read; why_new=one kind carries messages and cards; seam=recordScopeWhere
  it('lists Slack profile cards only when a card source is named, scoped to Slack or not', async () => {
    await workspace();
    seedRecord(db, 'apple-contacts', 'card');
    await settle();
    const slackOnly = ['slack:dm', 'slack:random', 'slack:reply', 'slack:parent'];
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['slack'] }))).toEqual(slackOnly);
    const unscoped = ids(await listRecordsTool(toolDeps(db), { limit: 50 }));
    expect(unscoped).toEqual(expect.arrayContaining([...slackOnly, 'gmail:ana-mail', 'apple-contacts:card']));
    expect(unscoped.filter((id) => id.startsWith('slack:p-'))).toEqual([]);
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['slack', 'apple-contacts'] }))).toEqual(
      expect.arrayContaining(['slack:p-ana', 'slack:p-me']),
    );
    const counted = await countRecordsTool(toolDeps(db), { groupBy: 'source', sources: ['slack'] });
    expect(counted.ok && counted.data.total).toBe(4);
    const all = await countRecordsTool(toolDeps(db), { groupBy: 'source' });
    expect(
      all.ok &&
        Object.fromEntries(
          (all.data.groups as Array<{ source: string; count: number }>).map((g) => [g.source, g.count]),
        ),
    ).toEqual({ slack: 4, gmail: 1, 'apple-contacts': 1 });
    const threads = await listThreadsTool(toolDeps(db), {});
    expect(
      threads.ok && (threads.data.threads as Array<{ source: string }>).filter((x) => x.source === 'slack'),
    ).toHaveLength(3);
  });

  // Value: protects=brief_context's per-account counts say what Content holds: a Slack account counts its messages, not its profile cards; fails_when=profile cards inflate the count; why_new=one kind carries messages and cards; seam=none
  it("counts a Slack account's messages in brief_context, not its profile cards", async () => {
    await workspace();
    const out = await briefContext(toolDeps(db));
    expect(
      out.ok &&
        (out.data.accounts as Array<{ source: string; records: number }>).find((a) => a.source === 'slack')?.records,
    ).toBe(4);
  });
});

describe('Slack profile cards fold into Contacts', () => {
  const engine = fakeRetrieval((r) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope));

  // Value: protects=a Slack profile is a card in search (folded into its Contact) and the user's own profile is never a row; fails_when=profile hits stay record rows; why_new=a card is now a record property, not a kind; seam=collapseToRecords -> composeWithPeople
  it("lists a profile hit as its Contact, drops the user's own, and keeps it out of a Slack-scoped search", async () => {
    await workspace();
    const all = await search(toolDeps(db, engine), { query: 'Costa' });
    const records = all.ok ? (all.data.records as { id: string }[]).map((r) => r.id) : [];
    expect(records).not.toContain('slack:p-ana');
    expect(all.ok && (all.data.people as Array<{ name: string }>).map((p) => p.name)).toContain('Ana Costa');
    const own = await search(toolDeps(db, engine), { query: 'Morgan' });
    expect(own.ok && (own.data.records as { id: string }[]).map((r) => r.id)).toEqual([]);
    // Her messages carry her name; her profile card does not come back from a Slack-scoped search.
    const scoped = await search(toolDeps(db, engine), { query: 'Costa', sources: ['slack'], people: false });
    expect(scoped.ok && (scoped.data.records as { id: string }[]).map((r) => r.id).sort()).toEqual([
      'slack:dm',
      'slack:reply',
    ]);
    // A topic search (people: false, no sources) folds nothing, and still returns no profile card.
    const topic = await search(toolDeps(db, engine), { query: 'Costa', people: false });
    expect(topic.ok && (topic.data.records as { id: string }[]).map((r) => r.id).sort()).toEqual([
      'gmail:ana-mail',
      'slack:dm',
      'slack:reply',
    ]);
    const dated = await search(toolDeps(db, engine), { query: 'Costa', people: false, from: '2020-01-01' });
    expect(dated.ok && (dated.data.records as { id: string }[]).map((r) => r.id)).not.toContain('slack:p-ana');
    const cards = await search(toolDeps(db, engine), { query: 'Costa', sources: ['slack', 'apple-contacts'] });
    expect(cards.ok && (cards.data.records as { id: string }[]).map((r) => r.id)).toContain('slack:p-ana');
  });

  // Value: protects=a record-only search (people: false, no sources) leaves Slack's profile cards out before ranking, so many matching profiles cannot crowd matching messages out of k; fails_when=the cards are dropped only after the engine's cut; why_new=review finding on add-slack-source; seam=search tool -> engine scope
  it('keeps more matching profiles than k out of a record-only search before ranking', async () => {
    const plain = fakeRetrieval((r) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope));
    seedRecord(db, 'gmail', 'costa-mail', {
      edit: (p) => {
        p.title = 'Costa';
        p.body = 'Costa';
      },
    });
    await settle();
    await search(toolDeps(db, plain), { query: 'Costa', people: false });
    // No Slack card stored: the unscoped request, and its plan, are unchanged.
    expect(plain.requests.at(-1)).not.toHaveProperty('scope');
    await workspace();
    for (let i = 0; i < 12; i++)
      profile(`p-costa-${i}`, `U9C${i}`, {
        realName: `Costa ${i}`,
        title: `Costa ${i}`,
        body: 'Costa',
        bodyStatus: 'ok',
      });
    await settle();
    const out = await search(toolDeps(db, plain), { query: 'Costa', people: false, k: 3 });
    const records = out.ok ? (out.data.records as { id: string }[]).map((r) => r.id) : [];
    // Four records match besides the profiles; the cut of 3 is filled from them alone.
    expect(records).toHaveLength(3);
    expect(records.every((id) => ['gmail:ana-mail', 'gmail:costa-mail', 'slack:dm', 'slack:reply'].includes(id))).toBe(
      true,
    );
    expect(plain.requests.at(-1)?.scope).toEqual({});
    expect(out.ok && out.data.scope).toEqual({});
  });

  // Value: protects=the basic-search "Slack under Messages" scenario: Slack messages count and appear under Messages, its profile cards do not; fails_when=profiles count or show under the tab; why_new=Slack joins the Messages tab; seam=searchCurrentSources + countBySource
  it('shows and counts Slack messages under Messages, never its profile cards', async () => {
    await workspace();
    const out = await searchCurrentSources(db, 'Ana Costa', engine, { group: 'messages' }, { region: 'US' });
    expect(out.sourceHits?.map((h) => h.recordId).sort()).toEqual(['slack:dm', 'slack:reply']);
    // Her DM and reply carry her name; her profile card would make it 3.
    expect(countBySource(db, 'Costa').counts).toEqual({ slack: 2, gmail: 1 });
  });
});
it('returns a catalog-only profile as a Contact/card without implying messages, threads or Slack Content counts', async () => {
  profile('catalog-only', 'UCATALOG', {
    realName: 'Catalog Person',
    displayName: 'Catalog Person',
    email: 'catalog@example.test',
    title: 'Catalog Person',
  });
  await settle();
  const found = await findPeopleTool(toolDeps(db), { query: 'Catalog Person' });
  expect(found.ok && (found.data.people as Array<{ name: string }>).map((p) => p.name)).toContain('Catalog Person');
  expect(found.ok && found.data.note).toContain('source profile cards');
  expect(ids(await listRecordsTool(toolDeps(db), { sources: ['slack'] }))).toEqual([]);
  expect(ids(await listRecordsTool(toolDeps(db), { sources: ['slack', 'apple-contacts'] }))).toEqual([
    'slack:catalog-only',
  ]);
  const threads = await listThreadsTool(toolDeps(db), { sources: ['slack'] });
  expect(threads.ok && threads.data.threads).toEqual([]);
  const context = await briefContext(toolDeps(db));
  expect(context.ok && (context.data.accounts as Array<{ records: number }>)[0]?.records).toBe(0);
});
