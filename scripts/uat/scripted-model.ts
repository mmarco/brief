/**
 * The scripted model as a standalone process for computer UAT (complete-uat-ws06-ask-sessions task 3.1, design D7).
 * It wraps the test-only loopback helper (e2e/helpers/scriptedModel.ts) with named scenarios, so a person can drive
 * Ask's streaming, Stop and failure rows in an owned profile without any real model:
 *
 *   npx vite-node scripts/uat/scripted-model.ts -- --scenario slow-stream --port 8091
 *   BRIEF_OLLAMA_ORIGIN=http://127.0.0.1:8091 npm run dev -- -- --user-data-dir=<owned profile>   (Ollama · this Mac selected)
 *
 * It listens on loopback only and prints its URL and request counts, never what a request carried. Nothing ships in
 * the app (D57): Brief reaches it as the user's Ollama through the test-only BRIEF_OLLAMA_ORIGIN, which only a build
 * with development switches reads, and only for a 127.0.0.1 origin (use `--host 127.0.0.1`, the default).
 */
import {
  ScriptedModel,
  hold,
  status,
  text,
  toolCall,
  type ChatRequest,
  type Reply,
} from '../../e2e/helpers/scriptedModel';

export const SCENARIOS = [
  'answer',
  'slow-stream',
  'hold',
  'error-500',
  'rate-limit',
  'rate-limit-twice',
  'failing-tool',
  'tool-scope',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface RunnerOptions {
  scenario: Scenario;
  host: string;
  port: number;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const HOLD_MS = 120_000;

export function parseRunnerArgs(argv: string[]): RunnerOptions {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const scenario = value('--scenario') ?? 'answer';
  if (!(SCENARIOS as readonly string[]).includes(scenario))
    throw new Error(`Unknown --scenario ${scenario}; one of ${SCENARIOS.join(', ')}`);
  const host = value('--host') ?? '127.0.0.1';
  if (!LOOPBACK.has(host)) throw new Error(`The scripted model listens on loopback only, not ${host}`);
  const port = Number(value('--port') ?? '0');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid --port ${value('--port')}`);
  return { scenario: scenario as Scenario, host, port };
}

/** The reply for one tool-carrying request; `start` counts the answers begun so far (1-based). */
function reply(scenario: Scenario, request: ChatRequest, start: number, round: number): Reply {
  switch (scenario) {
    case 'answer':
      return text('Scripted UAT answer.');
    case 'slow-stream':
      return text(['## Scripted answer\n\n', 'First part. ', 'Second part. ', 'Last part.'], { delayMs: 1500 });
    case 'hold': {
      const held = hold();
      setTimeout(() => held.release(text('Released after the hold.')), HOLD_MS).unref();
      return held.reply;
    }
    case 'error-500':
      return status(500, { message: 'scripted UAT outage' });
    case 'rate-limit':
      // Every answer's first request is refused once; the retry the app sends is answered.
      return start % 2 === 1 && round === 1
        ? status(429, { retryAfterSeconds: 2, message: 'scripted UAT rate limit' })
        : text('Answered after the wait.');
    case 'rate-limit-twice':
      return status(429, { retryAfterSeconds: 1, message: 'scripted UAT rate limit' });
    case 'failing-tool':
      return round <= 2 ? toolCall('get_record', { ids: ['uat:no-such-record'] }) : text('Nothing found.');
    case 'tool-scope':
      // Ask's scope reads (count_records, list_threads; complete-uat-ws10 F01-f) run on the reader before the answer.
      if (round === 1) return toolCall('count_records', { groupBy: 'source' });
      if (round === 2) return toolCall('list_threads', { limit: 10 });
      return text(['Scoped answer: ', 'counted by source, ', 'then listed threads.'], { delayMs: 500 });
  }
  return request.tools?.length ? text('Scripted UAT answer.') : text('UAT question');
}

export interface Runner {
  url: string;
  stop: () => Promise<void>;
}

export async function startRunner(opts: RunnerOptions & { log: (line: string) => void }): Promise<Runner> {
  const model = new ScriptedModel({ host: opts.host });
  let starts = 0;
  let round = 0;
  model.script((request) => {
    if (!request.tools?.length) return text('UAT question');
    if (request.messages.at(-1)?.role === 'user') {
      starts++;
      round = 0;
    }
    round++;
    const result = reply(opts.scenario, request, starts, round);
    // Counts only: never what the request carried.
    opts.log(`requests: ${model.requests.length} · answers begun: ${starts} · aborted: ${model.aborted}`);
    return result;
  });
  await model.start(opts.port);
  opts.log(`scripted model (${opts.scenario}) listening at ${model.url}`);
  return { url: model.url, stop: () => model.stop() };
}

// vite-node leaves only its own path in argv (not this file's); Vitest importing the module for tests never runs it.
const invokedDirectly =
  process.env['VITEST'] === undefined &&
  process.argv.some((arg) => arg.endsWith('vite-node') || arg.endsWith('scripts/uat/scripted-model.ts'));
if (invokedDirectly) {
  const args = parseRunnerArgs(process.argv.slice(2));
  void startRunner({ ...args, log: (line) => console.log(line) }).then((runner) => {
    const quit = () => void runner.stop().then(() => process.exit(0));
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
  });
}
