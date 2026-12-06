/**
 * imsg v0.8.1 JSON-RPC fixture over stdio, answering from the shared corpus in
 * src/connectors/imessage/fixture-core.mjs (the in-process fake uses the same
 * module). Lines are split on '\n' only, never node:readline, for the same
 * U+2028 reason ImsgClient documents.
 *
 * Environment (all optional, test and dev only):
 *   IMSG_STUB_SCENARIO          default | stall | malformed | wrong-chat | exit | slow | shared-landline | later-arrival | media | source-formatting | send-before-dispatch-fail | send-automation-denied | send-post-native-exit | send-post-native-hold | send-malformed-reply | send-missing-guid
 *   IMSG_STUB_ATTACHMENTS_ROOT  where attachment originals live
 *   IMSG_STUB_DELAY_MS          reply delay for the slow scenario
 *   IMSG_STUB_LOG               file to append each invocation's argv to
 *   IMSG_STUB_NOW               epoch ms to anchor the corpus to (default: today, 00:00 UTC)
 *   IMSG_STUB_SEND_STATE        private persisted synthetic sends across helper restarts
 *   IMSG_STUB_SEND_SEQUENCE     per-part send outcomes, one per send call in order, the last repeating
 *                               (e.g. accept,post-native-exit): accept | before-dispatch-fail | automation-denied |
 *                               post-native-exit | post-native-hold | malformed-reply | missing-guid (the send- prefix
 *                               is optional); its position persists in IMSG_STUB_SEND_STATE
 */
import { appendFileSync } from 'node:fs';
import { createImsgFixtureServer } from '../../src/connectors/imessage/fixture-core.mjs';

const args = process.argv.slice(2);
if (process.env.IMSG_STUB_LOG) appendFileSync(process.env.IMSG_STUB_LOG, JSON.stringify(args) + '\n');
const server = createImsgFixtureServer({
  scenario: process.env.IMSG_STUB_SCENARIO || 'default',
  // Anchor the corpus to a stable instant: every spawn of the stub must report the
  // same timestamps, or a relaunch's catch-up sees every message as edited.
  now: process.env.IMSG_STUB_NOW ? Number(process.env.IMSG_STUB_NOW) : Math.floor(Date.now() / 86_400_000) * 86_400_000,
  ...(process.env.IMSG_STUB_ATTACHMENTS_ROOT ? { attachmentsRoot: process.env.IMSG_STUB_ATTACHMENTS_ROOT } : {}),
  ...(process.env.IMSG_STUB_DELAY_MS ? { delayMs: Number(process.env.IMSG_STUB_DELAY_MS) } : {}),
  ...(process.env.IMSG_STUB_SEND_STATE ? { sendStatePath: process.env.IMSG_STUB_SEND_STATE } : {}),
  ...(process.env.IMSG_STUB_SEND_SEQUENCE ? { sendSequence: process.env.IMSG_STUB_SEND_SEQUENCE } : {}),
});
let buffer = '';
let queue = Promise.resolve();
const respond = async (line) => {
  const { lines, exit, hold } = await server.handle(line);
  for (const out of lines) process.stdout.write(out + '\n');
  if (exit !== undefined) process.exit(exit);
  if (hold) await new Promise(() => {});
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf('\n'); i !== -1; i = buffer.indexOf('\n')) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (line.trim()) queue = queue.then(() => respond(line));
  }
});
process.stdin.on('end', () => { void queue.then(() => process.exit(0)); });
process.on('SIGTERM', () => process.exit(0));
