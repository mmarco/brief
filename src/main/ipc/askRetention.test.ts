/**
 * Ask replay and provider-dispatch fencing (retain-deleted-source-records, plan section 6; design Decision 4;
 * ask-chats "Purged evidence cannot enter subsequent Ask steps").
 *
 * The real Ask run owner (`createAskRun`), the real loop backend and runner, the real in-process MCP tools and the real
 * purge acceptance over a real Gmail import. The provider is a spy that records every request's transcript; tool
 * completion, the tool host and each provider step are held by deferred promises (never sleeps), so each race order is
 * driven exactly:
 *
 *   purge after a tool read, before its completion is recorded
 *   purge between a completed call and the next provider step
 *   purge while the history is being replayed (before the first request)
 *   purge after a request was dispatched (that request is not recalled; the next one is fenced)
 *   account Delete finished between a tool read and its completion (no evidence written back)
 *
 * In every order no later provider request carries the purged payload, no completion reattaches it, and generated
 * question/answer prose (including a quotation) stays as ordinary conversation context.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import {
  appendUserTurn,
  createChatWithFirstTurn,
  finishAssistantMessage,
  finishToolCall,
  getChatMessage,
  getToolCall,
  insertAssistantMessage,
  insertToolCall,
} from '../../db/ask/chats';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../../db/source/sourceRecordPurge';
import {
  beginSourceDisconnect,
  finishSourceAccountDeletion,
  removeSourceRecords,
} from '../../db/source/sourceRetention';
import { UNAVAILABLE_TOOL_RESULT } from '../../shared/web/sourceLifecycle';
import { connectInProcess, type BriefToolClient, type ToolCallResult } from '../../mcp/inProcess';
import { toolDeps } from '../../mcp/tools/testing';
import { getRecords } from '../../mcp/tools/getRecord';
import { createLoopBackend } from '../../ask/backends/loop';
import { call, done, scriptedProvider, text, type Round, type ScriptedProvider } from '../../ask/backends/testing';
import type { ToolHost } from '../../ask/backends/types';
import { ProviderError, type ToolChatDelta } from '../../llm/providers/types';
import { DEFAULT_LLM_SETTINGS, type ChatMessage } from '../../shared/web/types';
import type { EventName } from '../../shared/web/ipc/contract';
import { createAskRun } from './askRun';
import { createAskIpc } from './ask';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const PURGED_WORD = 'purged tool payload quokkazest';
const KEPT_WORD = 'independent wombatberry';
const QUOTE = 'quote preserved in generated prose';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let h: RetentionFixture;
let client: BriefToolClient;
beforeEach(async () => {
  h = createRetentionFixture('gmail', { now: () => NOW });
  h.deliver('a', `The ${PURGED_WORD} is the plan.`);
  h.deliver('b', `The ${KEPT_WORD} stays.`);
  await h.drainProjection();
  client = await connectInProcess(toolDeps(h.db), () => {});
});
afterEach(async () => {
  await client.close();
  h.close();
});

const idOf = (key: string) => h.recordId(key);

/** Accept Delete from Brief only: the boundary every read, capture and dispatch must honour from now on. */
function acceptPurge(key: string): string {
  const preview = previewRecordDeletion(h.db, idOf(key));
  if (!preview) throw new Error(`nothing to delete for ${key}`);
  return acceptRecordDeletion(h.db, preview, NOW).id;
}

/** A round that announces it was requested, then waits for the test before streaming its deltas. */
function heldRound(started: Deferred, gate: Deferred, deltas: ToolChatDelta[]): Round {
  return async function* () {
    started.resolve();
    await gate.promise;
    for (const d of deltas) yield d;
  };
}

/** The real tool host, with optional holds around one tool call's completion (after its real read). */
function host(holds: Map<string, { read: Deferred; release: Deferred }> = new Map()): ToolHost {
  return {
    tools: () => client.tools(),
    async call(name, args, signal): Promise<ToolCallResult> {
      const result = await client.call(name, args, signal);
      const ids = (args['ids'] as string[] | undefined) ?? [];
      const hold = holds.get(ids.join(','));
      if (hold) {
        hold.read.resolve();
        await hold.release.promise;
      }
      return result;
    },
  };
}

interface Harness {
  provider: ScriptedProvider;
  run: ReturnType<typeof createAskRun>;
  settled: Promise<ChatMessage>;
  events: Array<{ name: EventName; payload: unknown }>;
}

function harness(
  answerId: string,
  rounds: Round[],
  opts: { tools?: () => Promise<ToolHost>; holds?: Map<string, { read: Deferred; release: Deferred }> } = {},
): Harness {
  const provider = scriptedProvider(rounds);
  const finished = deferred<ChatMessage>();
  const events: Harness['events'] = [];
  const run = createAskRun({
    db: () => h.db,
    send: (name, ...payload) => {
      events.push({ name, payload: payload[0] });
      const state = payload[0] as { message?: ChatMessage } | undefined;
      if (name === 'onChatState' && state?.message?.id === answerId) finished.resolve(state.message);
    },
    now: () => NOW,
    setTimer: setTimeout,
    clearTimer: clearTimeout,
    settings: () => DEFAULT_LLM_SETTINGS,
    tools: opts.tools ?? (async () => host(opts.holds)),
    backend: () => createLoopBackend('anthropic', { provider }),
    resolveRoute: () => ({
      ready: true,
      backend: 'anthropic',
      route: { backend: 'anthropic', tier: 1, modelId: 'm', downgradeReason: null, reasoningEffort: null },
    }),
    announceChatsChanged: () => {},
  });
  return { provider, run, settled: finished.promise, events };
}

const request = (p: ScriptedProvider, i: number): string => JSON.stringify(p.calls[i]?.transcript ?? null);

/** Associations written for `answerId` that still bind source content (a representation), by record. */
function contentBoundRecords(answerId: string): string[] {
  return (
    h.db
      .prepare(
        'SELECT DISTINCT record_id FROM ask_source_version_refs WHERE message_id=? AND representation_id IS NOT NULL',
      )
      .all(answerId) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
}

/** A finished earlier answer on the chat that read `keys` whole and whose prose quotes without the payload. */
async function chatWithHistory(keys: string[]): Promise<{ chatId: string; answerId: string; callId: string }> {
  const { chatId, userMessageId } = createChatWithFirstTurn(h.db, { question: 'What is the plan?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
  const outcome = await getRecords(toolDeps(h.db), { ids: keys.map(idOf) });
  if (!outcome.ok) throw new Error(outcome.error);
  const callId = insertToolCall(
    h.db,
    { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: { ids: keys.map(idOf) } },
    NOW,
  );
  finishToolCall(
    h.db,
    {
      toolCallId: callId,
      ok: true,
      resultText: JSON.stringify(outcome.data),
      sent: outcome.sent,
      owners: outcome.owners ?? [],
    },
    NOW,
  );
  finishAssistantMessage(
    h.db,
    { messageId: assistantMessageId, content: `As the record said, "${QUOTE}".`, status: 'complete', finish: 'stop' },
    NOW,
  );
  return { chatId, answerId: assistantMessageId, callId };
}

function followUp(chatId: string, parentId: string): string {
  const { userMessageId } = appendUserTurn(
    h.db,
    { chatId, parentMessageId: parentId, question: 'And what next?' },
    NOW,
  );
  return insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW).assistantMessageId;
}

describe('Ask provider dispatch is fenced by the source-evidence deletion boundary', () => {
  it('leaves ordinary streaming unchanged: the next request replays the exact tool result', async () => {
    const { userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const raw = await client.call('get_record', { ids: [idOf('a')] });
    const t = harness(assistantMessageId, [
      [call('t1', 'get_record', { ids: [idOf('a')] }), done],
      [text('The plan is set.'), done],
    ]);
    t.run.start(assistantMessageId);
    const message = await t.settled;

    expect(message).toMatchObject({ status: 'complete', content: 'The plan is set.' });
    const replayed = t.provider.calls[1]!.transcript.find((i) => i.role === 'tool');
    expect(replayed).toMatchObject({ role: 'tool', toolCallId: 't1', content: raw.text, cacheBreakpoint: true });
    expect(contentBoundRecords(assistantMessageId)).toEqual([idOf('a')]);
  });

  it('purge after a tool read but before its completion: no later request carries it and nothing reattaches it', async () => {
    const { userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const hold = { read: deferred(), release: deferred() };
    const t = harness(
      assistantMessageId,
      [
        [call('t1', 'get_record', { ids: [idOf('a')] }), done],
        [text('Gone.'), done],
      ],
      { holds: new Map([[idOf('a'), hold]]) },
    );
    t.run.start(assistantMessageId);
    await hold.read.promise; // the tool has read the record; its completion is not recorded yet
    acceptPurge('a');
    hold.release.resolve();
    const message = await t.settled;

    const next = request(t.provider, 1);
    expect(next).not.toContain(PURGED_WORD);
    expect(next).toContain('Deleted from Brief');
    expect(contentBoundRecords(assistantMessageId)).not.toContain(idOf('a'));
    const activity = t.events.filter((e) => e.name === 'onChatTool').at(-1)!.payload as {
      toolCall: { status: string; purgedRecordIds?: string[]; resultText: string };
    };
    expect(activity.toolCall).toMatchObject({ status: 'ok', purgedRecordIds: [idOf('a')] });
    expect(activity.toolCall.resultText).not.toContain(PURGED_WORD);
    expect(message.status).toBe('complete');
  });

  it('purge between a completed call and the next provider step: that step omits it, an independent call stays exact', async () => {
    const { userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const holdB = { read: deferred(), release: deferred() };
    const t = harness(
      assistantMessageId,
      [
        [call('t1', 'get_record', { ids: [idOf('a')] }), call('t2', 'get_record', { ids: [idOf('b')] }), done],
        [text('Done.'), done],
      ],
      { holds: new Map([[idOf('b'), holdB]]) },
    );
    t.run.start(assistantMessageId);
    await holdB.read.promise; // call t1 completed and was recorded; t2 is still running
    const job = acceptPurge('a');
    holdB.release.resolve();
    await t.settled;

    const next = request(t.provider, 1);
    expect(next).not.toContain(PURGED_WORD);
    expect(next).toContain('Deleted from Brief');
    expect(next).toContain(KEPT_WORD);
    // Bound before acceptance by t1 only; the purge pages then remove it, and nothing rebinds it.
    const refsOfA = () =>
      h.db
        .prepare('SELECT count(*) n FROM ask_source_version_refs WHERE record_id=? AND representation_id IS NOT NULL')
        .get(idOf('a'));
    expect(refsOfA()).toEqual({ n: 1 });
    // The live activity of the call completed before acceptance is re-announced without the evidence.
    const t1 = t.events
      .filter((e) => e.name === 'onChatTool')
      .map((e) => (e.payload as { toolCall: { seq: number; resultText: string; purgedRecordIds?: string[] } }).toolCall)
      .filter((c) => c.seq === 0)
      .at(-1)!;
    expect(t1.purgedRecordIds).toEqual([idOf('a')]);
    expect(t1.resultText).not.toContain(PURGED_WORD);
    expect(runRecordPurgePages(h.db, job).status).toBe('complete');
    expect(contentBoundRecords(assistantMessageId)).toEqual([idOf('b')]);
  });

  it('purge while the history is replayed: the first request omits it and keeps the generated quote', async () => {
    const history = await chatWithHistory(['a']);
    const answerId = followUp(history.chatId, history.answerId);
    const tools = deferred<ToolHost>();
    const t = harness(answerId, [[text('Next.'), done]], { tools: () => tools.promise });
    t.run.start(answerId);
    acceptPurge('a'); // the run has read its branch; the provider has not been asked
    tools.resolve(host());
    await t.settled;

    const first = request(t.provider, 0);
    expect(first).not.toContain(PURGED_WORD);
    expect(first).toContain('Deleted from Brief');
    expect(first).toContain(QUOTE);
  });

  it('purge after a request was dispatched: that request is not recalled, every later one is fenced', async () => {
    const history = await chatWithHistory(['a']);
    const answerId = followUp(history.chatId, history.answerId);
    const started = deferred();
    const gate = deferred();
    const t = harness(answerId, [
      heldRound(started, gate, [call('t1', 'get_record', { ids: [idOf('b')] }), done]),
      [text('Next.'), done],
    ]);
    t.run.start(answerId);
    await started.promise;
    acceptPurge('a');
    gate.resolve();
    await t.settled;

    // Already sent before acceptance; nothing claims it was taken back.
    expect(request(t.provider, 0)).toContain(PURGED_WORD);
    const next = request(t.provider, 1);
    expect(next).not.toContain(PURGED_WORD);
    expect(next).toContain('Deleted from Brief');
    expect(next).toContain(QUOTE);
    expect(next).toContain(KEPT_WORD);
  });

  it('replays an affected legacy mixed call as wholly unavailable and an independent legacy call exactly', async () => {
    const { chatId, userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const legacy = (seq: number, resultText: string, ids: string[]): string => {
      const id = insertToolCall(h.db, { messageId: assistantMessageId, seq, name: 'search', arguments: {} }, NOW);
      // A row written before source-owned evidence: raw result text, no manifest.
      h.db
        .prepare("UPDATE chat_tool_calls SET status='ok',result_text=?,record_ids_json=?,finished_at=? WHERE id=?")
        .run(resultText, JSON.stringify(ids), NOW, id);
      return id;
    };
    legacy(0, `{"mixed":"${PURGED_WORD} beside ${KEPT_WORD}"}`, [idOf('a'), idOf('b')]);
    legacy(1, `{"only":"${KEPT_WORD}"}`, [idOf('b')]);
    finishAssistantMessage(h.db, { messageId: assistantMessageId, content: QUOTE, status: 'complete' }, NOW);
    const answerId = followUp(chatId, assistantMessageId);
    const tools = deferred<ToolHost>();
    const t = harness(answerId, [[text('Next.'), done]], { tools: () => tools.promise });
    t.run.start(answerId);
    acceptPurge('a');
    tools.resolve(host());
    await t.settled;

    const results = t.provider.calls[0]!.transcript.filter((i) => i.role === 'tool').map((i) => i.content);
    expect(results).toEqual([UNAVAILABLE_TOOL_RESULT, `{"only":"${KEPT_WORD}"}`]);
    expect(request(t.provider, 0)).toContain(QUOTE);
  });

  it('an account Delete finished between a tool read and its completion writes no evidence back', async () => {
    const { userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const hold = { read: deferred(), release: deferred() };
    const t = harness(
      assistantMessageId,
      [
        [call('t1', 'get_record', { ids: [idOf('a')] }), done],
        [text('Gone.'), done],
      ],
      { holds: new Map([[idOf('a'), hold]]) },
    );
    t.run.start(assistantMessageId);
    await hold.read.promise;
    const a = idOf('a');
    beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
    removeSourceRecords(h.db, 'gmail', h.accountId);
    finishSourceAccountDeletion(h.db, 'gmail', h.accountId);
    hold.release.resolve();
    await t.settled;

    expect(request(t.provider, 1)).not.toContain(PURGED_WORD);
    expect(contentBoundRecords(assistantMessageId)).toEqual([]);
    expect(h.db.prepare('SELECT count(*) n FROM source_record_versions WHERE record_id=?').get(a)).toEqual({ n: 0 });
    expect(
      h.db.prepare("SELECT count(*) n FROM source_evidence_representations WHERE text LIKE '%quokkazest%'").get(),
    ).toEqual({
      n: 0,
    });
  });

  it('keeps Stop and the real error status when a purge lands mid-answer', async () => {
    const { userMessageId } = createChatWithFirstTurn(h.db, { question: 'Plan?' }, NOW);
    const stopped = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW).assistantMessageId;
    const hold = { read: deferred(), release: deferred() };
    const s = harness(stopped, [[call('t1', 'get_record', { ids: [idOf('a')] }), done]], {
      holds: new Map([[idOf('a'), hold]]),
    });
    s.run.start(stopped);
    await hold.read.promise;
    acceptPurge('a');
    s.run.cancel(stopped);
    hold.release.resolve();
    expect((await s.settled).status).toBe('cancelled');
    expect(contentBoundRecords(stopped)).toEqual([]);

    // A purge that lands while the call is reading, then a provider failure on the next request: the request that
    // failed was fenced (it was really sent, without the record), and the answer keeps the provider's own error.
    const failedWord = 'failed answer pangolinmint';
    h.deliver('c', `The ${failedWord} was read.`);
    const failed = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW).assistantMessageId;
    const holdC = { read: deferred(), release: deferred() };
    const f = harness(
      failed,
      [
        [call('t2', 'get_record', { ids: [idOf('c')] }), done],
        new ProviderError('anthropic', 'bad request', { status: 400 }),
      ],
      { holds: new Map([[idOf('c'), holdC]]) },
    );
    f.run.start(failed);
    await holdC.read.promise;
    acceptPurge('c');
    holdC.release.resolve();
    const message = await f.settled;
    expect(message).toMatchObject({ status: 'error', error: 'anthropic 400: bad request' });
    expect(f.provider.calls).toHaveLength(2);
    expect(request(f.provider, 1)).toContain('t2');
    expect(request(f.provider, 1)).not.toContain(failedWord);
    expect(contentBoundRecords(failed)).toEqual([]);
    expect(getChatMessage(h.db, failed)?.status).toBe('error');
    const toolRow = h.db.prepare('SELECT id FROM chat_tool_calls WHERE message_id=?').get(failed) as { id: string };
    expect(getToolCall(h.db, toolRow.id)?.status).toBe('ok');
  });
});

describe('per-question context provenance', () => {
  async function sendWithContext(result: ToolCallResult): Promise<string | null> {
    const ipc = createAskIpc({
      db: () => h.db,
      windows: () => [],
      llmSettings: () => DEFAULT_LLM_SETTINGS,
      tools: async () => ({ tools: async () => [], call: async () => result }),
      backend: (id) => ({
        id,
        kind: 'loop',
        async *run() {
          yield { type: 'done' as const, finish: 'stop' as const };
        },
      }),
      // A configured selected backend: a missing key is refused before the context read (REV-24).
      env: () => ({ OPENROUTER_API_KEY: 'test-key' }),
      announceChatsChanged: () => {},
      now: () => NOW,
    });
    // The registry passes the IPC event first; this domain handler never reads it.
    const sent = await ipc.handlers.askSend({} as never, { chatId: null, parentMessageId: null, question: 'Hi?' });
    return (
      h.db.prepare('SELECT context_snapshot FROM chat_messages WHERE id=?').get(sent.userMessageId) as {
        context_snapshot: string | null;
      }
    ).context_snapshot;
  }

  it('audits the real brief_context: it reports no record it sent and no record-derived value', async () => {
    const result = await client.call('brief_context', {});
    expect(result.ok).toBe(true);
    expect(result.sent).toEqual([]);
    expect((result.owners ?? []).flatMap((o) => o.recordIds)).toEqual([]);
  });

  it('keeps a context snapshot that no record owns', async () => {
    expect(await sendWithContext({ ok: true, text: '{"accounts":[]}', sent: [], owners: [] })).toBe('{"accounts":[]}');
  });

  it('refuses to store a context snapshot that carries record-owned evidence', async () => {
    const outcome = await getRecords(toolDeps(h.db), { ids: [idOf('a')] });
    if (!outcome.ok) throw new Error(outcome.error);
    expect(await sendWithContext({ ok: true, text: JSON.stringify(outcome.data), sent: outcome.sent })).toBeNull();
    expect(
      await sendWithContext({
        ok: true,
        text: '{"n":"x"}',
        sent: [],
        owners: [{ path: ['n'], recordIds: [idOf('a')] }],
      }),
    ).toBeNull();
  });
});
