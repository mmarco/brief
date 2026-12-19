/**
 * The Ask flow end to end in main (mcp-tool-ask): the real IPC handlers over a
 * real database, the real in-process Brief MCP tools, and a scripted model.
 * D57 forbids a model stub in the app; a scripted provider in Vitest is how
 * the sink, the saved copies and the citation check are pinned.
 */
import { CURRENT_SOURCE_STATUS } from '../../shared/web/sourceLifecycle';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const handlers = new Map<string, (event: unknown, args: unknown) => unknown>();

import { setAccountKind, setAccountMode } from '../../db/accountMode';
import { open, type Db } from '../../db';
import { contextSnapshots, getChat, getChatMessage } from '../../db/ask/chats';
import { indexAll, seedRecord } from '../../db/rag/testing';
import type { ToolHost } from '../../ask/backends/types';
import { connectInProcess, type BriefToolClient } from '../../mcp/inProcess';
import { fakeRetrieval, toolDeps } from '../../mcp/tools/testing';
import { createLoopBackend } from '../../ask/backends/loop';
import type { AskEvent } from '../../ask/backends/types';
import { MAX_TOOL_CALLS } from '../../ask/runner';
import { call, done, scriptedProvider, text, type Round } from '../../ask/backends/testing';
import { ProviderError } from '../../llm/providers/types';
import { DEFAULT_LLM_SETTINGS } from '../../shared/web/types';
import { CONTEXT_SNAPSHOT_DEADLINE_MS, createAskIpc } from './ask';
import { REQUESTS, type RequestName } from '../../shared/web/ipc/contract';
import { createContact } from '../../db/contacts/contactShares';
import { projectionStatus } from '../../db/source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { updateContactProfile } from '../../db/contacts/contactProfiles';
import { contactFocusOf } from '../../db/ask/chatContactLinks';
import { contactFocusText } from '../../ask/prompt';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identityCipher } from '../tokenCipher';
import { createAskKeyStore } from '../askKeys';

const anthropicSettings = () => ({
  ...DEFAULT_LLM_SETTINGS,
  ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'anthropic' as const },
});

let db: Db;
let tools: BriefToolClient;
let sent: { channel: string; payload: { toolCall?: { status: string } } }[];
const window = {
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: never) => sent.push({ channel, payload }) },
};

beforeEach(async () => {
  db = open(':memory:');
  seedRecord(db, 'gmail', 'offsite', {
    edit: (p) => {
      p.title = 'Lisbon offsite';
      p.body = 'We picked Lisbon for May.';
    },
  });
  await indexAll(db);
  const retrieval = fakeRetrieval(() => ({
    hits: [
      {
        recordId: 'gmail:offsite',
        accountId: 'a',
        source: 'gmail',
        kind: 'content',
        revision: 1,
        title: 'Lisbon offsite',
        timestamp: 100,
        allDay: false,
        context: 'personal',
        bodyStatus: 'ok',
        snippet: 'We picked Lisbon',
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
  tools = await connectInProcess(toolDeps(db, retrieval));
  sent = [];
  handlers.clear();
});
afterEach(async () => {
  await tools.close();
  db.close();
});

function register(rounds: Round[], host?: ToolHost) {
  const provider = scriptedProvider(rounds);
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => host ?? tools,
    backend: (id) => createLoopBackend(id, { provider, runner: { sleep: async () => {} } }),
    env: () => ({ ANTHROPIC_API_KEY: 'sk-test' }),
    announceChatsChanged: () => {},
  });
  for (const [name, impl] of Object.entries(ask.handlers))
    handlers.set(REQUESTS[name as RequestName].channel, impl as never);
  return { provider, ask };
}
const invoke = <T>(name: string, args: unknown) => handlers.get(name)!({ sender: { id: 1 } }, args) as Promise<T>;
async function settled(messageId: string) {
  for (let i = 0; i < 200; i++) {
    const m = getChatMessage(db, messageId);
    if (m && m.status !== 'streaming') return m;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error('answer never finished');
}

it('runs list_records with quoted model values and still rejects an out-of-range limit', async () => {
  register([
    [
      call('quoted', 'list_records', { sources: ['gmail'], limit: '50', whole: 'true' }),
      call('too-many', 'list_records', { sources: ['gmail'], limit: '1000' }),
      done,
    ],
    [text('The offsite is in Lisbon.'), done],
  ]);
  const { chatId, assistantMessageId } = await invoke<{ chatId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Where is the offsite?',
  });
  expect(await settled(assistantMessageId)).toMatchObject({ status: 'complete' });
  const view = getChat(db, chatId)!;
  expect(view.toolCalls.map((entry) => entry.status)).toEqual(['ok', 'error']);
  expect(JSON.parse(view.toolCalls[0]!.resultText!)).toMatchObject({
    whole: true,
    records: [{ text: expect.stringContaining('We picked Lisbon for May.') }],
  });
  expect(view.toolCalls[1]!.error).toMatch(/too big.*at limit/i);
});

it('sends only the selected ID and name, without an automatic Contact lookup or search, on send and regeneration', async () => {
  const name = 'Dan </contact_mention>';
  const contactId = createContact(
    db,
    { name, identities: [{ kind: 'email', value: 'a@example.test', placement: 'move' }] },
    1,
  );
  await stepContactProjection(db, 'US');
  const toolCall = vi.fn(tools.call);
  const { provider } = register(
    [
      [call('details', 'get_record', { ids: ['gmail:offsite'] }), done],
      [text('answer'), done],
      [text('regenerated'), done],
    ],
    { tools: () => tools.tools(), call: toolCall },
  );
  const mention = { contactId, start: 0, end: 4 };
  const sent = await invoke<{ userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    contactId: createContact(db, { name: 'Different chat focus', identities: [] }, 1),
    question: '@Dan What did we agree?',
    mention,
  });
  expect((await settled(sent.assistantMessageId)).status).toBe('complete');
  expect(getChatMessage(db, sent.userMessageId)?.contactMention).toEqual(mention);
  updateContactProfile(db, contactId, { name: 'Updated name' }, 2);
  const regenerated = await invoke<{ assistantMessageId: string }>('brief:askRegenerate', {
    userMessageId: sent.userMessageId,
  });
  expect((await settled(regenerated.assistantMessageId)).status).toBe('complete');
  const payloads = provider.calls.map(({ transcript }) => {
    const content = transcript.find((item) => item.role === 'user')?.content ?? '';
    const raw = content.match(/<contact_mention>\n(.*?)\n<\/contact_mention>/)?.[1];
    return JSON.parse(raw ?? 'null') as unknown;
  });
  expect(payloads).toEqual([
    { contactId, name },
    { contactId, name },
    { contactId, name: 'Updated name' },
  ]);
  expect(provider.calls[0]?.transcript.find((item) => item.role === 'user')?.content).toContain(
    '\\u003c/contact_mention>',
  );
  expect(provider.calls[0]?.transcript.find((item) => item.role === 'user')?.content).not.toContain('We picked Lisbon');
  expect(provider.calls[0]?.transcript.find((item) => item.role === 'user')?.content).not.toContain('<contact_focus');
  expect(toolCall.mock.calls.map(([tool]) => tool)).toEqual(['brief_context', 'get_record']);
});

it('withholds a source-owned display name outside the selected account mode', async () => {
  seedRecord(db, 'apple-contacts', 'private-card', {
    edit: (p) => {
      if (p.source === 'apple-contacts') p.displayName = 'Private card name';
    },
  });
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  const card = db
    .prepare(
      "SELECT c.contact_id, r.account_id FROM contact_source_cards c JOIN source_records r ON r.id=c.record_id WHERE c.record_id='apple-contacts:private-card'",
    )
    .get() as { contact_id: string; account_id: string };
  setAccountKind(db, card.account_id, 'personal');
  setAccountMode(db, 'work');
  const { provider } = register([[text('answer'), done]]);
  const sent = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: '@Dan offsite',
    mention: { contactId: card.contact_id, start: 0, end: 4 },
  });
  expect((await settled(sent.assistantMessageId)).status).toBe('complete');
  const content = provider.calls[0]?.transcript.find((item) => item.role === 'user')?.content ?? '';
  const mention = content.match(/<contact_mention>\n(.*?)\n<\/contact_mention>/)?.[1];
  expect(JSON.parse(mention ?? 'null')).toEqual({ contactId: card.contact_id, name: null });
  expect(content).not.toContain('Private card name');
});

it('refuses an unavailable selected Contact before creating a chat or sending', async () => {
  const { provider } = register([]);
  await expect(
    invoke('brief:askSend', {
      chatId: null,
      parentMessageId: null,
      question: '@Dan Alpha What did we agree?',
      mention: { contactId: 'missing', start: 0, end: 10 },
    }),
  ).rejects.toThrow('Contact is unavailable');
  expect(provider.calls).toHaveLength(0);
  expect(db.prepare('SELECT COUNT(*) FROM chats').pluck().get()).toBe(0);
});

it('asks, runs the tools, freezes what the model received, and keeps only citations it received', async () => {
  register([
    [
      text('Let me look. '),
      call('t1', 'search', { query: 'Lisbon' }),
      done,
      { type: 'usage', inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ],
    [call('t2', 'get_record', { ids: ['gmail:offsite'] }), done],
    [
      text('Lisbon, in May {{cite:content:gmail:offsite}}, not Porto {{cite:content:gmail:invented}}.'),
      { type: 'usage', inputTokens: 30, outputTokens: 9, cacheReadTokens: 5, cacheWriteTokens: 0 },
      done,
    ],
  ]);
  const { chatId, assistantMessageId } = await invoke<{ chatId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Where is the offsite?',
  });
  const message = await settled(assistantMessageId);
  expect(message).toMatchObject({
    status: 'complete',
    finish: 'stop',
    provider: 'anthropic',
    tier: 1,
    downgradeReason: null,
    citationsRemoved: true,
    inputTokens: 40,
    outputTokens: 11,
    cacheReadTokens: 5,
    notice: null,
  });
  expect(message.content).toBe(
    'Let me look. Lisbon, in May {{cite:content:gmail:offsite}}, not Porto {{cite:content:gmail:invented}}.',
  );

  const view = getChat(db, chatId)!;
  expect(view.toolCalls.map((c) => [c.seq, c.name, c.status])).toEqual([
    [0, 'search', 'ok'],
    [1, 'get_record', 'ok'],
  ]);
  expect(JSON.parse(view.toolCalls[1]!.resultText!).records[0].text).toContain('We picked Lisbon for May.');
  // One copy per record on the answer: the snippet from search, upgraded by get_record.
  expect(
    view.items.map((i) => [i.contentId, i.messageId, i.sentAs, i.entry.bodyMd.includes('We picked Lisbon for May.')]),
  ).toEqual([['gmail:offsite', assistantMessageId, 'whole', true]]);
  // Each call is announced when it starts and when it ends.
  expect(sent.filter((e) => e.channel === 'brief:chat-tool').map((e) => e.payload.toolCall!.status)).toEqual([
    'running',
    'ok',
    'running',
    'ok',
  ]);
  expect(sent.some((e) => e.channel === 'brief:chat-state')).toBe(true);
});

it('keeps an answer that cites only what tools returned, with personal records sent to Claude', async () => {
  register([
    [call('t1', 'get_record', { ids: ['gmail:offsite'] }), done],
    [text('Lisbon {{cite:content:gmail:offsite}}.'), done],
  ]);
  const { assistantMessageId } = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Where?',
  });
  expect(await settled(assistantMessageId)).toMatchObject({
    status: 'complete',
    citationsRemoved: false,
    provider: 'anthropic',
  });
});

it('replays earlier tool calls on a follow-up', async () => {
  const { provider } = register([
    [call('t1', 'search', { query: 'Lisbon' }), done],
    [text('Lisbon.'), done],
    [text('May.'), done],
  ]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Where?',
  });
  await settled(first.assistantMessageId);
  const second = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: first.chatId,
    parentMessageId: first.assistantMessageId,
    question: 'When?',
  });
  await settled(second.assistantMessageId);
  const replay = provider.calls[2]!.transcript;
  expect(replay.map((i) => i.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
  expect(replay.at(-1)).toMatchObject({ role: 'user', cacheBreakpoint: true });
  expect((replay.at(-1) as { content: string }).content).toMatch(
    /^<brief_context [^>]*>\n\{"now":[\s\S]*<\/brief_context>\n\nWhen\?$/,
  );
});

it('sends each question with the brief_context it was asked with, and replays that snapshot verbatim (benchmark-fast-ask-models D4)', async () => {
  const { provider } = register([
    [text('One.'), done],
    [text('Two.'), done],
    [text('Two again.'), done],
  ]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'What day is it?',
  });
  await settled(first.assistantMessageId);
  const stored = contextSnapshots(db, [first.userMessageId]).get(first.userMessageId)!;
  expect(JSON.parse(stored)).toMatchObject({
    timeZone: expect.any(String),
    accounts: [expect.objectContaining({ source: 'gmail' })],
    tools: expect.any(Object),
  });
  // The first request's question carries it, so no turn is spent on brief_context.
  expect((provider.calls[0]!.transcript[0] as { content: string }).content).toContain(stored);
  // A follow-up replays the first question with its original snapshot byte for byte.
  db.prepare('UPDATE chat_messages SET context_snapshot=\'{"now":"yesterday"}\' WHERE id=?').run(first.userMessageId);
  const second = await invoke<{ userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: first.chatId,
    parentMessageId: first.assistantMessageId,
    question: 'And now?',
  });
  await settled(second.assistantMessageId);
  expect((provider.calls[1]!.transcript[0] as { content: string }).content).toContain('{"now":"yesterday"}');
  expect((provider.calls[1]!.transcript.at(-1) as { content: string }).content).toContain(
    contextSnapshots(db, [second.userMessageId]).get(second.userMessageId)!,
  );
  // Regenerate reuses the question's stored snapshot.
  const regen = await invoke<{ assistantMessageId: string }>('brief:askRegenerate', {
    userMessageId: second.userMessageId,
  });
  await settled(regen.assistantMessageId);
  expect(provider.calls[2]!.transcript.at(-1)).toEqual(provider.calls[1]!.transcript.at(-1));
  // The renderer's chat view never carries it.
  expect(JSON.stringify(getChat(db, first.chatId))).not.toContain('yesterday');
});

it('escapes angle brackets in the stored context snapshot', async () => {
  const original = tools;
  tools = {
    ...original,
    call: (name, args, signal) =>
      name === 'brief_context'
        ? Promise.resolve({ ok: true, text: '{"label":"<private>"}', sent: [] })
        : original.call(name, args, signal),
  } as BriefToolClient;
  register([[text('ok'), done]]);
  const { userMessageId, assistantMessageId } = await invoke<{ userMessageId: string; assistantMessageId: string }>(
    'brief:askSend',
    { chatId: null, parentMessageId: null, question: 'Hi?' },
  );
  await settled(assistantMessageId);
  expect(contextSnapshots(db, [userMessageId]).get(userMessageId)).toBe('{"label":"\\u003cprivate>"}');
  tools = original;
});

it('regeneration stores a sibling answer and moves the head to it', async () => {
  register([
    [text('first'), done],
    [text('second'), done],
  ]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Hi?',
  });
  await settled(first.assistantMessageId);
  const second = await invoke<{ assistantMessageId: string }>('brief:askRegenerate', {
    userMessageId: first.userMessageId,
  });
  await settled(second.assistantMessageId);
  expect(second.assistantMessageId).not.toBe(first.assistantMessageId);
  const siblings = db
    .prepare('SELECT id, parent_id FROM chat_messages WHERE parent_id = ? ORDER BY created_at, id')
    .all(first.userMessageId) as { id: string; parent_id: string }[];
  expect(siblings.map((row) => row.id).sort()).toEqual([first.assistantMessageId, second.assistantMessageId].sort());
  expect(siblings.every((row) => row.parent_id === first.userMessageId)).toBe(true);
  expect(getChat(db, first.chatId)?.chat.headMessageId).toBe(second.assistantMessageId);
});

it('batches window deltas at 50 ms and flushes the row at 500 ms or 400 characters', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const start = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => tools,
    backend: (id) => ({
      id,
      kind: 'loop',
      async *run(): AsyncIterable<AskEvent> {
        yield { type: 'text', text: 'abc' };
        started();
        await gate;
        yield { type: 'done', finish: 'stop' };
      },
    }),
    env: () => ({ ANTHROPIC_API_KEY: 'sk-test' }),
    announceChatsChanged: () => {},
  });
  try {
    const { assistantMessageId } = await ask.handlers.askSend({ sender: { id: 1 } } as never, {
      chatId: null,
      parentMessageId: null,
      question: 'Hi?',
    });
    await start;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(sent.filter((event) => event.channel === 'brief:chat-delta')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(49);
    expect(sent.filter((event) => event.channel === 'brief:chat-delta')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.filter((event) => event.channel === 'brief:chat-delta')).toMatchObject([
      { payload: { messageId: assistantMessageId, offset: 0, text: 'abc', seq: 1 } },
    ]);
    expect(getChatMessage(db, assistantMessageId)?.content).toBe('');
    await vi.advanceTimersByTimeAsync(450);
    expect(getChatMessage(db, assistantMessageId)?.content).toBe('abc');
    release();
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    release();
    vi.useRealTimers();
  }

  let releaseLong!: () => void;
  const longGate = new Promise<void>((resolve) => {
    releaseLong = resolve;
  });
  register([
    async function* () {
      yield text('x'.repeat(400));
      await longGate;
      yield done;
    },
  ]);
  const { assistantMessageId } = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'Long?',
  });
  for (let i = 0; i < 20 && getChatMessage(db, assistantMessageId)?.content.length !== 400; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(getChatMessage(db, assistantMessageId)?.content).toHaveLength(400);
  releaseLong();
  await settled(assistantMessageId);
});

// Value: protects=REV-24, a cloud backend without its key is refused before any row, context read or model request; fails_when=Ask falls back to local Bonsai or another cloud, or leaves a chat behind; why_new=GAP-11 replaced the no-key downgrade; seam=askSend/askRegenerate
it('refuses Send without the selected key: no row, no context read, no backend call', async () => {
  const backends: string[] = [];
  let contextReads = 0;
  const counting = {
    ...tools,
    call: async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      if (name === 'brief_context') contextReads++;
      return tools.call(name, args, signal);
    },
  };
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => counting as never,
    backend: (id) => {
      backends.push(id);
      throw new Error('no backend may be built');
    },
    env: () => ({ LLMAPI_API_KEY: 'lk' }),
    announceChatsChanged: () => {},
  });
  const before = {
    chats: (db.prepare('SELECT count(*) n FROM chats').get() as { n: number }).n,
    messages: (db.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n,
  };
  await expect(
    ask.handlers.askSend({ sender: { id: 1 } } as never, { chatId: null, parentMessageId: null, question: 'Hi?' }),
  ).rejects.toThrow(/ask-key-missing-anthropic$/);
  expect((db.prepare('SELECT count(*) n FROM chats').get() as { n: number }).n).toBe(before.chats);
  expect((db.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n).toBe(before.messages);
  expect(backends).toEqual([]);
  expect(contextReads).toBe(0);
});

it('regenerate of an earlier no-key answer is refused and leaves the answer as it was', async () => {
  const provider = scriptedProvider([[text('answered'), done]]);
  let env: Record<string, string> = { ANTHROPIC_API_KEY: 'sk-test' };
  const backends: string[] = [];
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => tools,
    backend: (id) => {
      backends.push(id);
      return createLoopBackend(id, { provider, runner: { sleep: async () => {} } });
    },
    env: () => env,
    announceChatsChanged: () => {},
  });
  const sent = await ask.handlers.askSend({ sender: { id: 1 } } as never, {
    chatId: null,
    parentMessageId: null,
    question: 'Earlier?',
  });
  await settled(sent.assistantMessageId);
  // An earlier version ran this answer locally for a missing key.
  db.prepare("UPDATE chat_messages SET provider='local', tier=0, downgrade_reason='no-key' WHERE id=?").run(
    sent.assistantMessageId,
  );
  const answersBefore = (
    db.prepare("SELECT count(*) n FROM chat_messages WHERE role='assistant'").get() as { n: number }
  ).n;
  env = {};
  backends.length = 0;
  await expect(
    ask.handlers.askRegenerate({ sender: { id: 1 } } as never, { userMessageId: sent.userMessageId }),
  ).rejects.toThrow(/ask-key-missing-anthropic$/);
  expect((db.prepare("SELECT count(*) n FROM chat_messages WHERE role='assistant'").get() as { n: number }).n).toBe(
    answersBefore,
  );
  expect(getChatMessage(db, sent.assistantMessageId)).toMatchObject({ provider: 'local', downgradeReason: 'no-key' });
  expect(backends).toEqual([]);
});

it('ignores cancellation of an unknown answer', () => {
  const { ask } = register([]);
  expect(() => ask.handlers.askCancel({ sender: { id: 1 } } as never, { assistantMessageId: 'missing' })).not.toThrow();
});

it('sends the question without a snapshot when brief_context cannot be read', async () => {
  const provider = scriptedProvider([[text('ok'), done]]);
  const failing = {
    ...tools,
    call: async (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
      name === 'brief_context' ? { ok: false, text: 'boom', sent: [] } : tools.call(name, args, signal),
  };
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => failing as never,
    backend: (id) => createLoopBackend(id, { provider, runner: { sleep: async () => {} } }),
    env: () => ({ ANTHROPIC_API_KEY: 'sk-test' }),
    announceChatsChanged: () => {},
  });
  const { userMessageId, assistantMessageId } = await ask.handlers.askSend({ sender: { id: 1 } } as never, {
    chatId: null,
    parentMessageId: null,
    question: 'Hi?',
  });
  await settled(assistantMessageId);
  expect(contextSnapshots(db, [userMessageId]).size).toBe(0);
  expect(provider.calls[0]!.transcript[0]).toEqual({ role: 'user', content: 'Hi?', cacheBreakpoint: true });
});

it('sends the question without a snapshot when brief_context outlasts the deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const provider = scriptedProvider([[text('ok'), done]]);
    const stalled = {
      ...tools,
      call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
        name === 'brief_context' ? new Promise<never>(() => {}) : tools.call(name, args, signal),
    };
    const ask = createAskIpc({
      db: () => db,
      windows: () => [window as never],
      llmSettings: anthropicSettings,
      tools: async () => stalled as never,
      backend: (id) => createLoopBackend(id, { provider, runner: { sleep: async () => {} } }),
      env: () => ({ ANTHROPIC_API_KEY: 'sk-test' }),
      announceChatsChanged: () => {},
    });
    const sending = ask.handlers.askSend({ sender: { id: 1 } } as never, {
      chatId: null,
      parentMessageId: null,
      question: 'Hi?',
    });
    await vi.advanceTimersByTimeAsync(CONTEXT_SNAPSHOT_DEADLINE_MS);
    const { userMessageId, assistantMessageId } = await sending;
    vi.useRealTimers();
    await settled(assistantMessageId);
    expect(contextSnapshots(db, [userMessageId]).size).toBe(0);
    expect(provider.calls[0]!.transcript[0]).toEqual({ role: 'user', content: 'Hi?', cacheBreakpoint: true });
  } finally {
    vi.useRealTimers();
  }
});

it('on Stop while the model asks for a tool: cancelled, the text kept and the tool never run', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  register([
    async function* () {
      yield text('Looking… ');
      yield call('t1', 'search', { query: 'x' });
      await gate;
      yield done;
    },
  ]);
  const { chatId, assistantMessageId } = await invoke<{ chatId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'q',
  });
  await new Promise((r) => setTimeout(r, 10));
  await invoke('brief:askCancel', { assistantMessageId });
  release();
  const message = await settled(assistantMessageId);
  expect(message.status).toBe('cancelled');
  expect(message.content).toBe('Looking… ');
  expect(getChat(db, chatId)!.toolCalls).toEqual([]);
});

it('records the tool-limit notice', async () => {
  const many = Array.from({ length: MAX_TOOL_CALLS + 1 }, (_, i) => call(`t${i}`, 'brief_context'));
  register([
    [...many, done],
    [text('Answer with what I have.'), done],
  ]);
  const { chatId, assistantMessageId } = await invoke<{ chatId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'q',
  });
  expect(await settled(assistantMessageId)).toMatchObject({ status: 'complete', notice: 'tool-limit' });
  expect(getChat(db, chatId)!.toolCalls).toHaveLength(MAX_TOOL_CALLS);
});

it('saves a provider failure as an error with its message', async () => {
  register([new ProviderError('anthropic', 'invalid x-api-key', { status: 401, retryable: false })]);
  const { assistantMessageId } = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'q',
  });
  expect(await settled(assistantMessageId)).toMatchObject({
    status: 'error',
    error: 'anthropic 401: invalid x-api-key',
    provider: 'anthropic',
  });
});

it('refuses an empty question and creates no chat', async () => {
  register([]);
  await expect(invoke('brief:askSend', { chatId: null, parentMessageId: null, question: '   ' })).rejects.toThrow(
    'Ask a question first',
  );
  expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual({ n: 0 });
});

const linkCount = (): number => (db.prepare('SELECT count(*) n FROM chat_contact_links').get() as { n: number }).n;

// Value: protects=a question asked from a Contact's page becomes a chat linked to that Contact (contact-ask D146), in
// the first send's own transaction; fails_when=askSend drops contactId or links a chat it did not create;
// seam=askSend over a real database
it('askSend links a new chat to the Contact', async () => {
  register([[text('ok'), done]]);
  const { chatId, assistantMessageId } = await invoke<{ chatId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'What did Jonas and I agree?',
    contactId: 'contact-jonas',
  });
  await settled(assistantMessageId);
  expect(db.prepare('SELECT chat_id,contact_id FROM chat_contact_links').all()).toEqual([
    { chat_id: chatId, contact_id: 'contact-jonas' },
  ]);
});

// Value: protects=REV-24 on the Contact pane (Review Focus 4): a refused first question leaves no chat and no link;
// fails_when=the link or chat is written before refuseUnconfigured; seam=askSend with no key for the selected backend
it('askSend refused for a missing key creates no chat and no link', async () => {
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: anthropicSettings,
    tools: async () => tools,
    backend: () => {
      throw new Error('no backend may be built');
    },
    env: () => ({}),
    announceChatsChanged: () => {},
  });
  await expect(
    ask.handlers.askSend({ sender: { id: 1 } } as never, {
      chatId: null,
      parentMessageId: null,
      question: 'Hi?',
      contactId: 'contact-jonas',
    }),
  ).rejects.toThrow(/ask-key-missing-anthropic$/);
  expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual({ n: 0 });
  expect(linkCount()).toBe(0);
});

// Value: protects=a link names only the chat a Contact's first question created (D146); fails_when=a follow-up can
// relink an existing chat to another Contact; seam=askSend
it('askSend with chatId and contactId is refused', async () => {
  register([[text('ok'), done]]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'q',
  });
  await settled(first.assistantMessageId);
  const messages = (db.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n;
  await expect(
    invoke('brief:askSend', {
      chatId: first.chatId,
      parentMessageId: first.assistantMessageId,
      question: 'follow-up',
      contactId: 'contact-jonas',
    }),
  ).rejects.toThrow('A Contact link is set only on a new chat');
  expect(linkCount()).toBe(0);
  expect((db.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n).toBe(messages);
});

// Value: protects=D147: a linked chat's questions name the Contact as it is when each runs, and nothing of it is
// stored with the question; fails_when=prepareRun skips the link, uses a stale name, or the focus enters chat_messages;
// seam=askSend -> prepareRun over a real database with a scripted model
it('a linked chat sends the Contact focus with every question, resolved when it runs', async () => {
  const contactId = createContact(
    db,
    { name: 'J. Berg', identities: [{ kind: 'email', value: 'jonas@northwind.example', placement: 'move' }] },
    1,
  );
  const { provider } = register([
    [text('first'), done],
    [text('second'), done],
  ]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'What did we agree?',
    contactId,
  });
  await settled(first.assistantMessageId);
  updateContactProfile(db, contactId, { name: 'Jonas Berg' }, 2);
  const second = await invoke<{ assistantMessageId: string }>('brief:askSend', {
    chatId: first.chatId,
    parentMessageId: first.assistantMessageId,
    question: 'And when?',
  });
  await settled(second.assistantMessageId);
  const userTurns = (i: number) =>
    provider.calls[i]!.transcript.filter((t) => t.role === 'user').map((t) => t.content as string);
  expect(userTurns(0)[0]).toMatch(/^<contact_focus [^>]*>\n\{"name":"J\. Berg","identities":\[\{"kind":"email"/);
  // The rename reaches the next question, on every replayed turn; the first request is unchanged.
  expect(userTurns(1).map((c) => c.startsWith(contactFocusText(contactFocusOf(db, first.chatId)!)))).toEqual([
    true,
    true,
  ]);
  expect(userTurns(1)[0]).toContain('"name":"Jonas Berg"');
  expect(
    db
      .prepare(
        "SELECT count(*) n FROM chat_messages WHERE content LIKE '%contact_focus%' OR context_snapshot LIKE '%Berg%'",
      )
      .get(),
  ).toEqual({ n: 0 });
});

// Value: protects=ask-backends "Key saved while Ask is open" (self-contained-mac-install 3.2): a key saved in Settings
// reaches the very next question, with no restart; fails_when=main reads the key once (process.env at boot) instead of
// per request; seam=createAskIpc env from the key store
it('a key saved between two questions lets the second through, with no restart', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'brief-askflow-keys-'));
  try {
    const keys = createAskKeyStore({
      stateDir,
      cipher: identityCipher,
      encryptionAvailable: () => true,
      env: () => ({ ANTHROPIC_API_KEY: '' }),
    });
    const provider = scriptedProvider([[text('answered'), done]]);
    const backends: string[] = [];
    const ask = createAskIpc({
      db: () => db,
      windows: () => [window as never],
      llmSettings: anthropicSettings,
      tools: async () => tools,
      backend: (id) => {
        backends.push(id);
        return createLoopBackend(id, { provider, runner: { sleep: async () => {} } });
      },
      env: () => keys.resolveRouterEnv(),
      announceChatsChanged: () => {},
    });
    const question = { chatId: null, parentMessageId: null, question: 'Where is the offsite?' };
    await expect(ask.handlers.askSend({ sender: { id: 1 } } as never, question)).rejects.toThrow(
      /ask-key-missing-anthropic$/,
    );
    expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual({ n: 0 });
    expect(backends).toEqual([]);

    keys.save('anthropic', 'sk-saved-in-settings');
    const sent = await ask.handlers.askSend({ sender: { id: 1 } } as never, question);
    expect((await settled(sent.assistantMessageId)).status).toBe('complete');
    expect(backends).toEqual(['anthropic']);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

it('validates selected record IDs at send and keeps them with only that turn', async () => {
  const { provider } = register([
    [text('One.'), done],
    [text('Two.'), done],
  ]);
  const first = await invoke<{ chatId: string; userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: null,
    parentMessageId: null,
    question: 'What was decided?',
    contextRecordIds: ['gmail:offsite', 'gmail:offsite'],
  });
  await settled(first.assistantMessageId);
  expect(JSON.parse(contextSnapshots(db, [first.userMessageId]).get(first.userMessageId)!)).toMatchObject({
    selectedRecordIds: ['gmail:offsite'],
  });
  expect(provider.calls[0]!.transcript[0]).toMatchObject({ content: expect.stringContaining('get_record') });
  await expect(
    invoke('brief:askSend', {
      chatId: first.chatId,
      parentMessageId: first.assistantMessageId,
      question: 'Removed?',
      contextRecordIds: ['missing-record'],
    }),
  ).rejects.toThrow('unavailable');
  expect(provider.calls).toHaveLength(1);
  db.prepare('DELETE FROM source_records WHERE id = ?').run('gmail:offsite');
  const next = await invoke<{ userMessageId: string; assistantMessageId: string }>('brief:askSend', {
    chatId: first.chatId,
    parentMessageId: first.assistantMessageId,
    question: 'Any follow-ups?',
  });
  await settled(next.assistantMessageId);
  expect(contextSnapshots(db, [next.userMessageId]).get(next.userMessageId)).not.toContain('selectedRecordIds');
  expect(provider.calls[1]!.transcript[0]).toMatchObject({ content: expect.stringContaining('What was decided?') });
  expect(provider.calls[1]!.transcript[0]!.content).not.toContain('gmail:offsite');
});

it('records provider openai, tier 1 and the model for an OpenAI answer (unify-ai-provider D8a)', async () => {
  const provider = scriptedProvider([[text('answered'), done]], 'openai');
  const backends: string[] = [];
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: () => ({ ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'openai' } }),
    tools: async () => tools,
    backend: (id) => {
      backends.push(id);
      return createLoopBackend(id, { provider, runner: { sleep: async () => {} } });
    },
    env: () => ({ OPENAI_API_KEY: 'openai-test' }),
    announceChatsChanged: () => {},
  });
  const question = { chatId: null, parentMessageId: null, question: 'Where is the offsite?' };
  const sent = await ask.handlers.askSend({ sender: { id: 1 } } as never, question);
  expect(await settled(sent.assistantMessageId)).toMatchObject({
    status: 'complete',
    provider: 'openai',
    tier: 1,
    modelId: 'gpt-6-sol',
  });
  expect(backends).toEqual(['openai']);
});

// Value: protects=ask-backends "No saved model" (D4): a question on Ollama reads the catalog again, then answers on the
// newest installed model, recorded as provider `local`; fails_when=the route uses a stale default or another vendor;
// seam=createAskIpc refreshOllama + ollamaAskDefault
it('a question on Ollama reads the catalog again and answers on the newest installed model', async () => {
  let newest: string | null = null;
  let refreshes = 0;
  const models: string[] = [];
  const provider = scriptedProvider([[text('From this Mac.'), done]], 'ollama');
  const ask = createAskIpc({
    db: () => db,
    windows: () => [window as never],
    llmSettings: () => ({ ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'ollama' as const } }),
    tools: async () => tools,
    backend: (id) => {
      const backend = createLoopBackend(id, { provider, runner: { sleep: async () => {} } });
      return {
        ...backend,
        run: (turn, host, signal) => {
          models.push(turn.modelId);
          return backend.run(turn, host, signal);
        },
      };
    },
    env: () => ({}),
    ollamaAskDefault: () => newest,
    refreshOllama: async () => {
      refreshes++;
      newest = 'qwen3:14b';
    },
    announceChatsChanged: () => {},
  });
  const { assistantMessageId } = await ask.handlers.askSend({ sender: { id: 1 } } as never, {
    chatId: null,
    parentMessageId: null,
    question: 'Hi?',
  });
  expect(await settled(assistantMessageId)).toMatchObject({
    status: 'complete',
    provider: 'local',
    modelId: 'qwen3:14b',
  });
  expect(refreshes).toBe(1);
  expect(models).toEqual(['qwen3:14b']);
});
