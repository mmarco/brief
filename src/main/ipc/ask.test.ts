/**
 * The Ask service's pure parts: the head-branch turns a transcript is built
 * from, and which backend answers. The whole flow is in askFlow.test.ts.
 */

import type { RouterEnv } from '../../llm/askRoute.js';
import { describe, expect, it } from 'vitest';
import { askRoute, branchTurns } from './ask.js';
import {
  DEFAULT_LLM_SETTINGS,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  type ChatMessage,
  type ChatToolCall,
  type ContextItem,
  type SourceEntry,
} from '../../shared/web/types.js';

const NOW = Date.UTC(2026, 8, 15, 12, 0);

function entry(contentId: string): SourceEntry {
  return {
    contentId,
    source: 'gmail',
    context: 'work',
    timestamp: NOW,
    title: 'Q3 launch sync',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd: 'body',
  };
}

function msg(id: string, role: 'user' | 'assistant'): ChatMessage {
  return {
    id,
    chatId: 'chat-1',
    parentId: null,
    siblingIndex: 0,
    siblingCount: 1,
    role,
    content: role === 'user' ? 'question' : 'answer',
    status: 'complete',
    finish: role === 'assistant' ? 'stop' : null,
    error: null,
    provider: null,
    modelId: null,
    tier: null,
    downgradeReason: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    citationsRemoved: false,
    notice: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function item(id: string, messageId: string, contentId: string): ContextItem {
  return {
    id,
    chatId: 'chat-1',
    messageId,
    contentId,
    entry: entry(contentId),
    origin: 'retrieval',
    attachedAt: NOW,
    sourceRemoved: false,
    toolCallId: null,
    sentAs: 'whole',
  };
}

function call(id: string, messageId: string): ChatToolCall {
  return {
    id,
    messageId,
    seq: 0,
    name: 'search',
    arguments: {},
    status: 'ok',
    error: null,
    resultText: '{}',
    recordIds: [],
    startedAt: NOW,
    finishedAt: NOW,
  };
}

describe('branchTurns', () => {
  const view = {
    messages: [msg('u-1', 'user'), msg('a-1', 'assistant'), msg('u-2', 'user'), msg('a-2', 'assistant')],
    items: [item('i-1', 'u-1', 'gmail:1'), item('i-2', 'u-2', 'imessage:2')],
    toolCalls: [call('t-1', 'a-1')],
  };

  it('gives each answer the tool calls it made', () => {
    const turns = branchTurns(view, 'a-2');
    expect(turns.map((t) => t.toolCalls.map((c) => c.id))).toEqual([[], ['t-1'], []]);
  });

  it('stops before the answer being written, so the model never sees an empty turn', () => {
    const turns = branchTurns(view, 'a-2');
    expect(turns.map((t) => t.message.id)).toEqual(['u-1', 'a-1', 'u-2']);
  });

  it('gives each user turn the sources that turn attached', () => {
    const turns = branchTurns(view, 'a-2');
    expect(turns[0]!.items.map((i) => i.contentId)).toEqual(['gmail:1']);
    expect(turns[1]!.items).toEqual([]);
    expect(turns[2]!.items.map((i) => i.contentId)).toEqual(['imessage:2']);
  });

  it('is empty when the answer is the first message on the branch', () => {
    expect(branchTurns({ messages: [msg('a-1', 'assistant')], items: [], toolCalls: [] }, 'a-1')).toEqual([]);
  });

  it('keeps every turn when the id is not on the branch', () => {
    expect(branchTurns(view, 'not-here').map((t) => t.message.id)).toEqual(['u-1', 'a-1', 'u-2', 'a-2']);
  });

  it('groups several sources attached by one turn', () => {
    const many = {
      messages: [msg('u-1', 'user'), msg('a-1', 'assistant')],
      items: [item('i-1', 'u-1', 'gmail:1'), item('i-2', 'u-1', 'gmail:2'), item('i-3', 'u-1', 'gmail:3')],
      toolCalls: [],
    };
    expect(branchTurns(many, 'a-1')[0]!.items.map((i) => i.contentId)).toEqual(['gmail:1', 'gmail:2', 'gmail:3']);
  });
});

describe('askRoute', () => {
  type Models = { anthropic: string | null; llmapi: string | null; openai: string | null; llamacpp: string | null };
  const settings = (backend: 'anthropic' | 'llmapi' | 'openai' | 'llamacpp', models: Partial<Models> = {}) => ({
    ...DEFAULT_LLM_SETTINGS,
    ask: { ...DEFAULT_LLM_SETTINGS.ask, backend, models: { ...DEFAULT_LLM_SETTINGS.ask.models, ...models } },
  });

  it('answers on Claude by default, with the saved Claude model', () => {
    expect(
      askRoute(settings('anthropic', { anthropic: 'claude-opus-5', llamacpp: null }), { ANTHROPIC_API_KEY: 'sk' }),
    ).toEqual({
      ready: true,
      backend: 'anthropic',
      route: { backend: 'anthropic', tier: 1, modelId: 'claude-opus-5', downgradeReason: null, reasoningEffort: null },
    });
  });

  it('answers on local Bonsai with its own model, whatever the Claude slot holds', () => {
    expect(
      askRoute(settings('llamacpp', { anthropic: 'claude-opus-5', llamacpp: 'bonsai-ptq1' }), {
        ANTHROPIC_API_KEY: 'sk',
      }),
    ).toEqual({
      ready: true,
      backend: 'llamacpp',
      route: { backend: 'llamacpp', tier: 0, modelId: 'bonsai-ptq1', downgradeReason: null, reasoningEffort: null },
    });
    expect(askRoute(settings('llamacpp'), { ANTHROPIC_API_KEY: 'sk' })).toEqual({
      ready: true,
      backend: 'llamacpp',
      route: {
        backend: 'llamacpp',
        tier: 0,
        modelId: 'Ternary-Bonsai-2-27B',
        downgradeReason: null,
        reasoningEffort: null,
      },
    });
  });

  it('ignores the personal-local override (all content may go to the chosen backend)', () => {
    expect(
      askRoute(settings('anthropic'), { ANTHROPIC_API_KEY: 'sk', BRIEF_LLM_PERSONAL_LOCAL: '1' } as RouterEnv).backend,
    ).toBe('anthropic');
  });

  it('refuses Claude without its key, never routing locally, and keeps the chosen model for the record (REV-24)', () => {
    expect(askRoute(settings('anthropic', { anthropic: 'claude-opus-5', llamacpp: 'bonsai-ptq1' }), {})).toEqual({
      ready: false,
      backend: 'anthropic',
      missingKey: 'ANTHROPIC_API_KEY',
      modelId: 'claude-opus-5',
    });
    expect(askRoute(settings('anthropic'), {})).toMatchObject({ ready: false, modelId: 'claude-sonnet-5' });
    // With no saved model, the refusal names the model the run would have used, env override included.
    expect(askRoute(settings('anthropic'), { BRIEF_LLM_MODEL_T1: 'claude-haiku-4-5' })).toMatchObject({
      modelId: 'claude-haiku-4-5',
    });
    expect(askRoute(settings('llmapi'), { BRIEF_LLM_MODEL_LLMAPI: 'qwen3.7-max' })).toMatchObject({
      ready: false,
      modelId: 'qwen3.7-max',
    });
  });

  it('answers on LLM API with its own model when its key is set', () => {
    expect(
      askRoute(settings('llmapi', { anthropic: 'claude-opus-5', llmapi: 'gemini-3.8-flash' }), {
        LLMAPI_API_KEY: 'lk',
      }),
    ).toEqual({
      ready: true,
      backend: 'llmapi',
      route: { backend: 'llmapi', tier: 1, modelId: 'gemini-3.8-flash', downgradeReason: null, reasoningEffort: null },
    });
    // The shipped default model picked by name keeps the effort it was benchmarked with.
    expect(askRoute(settings('llmapi', { llmapi: DEFAULT_LLMAPI_MODEL }), { LLMAPI_API_KEY: 'lk' })).toMatchObject({
      ready: true,
      route: { reasoningEffort: DEFAULT_LLMAPI_EFFORT },
    });
  });

  it('answers on OpenAI with its key, and refuses it without its key with the default model (unify-ai-provider)', () => {
    expect(askRoute(settings('openai'), { OPENAI_API_KEY: 'ok' })).toMatchObject({
      ready: true,
      backend: 'openai',
      route: { backend: 'openai', tier: 1, modelId: 'gpt-6-sol' },
    });
    expect(askRoute(settings('openai'), { ANTHROPIC_API_KEY: 'sk', LLMAPI_API_KEY: 'lk' })).toEqual({
      ready: false,
      backend: 'openai',
      missingKey: 'OPENAI_API_KEY',
      modelId: 'gpt-6-sol',
    });
  });

  it('refuses LLM API without its key, even with an Anthropic key, and never calls Claude (REV-24)', () => {
    expect(askRoute(settings('llmapi', { llmapi: 'gpt-6-sol' }), { ANTHROPIC_API_KEY: 'sk' })).toEqual({
      ready: false,
      backend: 'llmapi',
      missingKey: 'LLMAPI_API_KEY',
      modelId: 'gpt-6-sol',
    });
  });
});
