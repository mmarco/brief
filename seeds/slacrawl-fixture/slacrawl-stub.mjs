/**
 * The spawned Slack fixture helper: `slacrawl brief …` argv in, one JSON event
 * per line on stdout out, answered by the shared fixture
 * (src/connectors/slack/fixture-core.mjs). Knobs are documented there.
 */
import { createRequire } from 'node:module';
import { runSlacrawlFixture } from '../../src/connectors/slack/fixture-core.mjs';

const Database = createRequire(import.meta.url)('better-sqlite3');
const abort = new AbortController();
process.on('SIGTERM', () => { abort.abort(); setTimeout(() => process.exit(143), 50); });
const code = await runSlacrawlFixture(process.argv.slice(2), process.env, { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }, Database, abort.signal);
process.exitCode = code;
