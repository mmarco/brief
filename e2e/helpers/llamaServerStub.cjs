/**
 * A llama-server stand-in for e2e/ask-local-model.spec.ts (self-contained-mac-install 5.3), for tests only. Brief spawns
 * it in place of the bundled Prism llama-server through the dev-only BRIEF_LOCAL_ASK_MODEL_FIXTURE. It records how it
 * was started (its pid, arguments and environment variable NAMES, never values), answers `GET /health` 503 for a moment
 * and then 200 as a loading model would, and forwards every other request to the test's scripted model. It listens only
 * where Brief told it to (`--host`, `--port`).
 *
 * Usage: node llamaServerStub.cjs --upstream <scripted model url> --record <json path> <llama-server arguments...>
 */
const { createServer, request } = require('node:http');
const { writeFileSync } = require('node:fs');

const argv = process.argv.slice(2);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const upstream = option('--upstream');
const record = option('--record');
const host = option('--host');
const port = Number(option('--port'));
if (!upstream || !record || !host || !Number.isInteger(port)) {
  process.stderr.write('llamaServerStub: missing --upstream, --record, --host or --port\n');
  process.exit(2);
}
writeFileSync(record, JSON.stringify({ pid: process.pid, args: argv, envKeys: Object.keys(process.env) }));

const startedAt = Date.now();
const server = createServer((req, res) => {
  if (req.url === '/health') {
    const ready = Date.now() - startedAt > 800;
    res.writeHead(ready ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: ready ? 'ok' : 'loading model' }));
    return;
  }
  const forward = request(new URL(req.url ?? '/', upstream), { method: req.method, headers: req.headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  forward.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on('close', () => forward.destroy());
  req.pipe(forward);
});
server.on('error', (error) => {
  process.stderr.write(`llamaServerStub: ${error.message}\n`);
  process.exit(1);
});
server.listen(port, host);
process.on('SIGTERM', () => process.exit(0));
