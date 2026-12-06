/**
 * Probe llmapi.ai's OpenAI-compatible chat endpoint before (and after) any
 * adapter change (openspec add-llmapi-ask-backend, task 1.1).
 *
 *   npx vite-node scripts/probe-llmapi.ts -- [--models id@effort,…] [--prefs <preferences.json>]
 *
 * Without --models it probes the LLM API model and effort the user's Settings
 * resolve to (the normal profile's preferences.json, read only, or --prefs),
 * sending the effort as Brief does (benchmark-fast-ask-models D3).
 *
 * Synthetic prompts only: no profile data. Reads LLMAPI_API_KEY from the
 * checkout's .env (or the main checkout's, like main does). Writes REDACTED
 * wire shapes (field names and value types, never text, ids or the key) to
 * src/llm/providers/__fixtures__/llmapi-probe-shapes.json, and prints the
 * same summary.
 *
 * It answers design D3 (where a model's reasoning replay data sits and
 * whether a second tool round needs it echoed) and D8 (the effective output
 * ceiling with no max_tokens), and whether a responses-only-upstream model
 * streams through chat completions.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDotenvFile } from '../src/main/dotenv';
import { readLines } from '../src/llm/providers/types';
import { homedir } from 'node:os';
import { livePrefsPath, llmapiSelection, selectionSpec } from './lib/askBench';

const BASE = 'https://api.llmapi.ai/v1';
const OUT = join(process.cwd(), 'src/llm/providers/__fixtures__/llmapi-probe-shapes.json');

const dotenv = resolveDotenvFile(process.cwd());
if (dotenv) process.loadEnvFile(dotenv.path);
const KEY = process.env.LLMAPI_API_KEY ?? '';
if (KEY === '') {
  console.error('LLMAPI_API_KEY is not set in .env; nothing probed.');
  process.exit(2);
}

const LOOKUP = {
  type: 'function',
  function: {
    name: 'lookup',
    description: 'Look up a fact about a project by its code name. Always call this before answering.',
    parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  },
};
const SYSTEM =
  'You answer questions about projects. Use the lookup tool for every project you are asked about, one call at a time.';
const QUESTION = 'What is the launch month of project Heron, and who owns project Kestrel? Look each up.';

/** The value's shape: object keys and value types, never content. */
function shapeOf(value: unknown, depth = 0): unknown {
  if (depth > 6) return '…';
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length === 0 ? [] : [shapeOf(value[0], depth + 1)];
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = shapeOf(v, depth + 1);
    return out;
  }
  return typeof value;
}

/** Merge two shapes so every key seen in any chunk is kept. */
function mergeShape(a: unknown, b: unknown): unknown {
  if (a === undefined) return b;
  if (
    typeof a === 'object' &&
    a !== null &&
    typeof b === 'object' &&
    b !== null &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
    for (const [k, v] of Object.entries(b as Record<string, unknown>)) out[k] = mergeShape(out[k], v);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === 0 ? b : b.length === 0 ? a : [mergeShape(a[0], b[0])];
  return a;
}

interface ToolCallRaw {
  index: number;
  raw: Record<string, unknown>;
  args: string;
  name: string;
  id: string;
}
interface StreamResult {
  status: number;
  errorShape?: unknown;
  errorCode?: string;
  chunkShape: unknown;
  finish: string | null;
  textChars: number;
  usage: unknown;
  completionTokens: number | null;
  calls: ToolCallRaw[];
  /** Assistant-level delta fields other than role, content and tool_calls, merged across chunks. */
  messageExtras: Record<string, unknown>;
}

async function stream(body: Record<string, unknown>): Promise<StreamResult> {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ stream: true, stream_options: { include_usage: true }, ...body }),
  });
  const result: StreamResult = {
    status: res.status,
    chunkShape: undefined,
    finish: null,
    textChars: 0,
    usage: null,
    completionTokens: null,
    calls: [],
    messageExtras: {},
  };
  if (!res.ok || res.body === null) {
    const text = await res.text().catch(() => '');
    try {
      const parsed: unknown = JSON.parse(text);
      result.errorShape = shapeOf(parsed);
      const err = (parsed as { error?: { code?: unknown; type?: unknown } }).error;
      result.errorCode = String(err?.code ?? err?.type ?? '');
    } catch {
      result.errorShape = 'non-json';
    }
    return result;
  }
  const calls = new Map<number, ToolCallRaw>();
  for await (const line of readLines(res.body)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') break;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      continue;
    }
    result.chunkShape = mergeShape(result.chunkShape, shapeOf(chunk));
    const choices = (chunk['choices'] ?? []) as Array<Record<string, unknown>>;
    const choice = choices[0];
    if (choice) {
      if (typeof choice['finish_reason'] === 'string') result.finish = choice['finish_reason'];
      const delta = (choice['delta'] ?? {}) as Record<string, unknown>;
      if (typeof delta['content'] === 'string') result.textChars += delta['content'].length;
      for (const [k, v] of Object.entries(delta)) {
        if (k === 'role' || k === 'content' || k === 'tool_calls') continue;
        result.messageExtras[k] = mergeValue(result.messageExtras[k], v);
      }
      for (const part of (delta['tool_calls'] ?? []) as Array<Record<string, unknown>>) {
        const index = typeof part['index'] === 'number' ? part['index'] : 0;
        const slot = calls.get(index) ?? { index, raw: {}, args: '', name: '', id: '' };
        const fn = (part['function'] ?? {}) as Record<string, unknown>;
        if (typeof part['id'] === 'string' && part['id'] !== '') slot.id = part['id'];
        if (typeof fn['name'] === 'string') slot.name += fn['name'];
        if (typeof fn['arguments'] === 'string') slot.args += fn['arguments'];
        for (const [k, v] of Object.entries(part)) {
          if (k === 'index' || k === 'function' || k === 'id' || k === 'type') continue;
          slot.raw[k] = mergeValue(slot.raw[k], v);
        }
        calls.set(index, slot);
      }
    }
    if (chunk['usage'] && typeof chunk['usage'] === 'object') {
      result.usage = shapeOf(chunk['usage']);
      const ct = (chunk['usage'] as { completion_tokens?: unknown }).completion_tokens;
      if (typeof ct === 'number') result.completionTokens = ct;
    }
  }
  result.calls = [...calls.values()].sort((a, b) => a.index - b.index);
  return result;
}

/** Keep the latest non-string value; concatenate string fragments. */
function mergeValue(prev: unknown, next: unknown): unknown {
  if (typeof prev === 'string' && typeof next === 'string') return prev + next;
  if (Array.isArray(prev) && Array.isArray(next)) return [...prev, ...next];
  return next ?? prev;
}

const FAKE_RESULT = (code: string) =>
  JSON.stringify({
    code,
    fact: code.toLowerCase().includes('heron') ? 'Launches in March.' : 'Owned by the platform team.',
  });

/** `model[@effort]`: the effort goes out as `reasoning_effort`, the way src/llm/providers/llmapi.ts sends it. */
function request(spec: string): Record<string, unknown> {
  const [model, effort] = spec.split('@');
  return { model, ...(effort ? { reasoning_effort: effort } : {}) };
}

async function twoRounds(spec: string) {
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: QUESTION },
  ];
  const first = await stream({ ...request(spec), messages, tools: [LOOKUP] });
  const summary: Record<string, unknown> = {
    first: {
      status: first.status,
      errorCode: first.errorCode,
      errorShape: first.errorShape,
      finish: first.finish,
      calls: first.calls.length,
      chunkShape: first.chunkShape,
      usage: first.usage,
    },
    toolCallExtras: first.calls.length > 0 ? shapeOf(first.calls[0]!.raw) : null,
    messageExtras: shapeOf(first.messageExtras),
  };
  if (first.calls.length === 0) return summary;

  const results = first.calls.map((c) => {
    let code = '';
    try {
      code = String((JSON.parse(c.args || '{}') as { code?: unknown }).code ?? '');
    } catch {
      /* none */
    }
    return { role: 'tool', tool_call_id: c.id, content: FAKE_RESULT(code) };
  });
  const call = (c: ToolCallRaw, withExtras: boolean) => ({
    id: c.id,
    type: 'function',
    function: { name: c.name, arguments: c.args || '{}' },
    ...(withExtras ? c.raw : {}),
  });
  const reasoningExtras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(first.messageExtras))
    if (k !== 'reasoning_content' && k !== 'reasoning') reasoningExtras[k] = v;

  const echoed = await stream({
    ...request(spec),
    tools: [LOOKUP],
    messages: [
      ...messages,
      { role: 'assistant', content: null, tool_calls: first.calls.map((c) => call(c, true)), ...reasoningExtras },
      ...results,
    ],
  });
  const stripped = await stream({
    ...request(spec),
    tools: [LOOKUP],
    messages: [
      ...messages,
      { role: 'assistant', content: null, tool_calls: first.calls.map((c) => call(c, false)) },
      ...results,
    ],
  });
  summary['secondEchoed'] = {
    status: echoed.status,
    errorCode: echoed.errorCode,
    finish: echoed.finish,
    calls: echoed.calls.length,
    textChars: echoed.textChars,
  };
  summary['secondStripped'] = {
    status: stripped.status,
    errorCode: stripped.errorCode,
    finish: stripped.finish,
    calls: stripped.calls.length,
    textChars: stripped.textChars,
  };
  return summary;
}

async function longAnswer(spec: string) {
  const r = await stream({
    ...request(spec),
    messages: [
      {
        role: 'user',
        content:
          'Write an original story of at least 6,000 words about a lighthouse keeper. Do not stop early and do not summarize.',
      },
    ],
  });
  return {
    status: r.status,
    errorCode: r.errorCode,
    finish: r.finish,
    completionTokens: r.completionTokens,
    textChars: r.textChars,
  };
}

async function main() {
  const out: Record<string, unknown> = { probedAt: new Date().toISOString().slice(0, 10), base: BASE };
  const argv = process.argv.slice(2).filter((a) => a !== '--');
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  // The user's Settings selection unless --models names others.
  const specs = (flag('models') ?? '').split(',').filter(Boolean);
  if (!specs.length) specs.push(selectionSpec(llmapiSelection(flag('prefs') ?? livePrefsPath(homedir()))));
  for (const spec of specs) {
    process.stdout.write(`two rounds on ${spec}… `);
    out[`twoRounds:${spec}`] = await twoRounds(spec);
    console.log('done');
  }
  process.stdout.write(`long answer on ${specs[0]}… `);
  out[`longAnswer:${specs[0]}`] = await longAnswer(specs[0]!);
  console.log('done');
  mkdirSync(join(OUT, '..'), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, (k, v) => (k === 'chunkShape' ? '[see file]' : v), 2));
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`probe failed: ${message.split(KEY).join('[key]')}`);
  process.exit(1);
});
