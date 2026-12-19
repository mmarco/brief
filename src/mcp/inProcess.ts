/**
 * The in-process route to the Brief MCP server: an SDK client and the server
 * joined by the SDK's linked in-memory transport. Loop backends (every AI
 * vendor) call tools through real MCP `tools/list` and `tools/call`, so a
 * later network transport serves exactly what they use.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { BRIEF_TOOL_NAMES, createBriefMcpServer, segmentOwners, sentFiles, sentRecords } from './server';
import type { SentFile } from './tools/files';
import type { SegmentOwners, SentRecord, ToolDeps } from './tools/types';

import type { ToolDefinition } from '../llm/providers/types';

export interface ToolCallResult {
  ok: boolean;
  text: string;
  sent: SentRecord[];
  files?: SentFile[];
  /** Record-derived values and the records each came from (internal: Ask's evidence capture, never the model). */
  owners?: SegmentOwners[];
}

export interface BriefToolClient {
  tools(): Promise<ToolDefinition[]>;
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolCallResult>;
  close(): Promise<void>;
}

/**
 * A tool call taking longer than this is logged (hot-read-probe-and-slow-read-log
 * D3). Tool calls run on main, whose thread also runs the window, up to
 * MAX_TOOL_CALLS per answer.
 */
export const SLOW_TOOL_MS = 100;

/**
 * `log` receives the server's failure lines and the slow-tool line: a tool's
 * name and a duration, never its arguments or result. Without one, both go to
 * `console.warn`, the server's own default. `now` is the clock the call is
 * timed with (tests inject one).
 */
export async function connectInProcess(
  deps: ToolDeps,
  log?: (line: string) => void,
  now: () => number = () => performance.now(),
): Promise<BriefToolClient> {
  const warn = log ?? ((line: string) => console.warn(line));
  const server = createBriefMcpServer(deps, warn);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'brief-ask', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  let cached: ToolDefinition[] | null = null;
  return {
    async tools() {
      if (!cached) {
        const { tools } = await client.listTools();
        cached = tools.map((t: Tool) => ({
          name: t.name,
          description: t.description ?? '',
          inputSchema: t.inputSchema as Record<string, unknown>,
        }));
      }
      return cached;
    },
    async call(name, args, signal) {
      const started = now();
      let result: CallToolResult;
      try {
        result = (await client.callTool(
          { name, arguments: args },
          undefined,
          signal ? { signal } : undefined,
        )) as CallToolResult;
      } finally {
        const ms = now() - started;
        // The name only: a model may pass any string, so log it as a known tool or not at all.
        if (ms > SLOW_TOOL_MS)
          warn(
            `[ask] tool ${(BRIEF_TOOL_NAMES as readonly string[]).includes(name) ? name : '(unknown)'} took ${Math.round(ms)} ms`,
          );
      }
      const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      return result.isError
        ? { ok: false, text, sent: [] }
        : { ok: true, text, sent: sentRecords(result), files: sentFiles(result), owners: segmentOwners(result) };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
