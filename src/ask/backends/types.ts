/**
 * Ask backends (openspec mcp-tool-ask). Every backend emits the same event
 * stream, so chat storage, the Ask page and citation checks never branch on
 * the provider.
 *
 *   kind 'loop'   Brief runs the tool loop (src/ask/runner.ts) over a model
 *                 step: every vendor, the user's Ollama included.
 *   kind 'agent'  a CLI runs its own loop against Brief's MCP server over a
 *                 turn-scoped endpoint (Codex, later); its tool events come
 *                 from the server's audit hook, not the CLI.
 */
import type { ToolChatDelta, ToolDefinition, ToolTranscriptItem } from '../../llm/providers/types';
import type { BriefToolClient } from '../../mcp/inProcess';
import type { SegmentOwners, SentRecord } from '../../mcp/tools/types';
import type { SentFile } from '../../mcp/tools/files';

export { ASK_BACKEND_IDS, isAskBackendId, resolveAskBackendId, type AskBackendId } from '../../shared/web/askBackends';
import type { AskBackendId } from '../../shared/web/askBackends';

export type AskNotice = 'tool-limit';

export type AskEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; id: string; name: string; args: Record<string, unknown> }
  | {
      type: 'tool-result';
      id: string;
      ok: boolean;
      text: string;
      sent: SentRecord[];
      files?: SentFile[];
      owners?: SegmentOwners[];
    }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
  | { type: 'notice'; code: AskNotice }
  | { type: 'done'; finish: 'stop' | 'length' | 'cancelled' };

/** How an Ask backend reaches Brief's tools: the MCP client, without its lifecycle. */
export type ToolHost = Pick<BriefToolClient, 'tools' | 'call'>;

export interface AskTurn {
  modelId: string;
  /** The whole system prompt: the fixed rules, then the user's Ask prompt. */
  system: string;
  /** The head branch up to and including the new question. */
  transcript: readonly ToolTranscriptItem[];
  /** LLM API only: the reasoning effort to send with every request (benchmark-fast-ask-models D3). */
  reasoningEffort?: string | null | undefined;
  /**
   * The dispatch fence (retain-deleted-source-records, design Decision 4): called immediately before EVERY provider
   * request, retries included, with the loop's transcript; the request carries exactly what it returns. The Ask run
   * owner (src/main/ipc/askRun.ts) replaces each stored call's result with its materialization behind the
   * source-evidence deletion boundary, so evidence deleted from Brief after a tool read never reaches a later request.
   */
  fence?: DispatchFence | undefined;
}

/** The dispatch fence's shape (see `AskTurn.fence`). */
export type DispatchFence = (transcript: readonly ToolTranscriptItem[]) => readonly ToolTranscriptItem[];

/** A turn the Ask run owner builds: its fence is always present (benchmarks and tests may run unfenced turns). */
export interface FencedAskTurn extends AskTurn {
  fence: DispatchFence;
}

/** A backend as the Ask run owner calls it: every turn handed to it carries the dispatch fence. */
export interface FencedAskBackend extends Omit<AskBackend, 'run'> {
  run(turn: FencedAskTurn, host: ToolHost, signal: AbortSignal): AsyncIterable<AskEvent>;
}

export interface AskBackend {
  readonly kind: 'loop' | 'agent';
  readonly id: AskBackendId;
  run(turn: AskTurn, host: ToolHost, signal: AbortSignal): AsyncIterable<AskEvent>;
}

/** One model request inside the tool loop. `none` asks for an answer without tools. */
export type ModelStep = (
  modelId: string,
  system: string,
  transcript: readonly ToolTranscriptItem[],
  tools: readonly ToolDefinition[],
  toolChoice: 'auto' | 'none',
  signal: AbortSignal,
) => AsyncIterable<ToolChatDelta | { type: 'notice'; code: AskNotice }>;
