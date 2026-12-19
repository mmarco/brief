import { expect, expectTypeOf, it } from 'vitest';
import { open } from '../../db/index.js';
import { createChatWithFirstTurn, getChatMessage, insertAssistantMessage } from '../../db/ask/chats.js';
import { DEFAULT_LLM_SETTINGS } from '../../shared/web/types.js';
import { ASK_KEY_MISSING_TEXT } from '../../shared/web/askBackends.js';
import type { FencedAskTurn } from '../../ask/backends/types.js';
import { createAskBackend } from '../../ask/backends/registry.js';
import { done, scriptedProvider, text } from '../../ask/backends/testing.js';
import { createAskRun, type AskRunDeps } from './askRun.js';

it('builds every backend turn with its dispatch fence', () => {
  // The run owner can only hand a backend a turn whose fence is present (never optional, never undefined).
  expectTypeOf<Parameters<ReturnType<AskRunDeps['backend']>['run']>[0]>().toEqualTypeOf<FencedAskTurn>();
  expectTypeOf<FencedAskTurn['fence']>().not.toEqualTypeOf<undefined>();
  expectTypeOf<undefined>().not.toMatchTypeOf<FencedAskTurn['fence']>();
});

it('owns an aborting chat until its answer has settled', async () => {
  const db = open(':memory:');
  try {
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Hi?', contextSnapshot: null }, 1);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = createAskRun({
      db: () => db,
      send: () => {},
      now: () => 2,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      settings: () => DEFAULT_LLM_SETTINGS,
      tools: async () => ({ tools: async () => [], call: async () => ({ ok: true, text: '', sent: [] }) }),
      backend: (id) => ({
        id,
        kind: 'loop',
        async *run() {
          yield { type: 'text' as const, text: 'partial' };
          await gate;
          yield { type: 'done' as const, finish: 'cancelled' as const };
        },
      }),
      resolveRoute: () => ({
        ready: true,
        backend: 'ollama',
        route: { backend: 'ollama', tier: 0, modelId: 'qwen3:14b', downgradeReason: null, reasoningEffort: null },
      }),
      announceChatsChanged: () => {},
    });
    run.start(assistantMessageId);
    expect(run.isAnswering(chatId)).toBe(true);
    run.abortChat(chatId);
    expect(run.isAnswering(chatId)).toBe(true);
    run.cancel('unknown');
    release();
    for (let i = 0; i < 20 && run.isAnswering(chatId); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(run.isAnswering(chatId)).toBe(false);
    expect(getChatMessage(db, assistantMessageId)).toMatchObject({ status: 'cancelled', content: 'partial' });
  } finally {
    db.close();
  }
});

// Value: protects=REV-24 defense in depth, a backend that lost its key between askSend's check and the run start answers nothing; fails_when=the run calls a backend or tool for a refused route; why_new=design D4; seam=resolveRoute
it('an unconfigured route at run start saves an error naming the key and calls no backend', async () => {
  const db = open(':memory:');
  try {
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Hi?', contextSnapshot: null }, 1);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, 1);
    const backends: string[] = [];
    let toolHosts = 0;
    const run = createAskRun({
      db: () => db,
      send: () => {},
      now: () => 2,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      settings: () => DEFAULT_LLM_SETTINGS,
      tools: async () => {
        toolHosts++;
        return { tools: async () => [], call: async () => ({ ok: true, text: '', sent: [] }) };
      },
      backend: (id) => {
        backends.push(id);
        throw new Error('no backend may be built');
      },
      resolveRoute: () => ({ ready: false, backend: 'anthropic', modelId: 'claude-sonnet-5' }),
      announceChatsChanged: () => {},
    });
    run.start(assistantMessageId);
    for (let i = 0; i < 20 && run.isAnswering(chatId); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(getChatMessage(db, assistantMessageId)).toMatchObject({
      status: 'error',
      error: ASK_KEY_MISSING_TEXT.anthropic,
      provider: 'anthropic',
      modelId: 'claude-sonnet-5',
      downgradeReason: null,
    });
    expect(backends).toEqual([]);
    expect(toolHosts).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM chat_tool_calls').get() as { n: number }).n).toBe(0);
  } finally {
    db.close();
  }
});

// Value: protects=ask-backends "Switch to Ollama" (the message records provider `local` and the model name);
// fails_when=an Ollama answer is stored under another provider or without its model; seam=createAskRun + registry
it('ollama backend answers with provider local', async () => {
  const db = open(':memory:');
  try {
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Hi?', contextSnapshot: null }, 1);
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, 1);
    const ollama = scriptedProvider([[text('Hello from this Mac.'), done]], 'ollama');
    const cloud = () => {
      throw new Error('no cloud provider may be built');
    };
    const deps = { anthropic: cloud, llmapi: cloud, openrouter: cloud, openai: cloud, ollama: () => ollama };
    const run = createAskRun({
      db: () => db,
      send: () => {},
      now: () => 2,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      settings: () => DEFAULT_LLM_SETTINGS,
      tools: async () => ({ tools: async () => [], call: async () => ({ ok: true, text: '', sent: [] }) }),
      backend: (id) => createAskBackend(id, deps),
      resolveRoute: () => ({
        ready: true,
        backend: 'ollama',
        route: { backend: 'ollama', tier: 0, modelId: 'qwen3:14b', downgradeReason: null, reasoningEffort: null },
      }),
      announceChatsChanged: () => {},
    });
    run.start(assistantMessageId);
    for (let i = 0; i < 40 && run.isAnswering(chatId); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(getChatMessage(db, assistantMessageId)).toMatchObject({
      status: 'complete',
      content: 'Hello from this Mac.',
      provider: 'local',
      modelId: 'qwen3:14b',
      tier: 0,
      downgradeReason: null,
    });
    expect(ollama.calls).toHaveLength(1);
  } finally {
    db.close();
  }
});
