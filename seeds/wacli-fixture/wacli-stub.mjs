/**
 * The spawned WhatsApp fixture helper: wacli's argv in, wacli's NDJSON events
 * on stderr and JSON envelope on stdout out, answered by the shared fixture
 * (src/connectors/whatsapp/fixture-core.mjs). Knobs are documented there.
 */
import { createRequire } from 'node:module';
import { runWacliFixture } from '../../src/connectors/whatsapp/fixture-core.mjs';

const Database = createRequire(import.meta.url)('better-sqlite3');
const abort = new AbortController();
process.on('SIGTERM', () => { abort.abort(); setTimeout(() => process.exit(143), 50); });
const code = await runWacliFixture(process.argv.slice(2), process.env, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr }, Database, abort.signal);
process.exitCode = code;
