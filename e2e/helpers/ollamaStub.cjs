'use strict';
/**
 * A stand-in for the user's own Ollama, for tests only (simplify-ai-provider-settings task 8.1). Brief reaches it
 * through BRIEF_OLLAMA_ORIGIN, which only a bundle built with development switches reads, and only for a
 * `http://127.0.0.1:<port>` value (src/main/localOllama.ts, userOllamaOrigin). Nothing here ships in the app.
 *
 *   GET  /api/version          { version }                         the catalog's status read
 *   GET  /api/tags             { models: [name, digest, …] }       the installed models
 *   POST /api/show             { capabilities } of one model       404 for an unknown model or one in `failShow`
 *   POST /api/chat             matching's structured answer        only with `structured`, else 404
 *   POST /v1/chat/completions  Ask's streamed answer               startOllamaStub only; ScriptedModel scripts its own
 *
 * It listens on 127.0.0.1 only and records each request's method, path and model name, never what a request carried.
 * CommonJS, so the Playwright specs, Vitest and a plain `node e2e/helpers/ollamaStub.cjs [port]` load the same file.
 */
const { createServer } = require('node:http');

/** Two models Ask and matching can use, one matching-only model and one embedding-only model (in neither list). */
const DEFAULT_MODELS = Object.freeze([
  { name: 'stub-tools:latest', capabilities: ['completion', 'tools'], modifiedAt: '2026-12-01T09:00:00Z' },
  { name: 'stub-chat:latest', capabilities: ['completion'], modifiedAt: '2026-11-01T09:00:00Z' },
  { name: 'stub-embed:latest', capabilities: ['embedding'], modifiedAt: '2026-10-01T09:00:00Z' },
]);
/** Newer than src/llm/ollamaModels.ts OLLAMA_MIN_VERSION. */
const DEFAULT_VERSION = '0.13.0';

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

const pathOf = (req) => (req.url ?? '').split('?')[0];

/**
 * Ollama's own API routes. `handle` answers a request it owns and returns true, or returns false and leaves the
 * response alone, so a server with its own chat route (ScriptedModel) can answer the rest.
 */
function createOllamaApi(options = {}) {
  const models = options.models ?? DEFAULT_MODELS;
  const version = options.version ?? DEFAULT_VERSION;
  const failShow = new Set(options.failShow ?? []);
  const requests = [];
  const known = (name) => models.find((m) => m.name === name);

  async function handle(req, res) {
    const path = pathOf(req);
    if (req.method === 'GET' && path === '/api/version') {
      requests.push({ method: 'GET', path, model: null });
      sendJson(res, 200, { version });
      return true;
    }
    if (req.method === 'GET' && path === '/api/tags') {
      requests.push({ method: 'GET', path, model: null });
      sendJson(res, 200, {
        models: models.map((m, i) => ({
          name: m.name,
          model: m.name,
          digest: m.digest ?? `sha256:stub${i}`,
          modified_at: m.modifiedAt,
          size: 1,
        })),
      });
      return true;
    }
    if (req.method === 'POST' && path === '/api/show') {
      const body = await readJson(req);
      const name = typeof body.model === 'string' ? body.model : typeof body.name === 'string' ? body.name : '';
      requests.push({ method: 'POST', path, model: name });
      const model = known(name);
      if (!model || failShow.has(name)) sendJson(res, 404, { error: `model '${name}' not found` });
      else sendJson(res, 200, { capabilities: model.capabilities, details: { family: 'stub' } });
      return true;
    }
    if (req.method === 'POST' && path === '/api/chat') {
      const body = await readJson(req);
      const name = typeof body.model === 'string' ? body.model : '';
      requests.push({ method: 'POST', path, model: name });
      const answer = options.structured ? options.structured(body) : null;
      if (answer === null || answer === undefined) sendJson(res, 404, { error: 'no structured answer scripted' });
      else
        sendJson(res, 200, {
          model: name,
          message: { role: 'assistant', content: JSON.stringify(answer) },
          done: true,
          prompt_eval_count: 1,
          eval_count: 1,
        });
      return true;
    }
    return false;
  }

  return { requests, handle };
}

function writeEvent(res, chunk) {
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

/**
 * A whole stub: the Ollama API, and Ask's `/v1/chat/completions` answering `answer` (default "Stub answer."), streamed
 * when the request asks for a stream. Listens on 127.0.0.1; port 0 picks a free one.
 */
async function startOllamaStub(options = {}) {
  const api = createOllamaApi(options);
  const answer = options.answer ?? 'Stub answer.';
  const server = createServer((req, res) => {
    void (async () => {
      if (await api.handle(req, res)) return;
      const path = pathOf(req);
      if (req.method !== 'POST' || path !== '/v1/chat/completions') {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      const body = await readJson(req);
      const model = typeof body.model === 'string' ? body.model : '';
      api.requests.push({ method: 'POST', path, model });
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
      if (body.stream !== true) {
        sendJson(res, 200, {
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
          usage,
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      writeEvent(res, { model, choices: [{ index: 0, delta: { role: 'assistant', content: answer } }] });
      writeEvent(res, { model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
      res.end('data: [DONE]\n\n');
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'stub failure' });
      else res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no ollama stub address');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests: api.requests,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

exports.DEFAULT_MODELS = DEFAULT_MODELS;
exports.DEFAULT_VERSION = DEFAULT_VERSION;
exports.createOllamaApi = createOllamaApi;
exports.startOllamaStub = startOllamaStub;

if (require.main === module) {
  const port = Number(process.argv[2] ?? 0);
  startOllamaStub({ port }).then(
    (stub) => console.log(`[ollama-stub] listening on ${stub.url} (BRIEF_OLLAMA_ORIGIN=${stub.url})`),
    (error) => {
      console.error(`[ollama-stub] ${error.message}`);
      process.exitCode = 1;
    },
  );
}
