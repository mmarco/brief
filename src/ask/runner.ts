/**
 * The tool loop for `loop` Ask backends (openspec mcp-tool-ask).
 *
 *   step(transcript, tools) ──▶ text …          ──▶ done           (answer)
 *                           └─▶ tool_call(s)    ──▶ host.call each ──▶ results
 *                                                   appended, step again
 *
 * Tool calls run one after another through the ToolHost (Brief's MCP server).
 * At most MAX_TOOL_CALLS run per answer; then the model is asked once more,
 * without tools, to answer with what it has (`tool-limit` notice). A call the
 * budget cannot cover still gets a result, because Anthropic refuses a
 * tool_use without one.
 *
 * Retry: a retryable ProviderError is retried once, and only before the first
 * output of the first model request (D56's rule, applied to the loop). A rate
 * limit (429) is also retried once on any later request that has produced no
 * output yet (benchmark-fast-ask-models D6: llmapi.ai allows 30 requests a
 * minute per account, and a fast model makes about one a second); tool calls
 * already run are never repeated. Stop aborts the running request or tool call
 * and ends with `cancelled`.
 *
 * Failures (broaden-ask-tools): a call identical to one that already failed in
 * this answer (same tool, same arguments with nulls dropped and keys sorted)
 * is not run again; it gets an error result naming the first error. After
 * MAX_CONSECUTIVE_TOOL_ERRORS failed calls in a row the model is asked once,
 * without tools, to answer with what it has. A refused repeat answers in no
 * time, so without this a model can spend the gateway's request limit on one
 * mistake (2026-10-03: 53 refused searches, both answers ended on a 429).
 */
import {
  ProviderError,
  isAbortError,
  type ReasoningReplay,
  type ToolCall,
  type ToolDefinition,
  type ToolTranscriptItem,
} from '../llm/providers/types';
import { normalizeToolArguments } from './toolArguments';

/** One retry before the first output (D56), never more; its wait is capped. */
export const RETRY_MAX_DELAY_MS = 10_000;
/** Used when the failure carried no Retry-After (a network drop, a 5xx). */
export const DEFAULT_RETRY_DELAY_MS = 500;
import type { AskEvent, AskTurn, ModelStep, ToolHost } from './backends/types';

export const MAX_TOOL_CALLS = 100;
export const TOOL_LIMIT_RESULT = 'Not run: the tool limit for this answer was reached. Answer with what you have.';
/** Failed calls in a row after which the model is asked to answer without tools. */
export const MAX_CONSECUTIVE_TOOL_ERRORS = 5;
export const TOOL_ERRORS_RESULT =
  'Not run: too many tool calls in a row failed in this answer. Answer with what you have.';
/** The result of a call that repeats one which already failed in this answer. */
export const repeatedFailureResult = (error: string): string =>
  `Not run: this exact call already failed in this answer (${error}). Change the arguments, use another tool, or answer with what you have.`;
/** A tool that threw: the host's own error text was lost. */
export const toolFailedResult = (name: string): string =>
  `${name} failed. Use another tool, or answer with what you have.`;

/** JSON with object keys sorted and null members dropped, so equal calls compare equal. */
export function canonicalArgs(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== null && (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(norm(value) ?? null);
}

export interface RunnerOptions {
  maxToolCalls?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export async function* runToolLoop(
  step: ModelStep,
  turn: AskTurn,
  host: ToolHost,
  signal: AbortSignal,
  options: RunnerOptions = {},
): AsyncIterable<AskEvent> {
  const maxCalls = options.maxToolCalls ?? MAX_TOOL_CALLS;
  const sleep = options.sleep ?? defaultSleep;
  const tools: ToolDefinition[] = (await host.tools()).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const transcript: ToolTranscriptItem[] = [...turn.transcript];
  let callsRun = 0;
  let limitReached = false;
  /** Tools closed for the rest of the answer by the error streak (no notice: the limit was not reached). */
  let errorsClosed = false;
  let errorStreak = 0;
  /** First error text of each failed call, by tool name and canonical arguments. */
  const failed = new Map<string, string>();
  let anyOutput = false;
  let firstRequest = true;

  for (;;) {
    if (signal.aborted) {
      yield { type: 'done', finish: 'cancelled' };
      return;
    }
    const toolsClosed = limitReached || errorsClosed;
    const toolChoice = toolsClosed ? 'none' : 'auto';
    let text = '';
    let finish: 'stop' | 'length' | 'cancelled' = 'stop';
    const requested: ToolCall[] = [];
    let reasoningReplay: ReasoningReplay | undefined;
    let retried = false;
    /** This request streamed text or a tool call: a failure now is never retried. */
    let requestOutput = false;
    // A provider may report usage several times per request, each a running
    // total (Anthropic: message_start, then message_delta). Keep the last one
    // and emit it once, so the sink can sum one figure per request.
    let usage: Extract<AskEvent, { type: 'usage' }> | null = null;

    for (;;) {
      try {
        // The dispatch fence, immediately before the request (and each retry): the loop awaits nothing in between.
        const outgoing = turn.fence ? turn.fence(transcript) : transcript;
        for await (const delta of step(turn.modelId, turn.system, outgoing, tools, toolChoice, signal)) {
          if (delta.type === 'text') {
            text += delta.text;
            anyOutput = true;
            requestOutput = true;
            yield delta;
          } else if (delta.type === 'tool_call') {
            anyOutput = true;
            requestOutput = true;
            if (!toolsClosed) requested.push(delta.call);
          } else if (delta.type === 'reasoning_replay') reasoningReplay = delta.replay;
          else if (delta.type === 'usage') usage = delta;
          else if (delta.type === 'notice') yield delta;
          else if (delta.type === 'done') finish = delta.finish;
        }
        break;
      } catch (err) {
        if (isAbortError(err) || signal.aborted) {
          yield { type: 'done', finish: 'cancelled' };
          return;
        }
        if (!(err instanceof ProviderError) || retried) throw err;
        const beforeAnyOutput = err.retryable && firstRequest && !anyOutput;
        const rateLimited = err.status === 429 && !requestOutput;
        if (!beforeAnyOutput && !rateLimited) throw err;
        retried = true;
        await sleep(Math.min(err.retryAfterMs ?? DEFAULT_RETRY_DELAY_MS, RETRY_MAX_DELAY_MS), signal);
        if (signal.aborted) {
          yield { type: 'done', finish: 'cancelled' };
          return;
        }
      }
    }
    firstRequest = false;
    if (usage !== null) yield usage;

    // Stop pressed while the model was answering: never start the calls it asked for.
    if (finish === 'cancelled' || signal.aborted) {
      yield { type: 'done', finish: 'cancelled' };
      return;
    }
    if (requested.length === 0) {
      yield { type: 'done', finish };
      return;
    }

    transcript.push({
      role: 'assistant',
      content: text,
      toolCalls: requested,
      ...(reasoningReplay === undefined ? {} : { reasoningReplay }),
    });
    // Only the newest round of results carries the cache breakpoint.
    for (const item of transcript) if (item.role === 'tool' && item.cacheBreakpoint) delete item.cacheBreakpoint;

    for (const call of requested) {
      if (callsRun >= maxCalls) {
        if (!limitReached) {
          limitReached = true;
          yield { type: 'notice', code: 'tool-limit' };
        }
        transcript.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: TOOL_LIMIT_RESULT,
          isError: true,
        });
        continue;
      }
      // The run of failures reached its cap inside this batch: the rest are answered without running.
      if (errorStreak >= MAX_CONSECUTIVE_TOOL_ERRORS) {
        transcript.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: TOOL_ERRORS_RESULT,
          isError: true,
        });
        continue;
      }
      callsRun++;
      yield { type: 'tool-call', id: call.id, name: call.name, args: call.arguments };
      const key = `${call.name}\0${canonicalArgs(call.arguments)}`;
      const earlier = failed.get(key);
      let result;
      if (earlier !== undefined) {
        result = { ok: false, text: repeatedFailureResult(earlier), sent: [] };
      } else {
        try {
          const schema = tools.find((tool) => tool.name === call.name)?.inputSchema;
          result = await host.call(call.name, normalizeToolArguments(call.arguments, schema), signal);
        } catch (err) {
          if (isAbortError(err) || signal.aborted) {
            yield { type: 'done', finish: 'cancelled' };
            return;
          }
          result = { ok: false, text: toolFailedResult(call.name), sent: [] };
        }
        if (!result.ok) failed.set(key, result.text);
      }
      errorStreak = result.ok ? 0 : errorStreak + 1;
      if (signal.aborted) {
        yield { type: 'done', finish: 'cancelled' };
        return;
      }
      yield {
        type: 'tool-result',
        id: call.id,
        ok: result.ok,
        text: result.text,
        sent: result.sent,
        ...(result.files ? { files: result.files } : {}),
        ...('owners' in result && result.owners ? { owners: result.owners } : {}),
      };
      transcript.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: result.text,
        ...(result.ok ? {} : { isError: true }),
      });
    }
    if (callsRun >= maxCalls && !limitReached) {
      limitReached = true;
      yield { type: 'notice', code: 'tool-limit' };
    }
    if (errorStreak >= MAX_CONSECUTIVE_TOOL_ERRORS) errorsClosed = true;
    const last = transcript.at(-1);
    if (last?.role === 'tool') last.cacheBreakpoint = true;
  }
}
