/** Test-only: a scripted provider and tool host for the Ask loop. */
import type {
  ChatDelta,
  ChatTurn,
  ToolChatDelta,
  ToolDefinition,
  ToolStreamOptions,
  ToolStreamingProvider,
  ToolTranscriptItem,
} from '../../llm/providers/types';
import type { ToolCallResult } from '../../mcp/inProcess';
import type { ToolHost } from './types';

export type Round = ToolChatDelta[] | Error | ((signal: AbortSignal) => AsyncIterable<ToolChatDelta>);

export interface ScriptedProvider extends ToolStreamingProvider {
  calls: { system: string; transcript: ToolTranscriptItem[]; tools: string[]; toolChoice: string }[];
  plainCalls: { system: string; turns: ChatTurn[] }[];
}

/** Each streamTools/stream call plays the next round. */
export function scriptedProvider(rounds: Round[], id: ToolStreamingProvider['id'] = 'anthropic'): ScriptedProvider {
  let next = 0;
  const play = async function* (signal: AbortSignal): AsyncIterable<ToolChatDelta> {
    const round = rounds[next++];
    if (round === undefined) throw Error(`no scripted round ${next}`);
    if (round instanceof Error) throw round;
    if (typeof round === 'function') {
      yield* round(signal);
      return;
    }
    for (const d of round) yield d;
  };
  const provider: ScriptedProvider = {
    id,
    calls: [],
    plainCalls: [],
    async *stream(
      _m: string,
      system: string,
      turns: readonly ChatTurn[],
      signal: AbortSignal,
    ): AsyncIterable<ChatDelta> {
      provider.plainCalls.push({ system, turns: turns.map((t) => ({ ...t })) });
      for await (const d of play(signal)) if (d.type !== 'tool_call' && d.type !== 'reasoning_replay') yield d;
    },
    streamTools(
      _m: string,
      system: string,
      transcript: readonly ToolTranscriptItem[],
      tools: readonly ToolDefinition[],
      signal: AbortSignal,
      options?: ToolStreamOptions,
    ) {
      provider.calls.push({
        system,
        transcript: transcript.map((t) => ({ ...t })),
        tools: tools.map((t) => t.name),
        toolChoice: options?.toolChoice ?? 'auto',
      });
      return play(signal);
    },
  };
  return provider;
}

export const text = (t: string): ToolChatDelta => ({ type: 'text', text: t });
export const call = (id: string, name: string, args: Record<string, unknown> = {}): ToolChatDelta => ({
  type: 'tool_call',
  call: { id, name, arguments: args },
});
export const done: ToolChatDelta = { type: 'done', finish: 'stop' };

export function fakeHost(
  answer: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => ToolCallResult | Promise<ToolCallResult> = (name) => ({ ok: true, text: `{"from":"${name}"}`, sent: [] }),
): ToolHost & { calls: { name: string; args: Record<string, unknown> }[] } {
  const specs: ToolDefinition[] = ['brief_context', 'search', 'get_record'].map((name) => ({
    name,
    description: `${name} tool`,
    inputSchema: { type: 'object' },
  }));
  const host = {
    calls: [] as { name: string; args: Record<string, unknown> }[],
    async tools() {
      return specs;
    },
    async call(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      host.calls.push({ name, args });
      return answer(name, args, signal);
    },
  };
  return host;
}
