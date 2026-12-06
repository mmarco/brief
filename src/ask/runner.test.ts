import { describe, expect, it } from 'vitest';
import {
  canonicalArgs,
  MAX_CONSECUTIVE_TOOL_ERRORS,
  repeatedFailureResult,
  runToolLoop,
  TOOL_ERRORS_RESULT,
  TOOL_LIMIT_RESULT,
} from './runner';
import { ProviderError } from '../llm/providers/types';
import { nativeStep } from './backends/loop';
import type { AskEvent, AskTurn } from './backends/types';
import { call, done, fakeHost, scriptedProvider, text } from './backends/testing';

const turn: AskTurn = { modelId: 'm', system: 's', transcript: [{ role: 'user', content: 'q' }] };
const collect = async (it: AsyncIterable<AskEvent>) => {
  const out: AskEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};

describe('runToolLoop', () => {
  it('normalizes schema-declared strings only for local tool dispatch', async () => {
    const host = {
      ...fakeHost(),
      tools: async () => [
        {
          name: 'list_records',
          description: 'List records',
          inputSchema: {
            type: 'object',
            properties: {
              limit: { anyOf: [{ type: 'integer', minimum: 1, maximum: 100 }, { type: 'null' }] },
              whole: { type: ['boolean', 'null'] },
              inbox: { type: 'boolean' },
              query: { type: 'string' },
              nested: { type: 'object', properties: { limit: { type: 'integer' } } },
              ambiguous: { anyOf: [{ type: 'boolean' }, { type: 'string' }] },
            },
          },
        },
      ],
    };
    const quoted = {
      limit: '50',
      whole: 'true',
      inbox: 'false',
      query: '50',
      nested: { limit: '1' },
      ambiguous: 'true',
    };
    const typed = { limit: 50, whole: false, query: 'true', unknown: '42' };
    const invalid = { limit: '9007199254740992', whole: 'yes' };
    const otherSyntax = { limit: '5e1', whole: 'True' };
    const provider = scriptedProvider([
      [
        call('quoted', 'list_records', quoted),
        call('typed', 'list_records', typed),
        call('invalid', 'list_records', invalid),
        call('syntax', 'list_records', otherSyntax),
        call('unknown-tool', 'different_tool', quoted),
        done,
      ],
      [text('answer'), done],
    ]);
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(host.calls).toEqual([
      { name: 'list_records', args: { ...quoted, limit: 50, whole: true, inbox: false } },
      { name: 'list_records', args: typed },
      { name: 'list_records', args: invalid },
      { name: 'list_records', args: otherSyntax },
      { name: 'different_tool', args: quoted },
    ]);
    expect(out.find((event) => event.type === 'tool-call')).toMatchObject({
      args: { limit: '50', whole: 'true', inbox: 'false' },
    });
    expect(provider.calls[1]!.transcript[1]).toMatchObject({
      toolCalls: expect.arrayContaining([{ id: 'quoted', name: 'list_records', arguments: quoted }]),
    });
  });

  it('stops at the call limit, answers any extra call with a limit result, and asks once without tools', async () => {
    const provider = scriptedProvider([
      [call('a', 'search'), call('b', 'search'), done],
      [call('c', 'search'), call('d', 'search'), done],
      [text('Here is what I found.'), done],
    ]);
    const host = fakeHost();
    const out = await collect(
      runToolLoop(nativeStep(provider), turn, host, new AbortController().signal, { maxToolCalls: 3 }),
    );
    expect(host.calls).toHaveLength(3);
    expect(out.filter((e) => e.type === 'notice')).toEqual([{ type: 'notice', code: 'tool-limit' }]);
    expect(provider.calls.map((c) => c.toolChoice)).toEqual(['auto', 'auto', 'none']);
    expect(provider.calls[2]!.transcript.at(-1)).toMatchObject({
      role: 'tool',
      toolCallId: 'd',
      content: TOOL_LIMIT_RESULT,
      isError: true,
    });
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'stop' });
  });

  it("hands a call's replay data to the next request unchanged, and never to the stored tool-call event", async () => {
    const replay = { extra_content: { google: { thought_signature: 'sig' } } };
    const provider = scriptedProvider([
      [{ type: 'tool_call', call: { id: 'a', name: 'search', arguments: { query: 'x' }, replay } }, done],
      [text('answer'), done],
    ]);
    const out = await collect(runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal));
    expect(provider.calls[1]!.transcript[1]).toEqual({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'a', name: 'search', arguments: { query: 'x' }, replay }],
    });
    // ask.ts stores tool calls from this event: the replay data is not in it, so it is never persisted.
    expect(out.find((e) => e.type === 'tool-call')).toEqual({
      type: 'tool-call',
      id: 'a',
      name: 'search',
      args: { query: 'x' },
    });
  });

  it('switches to no tools once exactly the limit has run', async () => {
    const provider = scriptedProvider([
      [call('a', 'search'), call('b', 'search'), done],
      [text('answer'), done],
    ]);
    const out = await collect(
      runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal, { maxToolCalls: 2 }),
    );
    expect(provider.calls.map((c) => c.toolChoice)).toEqual(['auto', 'none']);
    expect(out.filter((e) => e.type === 'notice')).toHaveLength(1);
  });

  it('cancels a running tool call on Stop and ends as cancelled', async () => {
    const controller = new AbortController();
    const provider = scriptedProvider([[call('a', 'search'), done]]);
    let sawAbort = false;
    const host = fakeHost(
      (_n, _a, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            sawAbort = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
          queueMicrotask(() => controller.abort());
        }),
    );
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, controller.signal));
    expect(sawAbort).toBe(true);
    expect(out.map((e) => e.type)).toEqual(['tool-call', 'done']);
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'cancelled' });
  });

  it('passes a tool error result back so the model can recover', async () => {
    const provider = scriptedProvider([
      [call('a', 'get_record', { id: 'x' }), done],
      [call('b', 'search', { query: 'x' }), done],
      [text('ok'), done],
    ]);
    const host = fakeHost((name) =>
      name === 'get_record' ? { ok: false, text: 'Record not found', sent: [] } : { ok: true, text: '{}', sent: [] },
    );
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(out.filter((e) => e.type === 'tool-result').map((e) => (e as { ok: boolean }).ok)).toEqual([false, true]);
    expect(provider.calls[1]!.transcript.at(-1)).toEqual({
      role: 'tool',
      toolCallId: 'a',
      name: 'get_record',
      content: 'Record not found',
      isError: true,
      cacheBreakpoint: true,
    });
    // Only the newest round carries the cache breakpoint.
    expect(provider.calls[2]!.transcript.filter((i) => i.role === 'tool' && i.cacheBreakpoint)).toHaveLength(1);
  });

  it('turns a thrown tool into an error result rather than ending the answer', async () => {
    const provider = scriptedProvider([
      [call('a', 'search'), done],
      [text('fine'), done],
    ]);
    const out = await collect(
      runToolLoop(
        nativeStep(provider),
        turn,
        fakeHost(() => {
          throw Error('boom');
        }),
        new AbortController().signal,
      ),
    );
    expect(out.find((e) => e.type === 'tool-result')).toMatchObject({
      ok: false,
      text: expect.stringContaining('failed'),
    });
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'stop' });
  });

  it('never starts a requested tool once Stop was pressed during the model request', async () => {
    const controller = new AbortController();
    const provider = scriptedProvider([
      async function* () {
        yield call('a', 'search');
        controller.abort();
        yield done;
      },
    ]);
    const host = fakeHost();
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, controller.signal));
    expect(host.calls).toEqual([]);
    expect(out).toEqual([{ type: 'done', finish: 'cancelled' }]);
  });

  it('reports one usage figure per model request: the last running total', async () => {
    const u = (inputTokens: number, outputTokens: number) => ({
      type: 'usage' as const,
      inputTokens,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const provider = scriptedProvider([
      [u(100, 1), call('a', 'search'), u(100, 20), done],
      [u(300, 1), text('ok'), u(300, 40), done],
    ]);
    const out = await collect(runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal));
    expect(
      out
        .filter((e) => e.type === 'usage')
        .map((e) => [(e as { inputTokens: number }).inputTokens, (e as { outputTokens: number }).outputTokens]),
    ).toEqual([
      [100, 20],
      [300, 40],
    ]);
  });

  it('ends cancelled when the model stream is cancelled', async () => {
    const provider = scriptedProvider([[text('par'), { type: 'done', finish: 'cancelled' }]]);
    expect(
      (await collect(runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal))).at(-1),
    ).toEqual({ type: 'done', finish: 'cancelled' });
  });
});

describe('failed calls (broaden-ask-tools)', () => {
  const noContact = 'contactId: no such Contact';
  const refuseContact = (name: string, args: Record<string, unknown>) =>
    args['contactId'] === 'c-123'
      ? { ok: false, text: noContact, sent: [] }
      : { ok: true, text: `{"from":"${name}"}`, sent: [] };

  it('never runs an identical repeat of a failed call, and answers it with the first error', async () => {
    const provider = scriptedProvider([
      [call('a', 'search', { query: 'x', contactId: 'c-123' }), done],
      [call('b', 'search', { query: 'x', contactId: 'c-123' }), done],
      [text('answer'), done],
    ]);
    const host = fakeHost(refuseContact);
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(host.calls).toHaveLength(1);
    const results = out.filter((e) => e.type === 'tool-result') as Extract<AskEvent, { type: 'tool-result' }>[];
    expect(results.map((r) => r.ok)).toEqual([false, false]);
    expect(results[1]!.text).toBe(repeatedFailureResult(noContact));
    // The refused repeat is shown like any call.
    expect(out.filter((e) => e.type === 'tool-call').map((e) => (e as { id: string }).id)).toEqual(['a', 'b']);
    expect(provider.calls[2]!.transcript.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'b', isError: true });
  });

  it('treats reordered keys and an added null argument as the same call', async () => {
    const provider = scriptedProvider([
      [call('a', 'search', { query: 'x', contactId: 'c-123' }), done],
      [call('b', 'search', { contactId: 'c-123', mediaKind: null, query: 'x' }), done],
      [text('answer'), done],
    ]);
    const host = fakeHost(refuseContact);
    await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(host.calls).toHaveLength(1);
  });

  it('runs a corrected call', async () => {
    const provider = scriptedProvider([
      [call('a', 'search', { query: 'x', contactId: 'c-123' }), done],
      [call('b', 'search', { query: 'x' }), done],
      [text('answer'), done],
    ]);
    const host = fakeHost(refuseContact);
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(host.calls).toHaveLength(2);
    expect(out.filter((e) => e.type === 'tool-result').map((e) => (e as { ok: boolean }).ok)).toEqual([false, true]);
  });

  it(`closes tools without the tool-limit notice after ${MAX_CONSECUTIVE_TOOL_ERRORS} failures in a row`, async () => {
    const rounds = Array.from({ length: MAX_CONSECUTIVE_TOOL_ERRORS }, (_, i) => [
      call(`c${i}`, 'get_record', { id: `r${i}` }),
      done,
    ]);
    // The closing request still asks for a call: it is ignored.
    const provider = scriptedProvider([
      ...rounds,
      [call('late', 'search', { query: 'x' }), text('What I have.'), done],
    ]);
    const host = fakeHost(() => ({ ok: false, text: 'Record not found', sent: [] }));
    const out = await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(provider.calls.map((c) => c.toolChoice)).toEqual([
      ...Array(MAX_CONSECUTIVE_TOOL_ERRORS).fill('auto'),
      'none',
    ]);
    expect(host.calls).toHaveLength(MAX_CONSECUTIVE_TOOL_ERRORS);
    expect(out.filter((e) => e.type === 'notice')).toEqual([]);
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'stop' });
  });

  // Value: protects=the five-failure cap holds inside one batched response; fails_when=the cap is checked only after the batch; why_new=the earlier cap tests send one call per response; seam=none
  it('stops running a batch once its failures reach the cap, and answers the rest without running them', async () => {
    const batch = Array.from({ length: 8 }, (_, i) => call(`b${i}`, 'get_record', { ids: [`bad${i}`] }));
    const provider = scriptedProvider([
      [...batch, done],
      [text('What I have.'), done],
    ]);
    const host = fakeHost(() => ({ ok: false, text: 'Record not found', sent: [] }));
    await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(host.calls).toHaveLength(MAX_CONSECUTIVE_TOOL_ERRORS);
    const results = provider.calls[1]!.transcript.filter((i) => i.role === 'tool');
    expect(results.slice(MAX_CONSECUTIVE_TOOL_ERRORS).map((r) => r.role === 'tool' && r.content)).toEqual(
      Array(3).fill(TOOL_ERRORS_RESULT),
    );
    expect(provider.calls[1]!.toolChoice).toBe('none');
  });

  it('keeps tools open when a success breaks the run of failures', async () => {
    const fail = (i: number) => [call(`f${i}`, 'get_record', { id: `bad${i}` }), done];
    const provider = scriptedProvider([
      fail(0),
      fail(1),
      fail(2),
      fail(3),
      [call('ok', 'search', { query: 'x' }), done],
      fail(4),
      fail(5),
      fail(6),
      fail(7),
      [text('answer'), done],
    ]);
    const host = fakeHost((name) =>
      name === 'search' ? { ok: true, text: '{}', sent: [] } : { ok: false, text: 'Record not found', sent: [] },
    );
    await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    expect(provider.calls.every((c) => c.toolChoice === 'auto')).toBe(true);
    expect(host.calls).toHaveLength(9);
  });

  it('counts a refused repeat toward the run of failures and the call limit', async () => {
    const same = (id: string) => [call(id, 'search', { query: 'x', contactId: 'c-123' }), done];
    const provider = scriptedProvider([same('a'), same('b'), same('c'), [text('answer'), done]]);
    const host = fakeHost(refuseContact);
    const out = await collect(
      runToolLoop(nativeStep(provider), turn, host, new AbortController().signal, { maxToolCalls: 3 }),
    );
    expect(host.calls).toHaveLength(1);
    expect(out.filter((e) => e.type === 'notice')).toEqual([{ type: 'notice', code: 'tool-limit' }]);
  });

  it('never tells the model to try again', async () => {
    const provider = scriptedProvider([
      [call('a', 'search'), done],
      [text('fine'), done],
    ]);
    const out = await collect(
      runToolLoop(
        nativeStep(provider),
        turn,
        fakeHost(() => {
          throw Error('boom');
        }),
        new AbortController().signal,
      ),
    );
    const result = out.find((e) => e.type === 'tool-result') as Extract<AskEvent, { type: 'tool-result' }>;
    expect(result.text).not.toMatch(/try again/i);
    expect(repeatedFailureResult('x')).not.toMatch(/try again/i);
  });

  it('canonicalizes arguments: sorted keys, nulls dropped, arrays kept in order', () => {
    expect(canonicalArgs({ b: [2, 1], a: { d: null, c: 1 } })).toBe('{"a":{"c":1},"b":[2,1]}');
  });
});

describe('D46: nothing measures, caps or drops a prompt', () => {
  it('passes a 2 MB tool result to the provider byte-for-byte, and replays it unchanged on the next request', async () => {
    const big = JSON.stringify({ text: 'abé\n'.repeat(512 * 1024) }); // over 2 MB of JSON
    const provider = scriptedProvider([
      [call('a', 'get_record', { id: 'x' }), done],
      [call('b', 'search', { query: 'x' }), done],
      [text('ok'), done],
    ]);
    const host = fakeHost((name) =>
      name === 'get_record' ? { ok: true, text: big, sent: [] } : { ok: true, text: '{}', sent: [] },
    );
    await collect(runToolLoop(nativeStep(provider), turn, host, new AbortController().signal));
    const firstReplay = provider.calls[1]!.transcript.find((i) => i.role === 'tool' && i.toolCallId === 'a');
    const secondReplay = provider.calls[2]!.transcript.find((i) => i.role === 'tool' && i.toolCallId === 'a');
    expect(Buffer.byteLength(big)).toBeGreaterThan(2 * 1024 * 1024);
    expect(firstReplay).toMatchObject({ content: big });
    expect(secondReplay).toMatchObject({ content: big });
    expect(provider.calls[2]!.system).toBe(turn.system);
  });
  describe('rate limit mid-answer (benchmark-fast-ask-models D6)', () => {
    const rateLimited = () =>
      new ProviderError('llmapi', 'llmapi 429: requests per minute limit exceeded', {
        status: 429,
        retryable: true,
        retryAfterMs: 4_000,
      });
    const noSleep = { sleep: async () => undefined };

    it('retries a 429 on a later request once, after Retry-After, without re-running tool calls', async () => {
      const waits: number[] = [];
      const provider = scriptedProvider([[call('a', 'search'), done], rateLimited(), [text('answer'), done]]);
      const host = fakeHost();
      const out = await collect(
        runToolLoop(nativeStep(provider), turn, host, new AbortController().signal, {
          sleep: async (ms) => {
            waits.push(ms);
          },
        }),
      );
      expect(waits).toEqual([4_000]);
      expect(host.calls).toHaveLength(1);
      expect(provider.calls).toHaveLength(3);
      expect(provider.calls[2]!.transcript).toEqual(provider.calls[1]!.transcript);
      expect(out.at(-1)).toEqual({ type: 'done', finish: 'stop' });
    });

    it('fails when the retried request is refused again, keeping the tool calls made so far', async () => {
      const provider = scriptedProvider([[call('a', 'search'), done], rateLimited(), rateLimited()]);
      const out: AskEvent[] = [];
      await expect(
        (async () => {
          for await (const e of runToolLoop(
            nativeStep(provider),
            turn,
            fakeHost(),
            new AbortController().signal,
            noSleep,
          ))
            out.push(e);
        })(),
      ).rejects.toThrow(/429/);
      expect(out.map((e) => e.type)).toEqual(['tool-call', 'tool-result']);
    });

    it('does not retry a 429 that arrives after the request streamed text', async () => {
      const provider = scriptedProvider([
        [call('a', 'search'), done],
        async function* () {
          yield text('partial');
          throw rateLimited();
        },
        [text('never'), done],
      ]);
      await expect(
        collect(runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal, noSleep)),
      ).rejects.toThrow(/429/);
      expect(provider.calls).toHaveLength(2);
    });

    it('keeps other retryable errors to the first request only', async () => {
      const provider = scriptedProvider([
        [call('a', 'search'), done],
        new ProviderError('llmapi', 'upstream 503', { status: 503, retryable: true }),
        [text('never'), done],
      ]);
      await expect(
        collect(runToolLoop(nativeStep(provider), turn, fakeHost(), new AbortController().signal, noSleep)),
      ).rejects.toThrow(/503/);
      expect(provider.calls).toHaveLength(2);
    });
  });
});

describe('dispatch fence (retain-deleted-source-records, plan section 6)', () => {
  it('sends every provider request exactly what the fence returns, asked immediately before each request', async () => {
    const seen: number[] = [];
    let fences = 0;
    const fenced: AskTurn = {
      ...turn,
      fence: (transcript) => {
        fences++;
        seen.push(transcript.length);
        return transcript.map((item) => (item.role === 'tool' ? { ...item, content: `fenced ${fences}` } : item));
      },
    };
    // The first request's retry happens before any output, so it is asked again (and fenced again).
    const first = scriptedProvider([
      new ProviderError('anthropic', 'overloaded', { status: 529, retryable: true, retryAfterMs: 0 }),
      [call('a', 'search'), done],
      [text('answer'), done],
    ]);
    await collect(
      runToolLoop(nativeStep(first), fenced, fakeHost(), new AbortController().signal, { sleep: async () => {} }),
    );
    expect(fences).toBe(3);
    expect(seen).toEqual([1, 1, 3]);
    // What the provider received is the fence's output; the loop's own record keeps the raw result.
    expect(first.calls[2]!.transcript.at(-1)).toMatchObject({ role: 'tool', content: 'fenced 3' });
  });
});
