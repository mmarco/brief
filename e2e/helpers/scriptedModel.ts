/**
 * A scripted model behind Ollama's wire format (complete-uat-ws06-ask-sessions D7, simplify-ai-provider-settings task
 * 8.1), for tests only. Brief reaches it as the user's Ollama through the test-only `BRIEF_OLLAMA_ORIGIN` (only a build
 * with development switches reads it, and only for a 127.0.0.1 origin) with "Ollama · this Mac" selected; no model stub
 * ships in the app (D57). It listens on loopback only, answers Ollama's own API from e2e/helpers/ollamaStub.cjs
 * (`/api/version`, `/api/tags`, `/api/show`, `/api/chat`; `ollama` names the installed models), and replies to each
 * `POST /v1/chat/completions` with whatever the test's script returns: streamed text (optionally slow), a tool call, an
 * error status, or a held response the test releases later. It records every chat request Brief sends and counts
 * requests the client abandoned (Stop, a closed window), so a test can prove what reached the provider.
 *
 * This file imports no Playwright, so Vitest can test it (tests/scriptedModel.test.ts) and a UAT runner can reuse it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createOllamaApi, type OllamaApi, type OllamaApiOptions, type OllamaStubRequest } from './ollamaStub.cjs';

export interface ChatMessageWire {
  role: string;
  content?: string | null;
  tool_calls?: Array<{ function: { name: string } }>;
}
export interface ChatRequest {
  messages: ChatMessageWire[];
  tools?: unknown[];
}

export type Reply =
  | { kind: 'text'; chunks: string[]; delayMs: number }
  | { kind: 'tool'; name: string; args: object }
  | { kind: 'status'; code: number; retryAfterSeconds: number | null; message: string }
  | { kind: 'hold'; gate: Promise<Reply> };

/** Streamed answer text: one SSE chunk per string, `delayMs` apart (the first one too). */
export const text = (content: string | string[], opts: { delayMs?: number } = {}): Reply => ({
  kind: 'text',
  chunks: Array.isArray(content) ? content : [content],
  delayMs: opts.delayMs ?? 0,
});

/** One tool call, as Ollama's OpenAI-compatible endpoint streams it. */
export const toolCall = (name: string, args: object): Reply => ({ kind: 'tool', name, args });

/** An error status with a JSON body `{ error: { message } }`, and Retry-After when given. */
export const status = (code: number, opts: { retryAfterSeconds?: number; message?: string } = {}): Reply => ({
  kind: 'status',
  code,
  retryAfterSeconds: opts.retryAfterSeconds ?? null,
  message: opts.message ?? `scripted ${code}`,
});

/** A response that stays open until `release` names what it becomes. */
export function hold(): { reply: Reply; release: (then: Reply) => void } {
  let release: (then: Reply) => void = () => undefined;
  const gate = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  return { reply: { kind: 'hold', gate }, release: (then) => release(then) };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export class ScriptedModel {
  readonly requests: ChatRequest[] = [];
  /** Requests whose client went away before the reply finished. */
  aborted = 0;
  url = '';
  private server: Server | null = null;
  private calls = 0;
  private handler: (request: ChatRequest, index: number) => Reply = () => text('Scripted answer.');
  private readonly host: string;
  private readonly ollama: OllamaApi;

  constructor(opts: { host?: string; ollama?: OllamaApiOptions } = {}) {
    this.host = opts.host ?? '127.0.0.1';
    if (!LOOPBACK.has(this.host)) throw new Error(`ScriptedModel listens on loopback only, not ${this.host}`);
    this.ollama = createOllamaApi(opts.ollama);
  }

  /** The requests to Ollama's own API (catalog reads, matching), apart from the chat requests in `requests`. */
  get ollamaRequests(): readonly OllamaStubRequest[] {
    return this.ollama.requests;
  }

  /** Decide each reply from the request and its zero-based index among all requests. */
  script(handler: (request: ChatRequest, index: number) => Reply): void {
    this.handler = handler;
  }

  /** Listen on loopback; port 0 (tests) picks a free one, a UAT runner names its own. */
  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(port, this.host, resolve));
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('no scripted model address');
    this.url = `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (await this.ollama.handle(req, res)) return;
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChatRequest;
    const index = this.requests.length;
    this.requests.push(body);
    let finished = false;
    res.on('close', () => {
      if (!finished) this.aborted++;
    });
    let reply = this.handler(body, index);
    while (reply.kind === 'hold') reply = await reply.gate;
    if (res.destroyed) return;
    await this.send(res, reply);
    finished = true;
  }

  private async send(res: ServerResponse, reply: Exclude<Reply, { kind: 'hold' }>): Promise<void> {
    if (reply.kind === 'status') {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (reply.retryAfterSeconds !== null) headers['retry-after'] = String(reply.retryAfterSeconds);
      res.writeHead(reply.code, headers).end(JSON.stringify({ error: { message: reply.message } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const usage = { prompt_tokens: 1, completion_tokens: 1 };
    if (reply.kind === 'tool') {
      const id = `call_${++this.calls}`;
      this.write(res, {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: 'function',
                  function: { name: reply.name, arguments: JSON.stringify(reply.args) },
                },
              ],
            },
          },
        ],
      });
      this.write(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage });
    } else {
      for (const content of reply.chunks) {
        if (reply.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
        if (res.destroyed) return;
        this.write(res, { choices: [{ delta: { content } }] });
      }
      this.write(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage });
    }
    res.end('data: [DONE]\n\n');
  }

  private write(res: ServerResponse, chunk: object): void {
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
}
