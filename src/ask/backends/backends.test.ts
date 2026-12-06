import { describe, expect, it } from 'vitest';
import { createLlmapiLimiter, type LlmapiLimiter } from '../../llm/llmapiLimiter';
import { createProviderGate } from '../../llm/matchingGate';
import { ProviderError } from '../../llm/providers/types';
import { createAskBackend } from './registry';
import { createLoopBackend } from './loop';
import { resolveAskBackendId, type AskEvent, type AskTurn } from './types';
import { call, done, fakeHost, scriptedProvider, text, type ScriptedProvider } from './testing';

const turn: AskTurn = {
  modelId: 'm',
  system: 'SYS',
  transcript: [{ role: 'user', content: 'What did Ana say?', cacheBreakpoint: true }],
};
const collect = async (it: AsyncIterable<AskEvent>) => {
  const out: AskEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};
const noSleep = { sleep: async () => {} };

describe('backend registry', () => {
  it('resolves an unknown or missing id to Claude', () => {
    expect(resolveAskBackendId('codex')).toBe('anthropic');
    expect(resolveAskBackendId(undefined)).toBe('anthropic');
    // The retired Ollama id is mapped by preferences (v15), not here.
    expect(resolveAskBackendId('ollama')).toBe('anthropic');
    expect(resolveAskBackendId('llamacpp')).toBe('llamacpp');
    expect(resolveAskBackendId('llmapi')).toBe('llmapi');
    const deps = {
      anthropic: () => scriptedProvider([]),
      llmapi: () => scriptedProvider([], 'llmapi'),
      openrouter: () => scriptedProvider([], 'openrouter'),
      openai: () => scriptedProvider([], 'openai'),
      llamacpp: () => scriptedProvider([], 'llamacpp'),
    };
    expect(createAskBackend('something-new', deps)).toMatchObject({ id: 'anthropic', kind: 'loop' });
    expect(createAskBackend('llamacpp', deps)).toMatchObject({ id: 'llamacpp', kind: 'loop' });
    expect(createAskBackend('llmapi', deps)).toMatchObject({ id: 'llmapi', kind: 'loop' });
    expect(createAskBackend('openrouter', deps)).toMatchObject({ id: 'openrouter', kind: 'loop' });
    expect(resolveAskBackendId('openai')).toBe('openai');
    expect(createAskBackend('openai', deps)).toMatchObject({ id: 'openai', kind: 'loop' });
  });
});

describe('loop backends', () => {
  it('streams a text-only answer with no tool calls', async () => {
    const provider = scriptedProvider([[text('Hel'), text('lo'), done]]);
    const out = await collect(
      createLoopBackend('anthropic', { provider }).run(turn, fakeHost(), new AbortController().signal),
    );
    expect(out).toEqual([
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
      { type: 'done', finish: 'stop' },
    ]);
    expect(provider.calls[0]).toMatchObject({
      system: 'SYS',
      tools: ['brief_context', 'search', 'get_record'],
      toolChoice: 'auto',
    });
  });

  it('runs a tool, feeds its result back, then streams the answer', async () => {
    const provider = scriptedProvider([
      [text('Let me look.'), call('t1', 'search', { query: 'Ana' }), done],
      [text('Ana said hi.'), done],
    ]);
    const host = fakeHost(() => ({ ok: true, text: '{"records":[1]}', sent: [] }));
    const out = await collect(
      createLoopBackend('anthropic', { provider }).run(turn, host, new AbortController().signal),
    );
    expect(out.map((e) => e.type)).toEqual(['text', 'tool-call', 'tool-result', 'text', 'done']);
    expect(host.calls).toEqual([{ name: 'search', args: { query: 'Ana' } }]);
    expect(provider.calls[1]!.transcript.slice(1)).toEqual([
      {
        role: 'assistant',
        content: 'Let me look.',
        toolCalls: [{ id: 't1', name: 'search', arguments: { query: 'Ana' } }],
      },
      { role: 'tool', toolCallId: 't1', name: 'search', content: '{"records":[1]}', cacheBreakpoint: true },
    ]);
  });

  it('retries once before the first output of the first request, never after output', async () => {
    const busy = () => new ProviderError('anthropic', 'overloaded', { retryable: true, retryAfterMs: 1 });
    const retried = scriptedProvider([busy(), [text('ok'), done]]);
    expect(
      (
        await collect(
          createLoopBackend('anthropic', { provider: retried, runner: noSleep }).run(
            turn,
            fakeHost(),
            new AbortController().signal,
          ),
        )
      ).map((e) => e.type),
    ).toEqual(['text', 'done']);

    const twice = scriptedProvider([busy(), busy()]);
    await expect(
      collect(
        createLoopBackend('anthropic', { provider: twice, runner: noSleep }).run(
          turn,
          fakeHost(),
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow('overloaded');

    const late = scriptedProvider([[call('t1', 'search'), done], busy()]);
    await expect(
      collect(
        createLoopBackend('anthropic', { provider: late, runner: noSleep }).run(
          turn,
          fakeHost(),
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow('overloaded');
    const afterText = scriptedProvider([
      async function* () {
        yield text('par');
        throw busy();
      },
    ]);
    await expect(
      collect(
        createLoopBackend('anthropic', { provider: afterText, runner: noSleep }).run(
          turn,
          fakeHost(),
          new AbortController().signal,
        ),
      ),
    ).rejects.toThrow('overloaded');
  });

  it('calls tools natively on the llama.cpp backend, never through the plain stream', async () => {
    const provider = scriptedProvider(
      [
        [call('t1', 'search', { query: 'Ana' }), done],
        [text('Found it.'), done],
      ],
      'llamacpp',
    );
    const out = await collect(
      createLoopBackend('llamacpp', { provider }).run(turn, fakeHost(), new AbortController().signal),
    );
    expect(out.filter((e) => e.type === 'tool-call')).toEqual([
      { type: 'tool-call', id: 't1', name: 'search', args: { query: 'Ana' } },
    ]);
    expect(provider.calls).toHaveLength(2);
    expect(provider.plainCalls).toEqual([]);
  });
});

describe('the llmapi.ai limiter around an LLM API answer (add-inbox-priorities D3)', () => {
  const answerLimiter = () => {
    const limiter = createLlmapiLimiter({ now: () => 0 });
    let open = 0;
    let ended = 0;
    const askStarted = limiter.askStarted.bind(limiter);
    limiter.askStarted = () => {
      open++;
      const end = askStarted();
      return () => {
        ended++;
        end();
      };
    };
    return { limiter, counts: () => ({ open, ended }) };
  };
  const depsWith = (llmapi: ScriptedProvider, limiter: LlmapiLimiter) => ({
    anthropic: () => scriptedProvider([[text('a'), done]]),
    llmapi: () => llmapi,
    openrouter: () => scriptedProvider([[text('o'), done]], 'openrouter'),
    openai: () => scriptedProvider([[text('g'), done]], 'openai'),
    llamacpp: () => scriptedProvider([[text('l'), done]], 'llamacpp'),
    llmapiLimiter: limiter,
  });

  it('holds matching for one whole answer, all its tool rounds included, and releases it at the end', async () => {
    const { limiter, counts } = answerLimiter();
    const seen: boolean[] = [];
    const provider = scriptedProvider(
      [
        [call('t1', 'search', { query: 'Ana' }), done],
        [text('Ana said hi.'), done],
      ],
      'llmapi',
    );
    const host = fakeHost(() => {
      seen.push(limiter.tryStartMatch().ok);
      return { ok: true, text: '{}', sent: [] };
    });
    await collect(
      createAskBackend('llmapi', depsWith(provider, limiter)).run(turn, host, new AbortController().signal),
    );
    expect(seen).toEqual([false]);
    expect(counts()).toEqual({ open: 1, ended: 1 });
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('releases matching when the answer fails or is stopped', async () => {
    const failing = answerLimiter();
    const refused = new ProviderError('llmapi', 'llmapi 401: no', { status: 401, retryable: false });
    const err = await collect(
      createAskBackend('llmapi', depsWith(scriptedProvider([refused], 'llmapi'), failing.limiter)).run(
        turn,
        fakeHost(),
        new AbortController().signal,
      ),
    ).catch((e: unknown) => e);
    expect(err).toBe(refused);
    expect(failing.counts()).toEqual({ open: 1, ended: 1 });
    expect(failing.limiter.tryStartMatch()).toEqual({ ok: true });

    const stopped = answerLimiter();
    const stop = new AbortController();
    const events = createAskBackend(
      'llmapi',
      depsWith(scriptedProvider([[text('a'), text('b'), done]], 'llmapi'), stopped.limiter),
    ).run(turn, fakeHost(), stop.signal);
    for await (const event of events) {
      expect(event).toEqual({ type: 'text', text: 'a' });
      stop.abort();
      break;
    }
    expect(stopped.counts()).toEqual({ open: 1, ended: 1 });
    expect(stopped.limiter.tryStartMatch()).toEqual({ ok: true });
  });

  it('leaves the limiter alone on the Claude, OpenRouter and local backends', async () => {
    const { limiter, counts } = answerLimiter();
    const deps = depsWith(scriptedProvider([], 'llmapi'), limiter);
    await collect(createAskBackend('anthropic', deps).run(turn, fakeHost(), new AbortController().signal));
    await collect(createAskBackend('openrouter', deps).run(turn, fakeHost(), new AbortController().signal));
    await collect(createAskBackend('llamacpp', deps).run(turn, fakeHost(), new AbortController().signal));
    expect(counts()).toEqual({ open: 0, ended: 0 });
  });
});

describe('the provider gates around OpenRouter and OpenAI answers (unify-ai-provider D6)', () => {
  it('holds the gate of the answering provider for one whole answer, and no other gate', async () => {
    const openrouter = createProviderGate({ now: () => 0 });
    const openai = createProviderGate({ now: () => 0 });
    const llmapi = createLlmapiLimiter({ now: () => 0 });
    const seen: Record<string, boolean>[] = [];
    const host = fakeHost(() => {
      seen.push({
        openrouter: openrouter.tryStartMatch().ok,
        openai: openai.tryStartMatch().ok,
      });
      return { ok: true, text: '{}', sent: [] };
    });
    const rounds = () => [
      [call('t1', 'search', { query: 'Ana' }), done],
      [text('Ana said hi.'), done],
    ];
    const deps = {
      anthropic: () => scriptedProvider(rounds()),
      llmapi: () => scriptedProvider(rounds(), 'llmapi'),
      openrouter: () => scriptedProvider(rounds(), 'openrouter'),
      openai: () => scriptedProvider(rounds(), 'openai'),
      llamacpp: () => scriptedProvider(rounds(), 'llamacpp'),
      llmapiLimiter: llmapi,
      matchingGates: { openrouter, openai },
    };
    await collect(createAskBackend('openrouter', deps).run(turn, host, new AbortController().signal));
    await collect(createAskBackend('openai', deps).run(turn, host, new AbortController().signal));
    await collect(createAskBackend('anthropic', deps).run(turn, host, new AbortController().signal));
    await collect(createAskBackend('llamacpp', deps).run(turn, host, new AbortController().signal));
    expect(seen).toEqual([
      { openrouter: false, openai: true },
      { openrouter: true, openai: false },
      { openrouter: true, openai: true },
      { openrouter: true, openai: true },
    ]);
    expect(openrouter.tryStartMatch()).toEqual({ ok: true });
    expect(openai.tryStartMatch()).toEqual({ ok: true });
    expect(llmapi.tryStartMatch()).toEqual({ ok: true });
  });
});
