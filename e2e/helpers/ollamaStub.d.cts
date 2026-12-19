/** Types for e2e/helpers/ollamaStub.cjs, the test-only stand-in for the user's own Ollama. */
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface OllamaStubModel {
  name: string;
  /** What `/api/show` declares: `tools` puts it in Ask's list, `completion` in the Matching list. */
  capabilities: string[];
  /** `/api/tags` `modified_at`: Brief picks the most recent model when none is saved. */
  modifiedAt: string;
  digest?: string;
}

export interface OllamaStubRequest {
  method: string;
  path: string;
  /** The model a POST named; null for a GET. */
  model: string | null;
}

export interface OllamaApiOptions {
  models?: readonly OllamaStubModel[];
  version?: string;
  /** Models whose `/api/show` answers 404, as an Ollama that cannot describe one model. */
  failShow?: readonly string[];
  /** Matching's `/api/chat` answer for a request body, or null for a 404. */
  structured?: (body: Record<string, unknown>) => unknown;
}

export interface OllamaApi {
  readonly requests: OllamaStubRequest[];
  /** Answers a route of Ollama's own API and returns true; returns false for any other request. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
}

export interface OllamaStub {
  /** `http://127.0.0.1:<port>`, the value for BRIEF_OLLAMA_ORIGIN. */
  readonly url: string;
  readonly requests: OllamaStubRequest[];
  stop(): Promise<void>;
}

export declare const DEFAULT_MODELS: readonly OllamaStubModel[];
export declare const DEFAULT_VERSION: string;
export declare function createOllamaApi(options?: OllamaApiOptions): OllamaApi;
export declare function startOllamaStub(
  options?: OllamaApiOptions & { answer?: string; port?: number },
): Promise<OllamaStub>;
