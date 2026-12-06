/**
 * Ask benchmark through LLM API (openspec benchmark-fast-ask-models, design D1):
 * Brief's own tool loop (src/ask/runner.ts), the in-process Brief MCP tools and
 * the llmapi.ai provider, with the retrieval worker's hybrid query path
 * (Nomic query embedding through Ollama + FTS5/sqlite-vec) played in-process.
 *
 *   npx vite-node scripts/bench-ask-llmapi.ts -- [--models id@effort,…] \
 *     --questions <file.json> [--sample A] [--snapshot on|off|both] [--judge] [--out <dir>] \
 *     [--source <brief.db> | --copy <owned copy>] [--keep-copy] [--rpm 28] \
 *     [--prefs <preferences.json>] [--shipped-prompt]
 *   npx vite-node scripts/bench-ask-llmapi.ts -- --judge-only <out dir> --copy <owned copy>
 *   npx vite-node scripts/bench-ask-llmapi.ts -- --synthetic      (no profile, no network: a wiring check)
 *
 * Profile safety: by default it snapshots the normal profile's brief.db with
 * VACUUM INTO into an owned temp folder (one read snapshot, so a running Brief
 * cannot restart it) and deletes it at exit unless --keep-copy. --copy reuses
 * an owned copy; a path inside the live profile folder is always refused.
 * Real records go to llmapi.ai and each model's upstream, and with --judge to
 * Anthropic: run it on purpose (CLAUDE.md, "Real-cloud test authorization").
 *
 * Output: aggregates only on stdout (no names, answers or record text).
 * Per-question traces (turn timings, tool names and arguments, result
 * excerpts, answers) go to --out, by default a folder under the OS temp dir;
 * bench-out/ is git-ignored too.
 *
 * Questions: a JSON array of {id, question, must?: string[][], mustNot?: string[]}
 * (scripts/lib/askBench.ts). Real question sets hold personal names and stay
 * outside git (keep them beside your profile copies, never under the repo);
 * pass them with --questions and label each run with --sample.
 *
 * Settings: without --models it benchmarks the LLM API model and effort the
 * user's Settings resolve to (the normal profile's preferences.json, read
 * only, or --prefs), and every run sends the saved Ask instructions, as Ask
 * does; --shipped-prompt sends DEFAULT_ASK_SYSTEM_PROMPT instead.
 *
 * Pacing: llmapi.ai allows 30 requests per minute per account. A rolling
 * limiter keeps --rpm (default 28) and records waits apart from model time.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../src/db/index';
import { runRagSearch } from '../src/db/rag/search';
import { ragModelState, semanticServable } from '../src/db/rag/model';
import { indexAll, seedRecord } from '../src/db/rag/testing';
import { ragIndexing, stepRagIndex } from '../src/db/rag/indexer';
import { loadSqliteVec } from '../src/main/sqliteVecExtension';
import { LocalEmbedding } from '../src/main/localEmbedding';
import { connectInProcess, type BriefToolClient } from '../src/mcp/inProcess';
import type { RetrievalApi, ToolDeps } from '../src/mcp/tools/types';
import { runToolLoop } from '../src/ask/runner';
import { nativeStep } from '../src/ask/backends/loop';
import type { ModelStep } from '../src/ask/backends/types';
import { buildAskTranscript, contextSnapshotText } from '../src/ask/prompt';
import { formatLocal } from '../src/mcp/tools/dates';
import { createLlmapiProvider } from '../src/llm/providers/llmapi';
import { createAnthropicProvider } from '../src/llm/providers/anthropic';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../src/shared/web/askPrompt';
import type { ChatMessage } from '../src/shared/web/types';
import type { RagRequest, RagResult } from '../src/shared/web/ragSearch';
import {
  citationStats,
  gradeAnswer,
  judgeAnswers,
  liveProfileDir,
  livePrefsPath,
  llmapiSelection,
  loadQuestions,
  median,
  percentile,
  RateLimiter,
  refuseLiveProfile,
  selectionSpec,
  toolCallAsText,
  type Question,
} from './lib/askBench';

// ---------------------------------------------------------------- arguments
const argv = process.argv.slice(2).filter((a) => a !== '--');
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string): boolean => argv.includes(`--${name}`);
const JUDGE_MODEL = flag('judge-model') ?? 'claude-opus-5-5';
const RPM = Number(flag('rpm') ?? 28);
const OUT = resolve(
  flag('out') ?? flag('judge-only') ?? join(tmpdir(), `brief-bench-${new Date().toISOString().replace(/[:.]/g, '-')}`),
);

for (const path of ['.env', join(realpathSync('.'), '../../../.env')]) {
  try {
    process.loadEnvFile(path);
  } catch {
    /* none */
  }
}

// ---------------------------------------------------------------- traces
interface Turn {
  startMs: number;
  firstByteMs: number | null;
  durationMs: number;
  rateWaitMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  toolCalls: string[];
  textChars: number;
}
interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  ms: number;
  ok: boolean;
  resultChars: number;
  resultHead: string;
  sentSources: string[];
}
interface RetrievalTrace {
  embedMs: number;
  searchMs: number;
  hits: number;
  warning: string | null;
}
export interface RunTrace {
  sample: string;
  variant: 'snapshot' | 'no-snapshot';
  model: string;
  effort: string | null;
  upstream: string | null;
  questionId: string;
  question: string;
  answer: string;
  error: string | null;
  /** When the question was sent, local time with offset: what "today" meant for this answer. */
  askedAt: string;
  /** Which Ask instructions the run sent: the user's saved ones (as Ask does) or the shipped default. */
  systemPromptSource: 'settings' | 'shipped';
  wallMs: number;
  rateWaitMs: number;
  turns: Turn[];
  tools: ToolTrace[];
  retrieval: RetrievalTrace[];
  receivedIds: string[];
  citations: ReturnType<typeof citationStats>;
  toolCallAsText: boolean;
  grade: ReturnType<typeof gradeAnswer>;
}

// ---------------------------------------------------------------- retrieval
/** The retrieval worker's query path (src/main/workers/retrieval-worker.ts), timed. */
function hybridRetrieval(db: Db, log: RetrievalTrace[], semantic: boolean): RetrievalApi {
  const embedding = new LocalEmbedding();
  return {
    async query(request: RagRequest, signal?: AbortSignal): Promise<RagResult> {
      const mode = request.mode ?? 'hybrid';
      let vector: Float32Array | null = null;
      let embedMs = 0;
      if (semantic && mode !== 'lexical' && request.query.trim()) {
        const state = ragModelState(db);
        if (semanticServable(state)) {
          const t = performance.now();
          try {
            vector = (await embedding.embed(state.active_model, [request.query], 'query', signal))[0] ?? null;
          } catch {
            vector = null;
          }
          embedMs = performance.now() - t;
        }
      }
      const t = performance.now();
      const result = runRagSearch(
        db,
        request.query,
        request.k ?? 8,
        vector ? mode : 'lexical',
        vector,
        vector ? undefined : 'embedding-failed',
        false,
        request.scope,
      );
      log.push({ embedMs, searchMs: performance.now() - t, hits: result.hits.length, warning: result.warning ?? null });
      return result;
    },
    async status() {
      return { accounts: [], indexing: false, semantic: semantic ? 'ready' : 'unavailable' };
    },
  };
}

// ---------------------------------------------------------------- one run
const message = (content: string): ChatMessage => ({
  id: 'q',
  chatId: 'bench',
  parentId: null,
  siblingIndex: 0,
  siblingCount: 1,
  role: 'user',
  content,
  status: 'complete',
  finish: null,
  error: null,
  provider: null,
  modelId: null,
  tier: null,
  downgradeReason: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  citationsRemoved: false,
  notice: null,
  createdAt: 0,
  updatedAt: 0,
});

interface Env {
  db: Db;
  host: BriefToolClient;
  zone: string;
  systemPrompt: string;
  systemPromptSource: RunTrace['systemPromptSource'];
  retrievalLog: RetrievalTrace[];
  limiter: RateLimiter;
  step: (effort: string | null, model: string, upstream: { value: string | null }) => ModelStep;
}

async function runOne(
  env: Env,
  sample: string,
  variant: RunTrace['variant'],
  spec: string,
  q: Question,
): Promise<RunTrace> {
  const [model, effort = null] = spec.split('@') as [string, string | undefined];
  env.retrievalLog.length = 0;
  const upstream = { value: null as string | null };
  const betweenWait = await env.limiter.acquire(8);
  // The clock starts before the context read: the app does that work at Send too.
  const started = performance.now();
  // What the app sends (src/main/ipc/ask.ts): the question after its Brief context, through buildAskTranscript.
  const snapshot = variant === 'snapshot' ? await env.host.call('brief_context', {}) : null;
  const built = buildAskTranscript({
    systemPrompt: env.systemPrompt,
    branch: [
      {
        message: message(q.question),
        items: [],
        toolCalls: [],
        contextSnapshot: snapshot?.ok ? contextSnapshotText(snapshot.text) : null,
      },
    ],
  });
  const trace: RunTrace = {
    sample,
    variant,
    model,
    effort,
    upstream: null,
    questionId: q.id,
    question: q.question,
    answer: '',
    error: null,
    askedAt: formatLocal(Date.now(), env.zone),
    systemPromptSource: env.systemPromptSource,
    wallMs: 0,
    rateWaitMs: betweenWait,
    turns: [],
    tools: [],
    retrieval: [],
    receivedIds: [],
    citations: { total: 0, valid: 0, unreceived: 0, formatSlips: 0 },
    toolCallAsText: false,
    grade: null,
  };
  const clock = () => performance.now() - started;
  const inner = env.step(effort, model, upstream);
  const timed: ModelStep = (m, system, transcript, tools, toolChoice, signal) =>
    (async function* () {
      const wait = await env.limiter.acquire(1);
      env.limiter.record();
      const turn: Turn = {
        startMs: clock(),
        firstByteMs: null,
        durationMs: 0,
        rateWaitMs: wait,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        toolCalls: [],
        textChars: 0,
      };
      trace.turns.push(turn);
      for await (const d of inner(m, system, transcript, tools, toolChoice, signal)) {
        if (turn.firstByteMs === null) turn.firstByteMs = clock() - turn.startMs;
        if (d.type === 'text') turn.textChars += d.text.length;
        else if (d.type === 'tool_call') turn.toolCalls.push(d.call.name);
        else if (d.type === 'usage') {
          turn.inputTokens = d.inputTokens;
          turn.outputTokens = d.outputTokens;
          turn.cacheReadTokens = d.cacheReadTokens;
        }
        yield d;
      }
      turn.durationMs = clock() - turn.startMs;
    })();
  const pending = new Map<string, { name: string; args: Record<string, unknown>; at: number }>();
  const received = new Set<string>();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10 * 60_000);
  try {
    for await (const ev of runToolLoop(
      timed,
      { modelId: model, system: built.system, transcript: built.transcript },
      env.host,
      controller.signal,
    )) {
      if (ev.type === 'text') trace.answer += ev.text;
      else if (ev.type === 'tool-call') pending.set(ev.id, { name: ev.name, args: ev.args, at: clock() });
      else if (ev.type === 'tool-result') {
        const call = pending.get(ev.id);
        for (const s of ev.sent) received.add(s.entry.contentId);
        trace.tools.push({
          name: call?.name ?? '?',
          args: call?.args ?? {},
          ms: call ? clock() - call.at : 0,
          ok: ev.ok,
          resultChars: ev.text.length,
          resultHead: ev.text.slice(0, 1500),
          sentSources: ev.sent.map((s) => s.entry.source),
        });
      }
    }
  } catch (err) {
    trace.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  } finally {
    clearTimeout(timer);
  }
  trace.wallMs = clock();
  trace.upstream = upstream.value;
  trace.rateWaitMs += trace.turns.reduce((s, t) => s + t.rateWaitMs, 0);
  trace.retrieval = [...env.retrievalLog];
  trace.receivedIds = [...received];
  trace.citations = citationStats(trace.answer, received);
  trace.toolCallAsText = toolCallAsText(trace.answer);
  trace.grade = gradeAnswer(trace.answer, q, trace.error !== null);
  return trace;
}

// ---------------------------------------------------------------- report
interface JudgeRow {
  sample: string;
  variant: string;
  questionId: string;
  model: string;
  overall: number;
  correct: number;
  complete: number;
  cites: number;
  note: string;
}
const fmt = (ms: number) => (Number.isNaN(ms) ? '—' : `${(ms / 1000).toFixed(1)} s`);

function report(traces: readonly RunTrace[], judged: readonly JudgeRow[] = []): string {
  const lines = [
    '| Model · effort | Variant | Runs | Errors | 429 failures | Median wall | p90 wall | Median first byte | Turns | Tool calls | Tool errors | Refused repeats | Citations valid | Slips | Unreceived | Tool calls as text | Judge overall | Judge correct |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  const keys = [...new Set(traces.map((t) => `${t.model}${t.effort ? `@${t.effort}` : ''}\u0000${t.variant}`))];
  for (const key of keys) {
    const [spec, variant] = key.split('\u0000') as [string, string];
    const rs = traces.filter((t) => `${t.model}${t.effort ? `@${t.effort}` : ''}` === spec && t.variant === variant);
    const ok = rs.filter((t) => !t.error);
    const cites = rs.reduce(
      (s, t) => ({
        total: s.total + t.citations.total,
        valid: s.valid + t.citations.valid,
        slips: s.slips + t.citations.formatSlips,
        un: s.un + t.citations.unreceived,
      }),
      { total: 0, valid: 0, slips: 0, un: 0 },
    );
    const js = judged.filter((j) => j.model === spec && j.variant === variant);
    const avg = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : '—');
    const firstBytes = ok.flatMap((t) => t.turns.map((u) => u.firstByteMs ?? u.durationMs));
    // broaden-ask-tools: failed calls, and identical repeats the loop refused to run (runner.ts repeatedFailureResult).
    const toolErrors = rs.reduce((n, t) => n + t.tools.filter((c) => !c.ok).length, 0);
    const refused = rs.reduce(
      (n, t) => n + t.tools.filter((c) => c.resultHead.startsWith('Not run: this exact call already failed')).length,
      0,
    );
    const rateFailures = rs.filter((t) => t.error?.includes('429')).length;
    lines.push(
      `| ${spec} | ${variant} | ${rs.length} | ${rs.length - ok.length} | ${rateFailures} | ${fmt(median(ok.map((t) => t.wallMs)))} | ${fmt(
        percentile(
          ok.map((t) => t.wallMs),
          90,
        ),
      )} | ` +
        `${fmt(median(firstBytes))} | ${avg(ok.map((t) => t.turns.length))} | ${avg(ok.map((t) => t.tools.length))} | ${toolErrors} | ${refused} | ${cites.total ? `${Math.round((100 * cites.valid) / cites.total)}%` : '—'} | ` +
        `${cites.slips} | ${cites.un} | ${rs.filter((t) => t.toolCallAsText).length} | ${avg(js.map((j) => j.overall))} | ${avg(js.map((j) => j.correct))} |`,
    );
  }
  return lines.join('\n');
}

function readTraces(dir: string): RunTrace[] {
  return readdirSync(dir)
    .filter((f) => f.startsWith('trace-') && f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as RunTrace);
}

// ---------------------------------------------------------------- judge
async function judgeAll(traces: readonly RunTrace[], host: BriefToolClient): Promise<JudgeRow[]> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set (.env): the judge runs on Claude');
  const provider = createAnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY });
  const complete = async (system: string, prompt: string): Promise<string> => {
    let out = '';
    for await (const d of provider.stream(
      JUDGE_MODEL,
      system,
      [{ role: 'user', content: prompt }],
      new AbortController().signal,
    ))
      if (d.type === 'text') out += d.text;
    return out;
  };
  const rows: JudgeRow[] = [];
  const groups = [...new Set(traces.map((t) => `${t.sample}\u0000${t.variant}\u0000${t.questionId}`))];
  for (const [g, key] of groups.entries()) {
    const runs = traces.filter((t) => `${t.sample}\u0000${t.variant}\u0000${t.questionId}` === key && !t.error);
    if (!runs.length) continue;
    const ids = new Set<string>();
    for (const r of runs)
      for (const m of r.answer.matchAll(/\{\{cite:([^}]+)\}\}/g))
        for (const id of m[1]!.split(/[,\s]+/)) {
          const clean = id.replace(/^content:/, '');
          if (clean) ids.add(clean);
        }
    const evidence: string[] = [];
    for (const id of ids) {
      const res = await host.call('get_record', { ids: [id] });
      evidence.push(`### Record ${id}\n${res.ok ? res.text.slice(0, 6000) : '(not found or not eligible)'}`);
    }
    const answers = runs.map((r) => ({
      answer: r.answer,
      askedAt: r.askedAt,
      trail: r.tools
        .map((t) => `- ${t.name}(${JSON.stringify(t.args)}) -> ${t.resultChars} chars: ${t.resultHead.slice(0, 700)}`)
        .join('\n'),
    }));
    try {
      const { mean } = await judgeAnswers(
        complete,
        runs[0]!.question,
        new Date().toISOString().slice(0, 10),
        evidence,
        answers,
        2,
        g + 1,
      );
      runs.forEach((r, i) => {
        const m = mean[i];
        if (m)
          rows.push({
            sample: r.sample,
            variant: r.variant,
            questionId: r.questionId,
            model: `${r.model}${r.effort ? `@${r.effort}` : ''}`,
            ...m,
          });
      });
      process.stdout.write(`judged ${g + 1}/${groups.length}\n`);
    } catch (err) {
      process.stdout.write(
        `judge failed on group ${g + 1}: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}\n`,
      );
    }
  }
  return rows;
}

// ---------------------------------------------------------------- profile
function snapshotProfile(source: string): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'brief-bench-profile-'));
  const path = join(dir, 'brief.db');
  // A plain read-only handle: Brief's open() would apply migrations, a write.
  const original = new Database(source, { readonly: true, fileMustExist: true });
  try {
    original.prepare('VACUUM INTO ?').run(path);
  } finally {
    original.close();
  }
  return { path, dir };
}

// ---------------------------------------------------------------- synthetic
async function syntheticCorpus(): Promise<Db> {
  const db = open(':memory:');
  seedRecord(db, 'gmail', 'offsite', {
    edit: (p) => {
      p.title = 'Lisbon offsite';
      p.body = 'We picked Lisbon for the May offsite.';
    },
  });
  seedRecord(db, 'apple-notes', 'pricing', {
    edit: (p) => {
      p.title = 'Pilot pricing';
      p.body = 'Floor is $40k, target $50k.';
    },
  });
  await indexAll(db);
  return db;
}

/** No model: searches the question's words once, then answers with the result text. */
const oracleStep: ModelStep = async function* (_m, _s, transcript) {
  const last = transcript[transcript.length - 1];
  if (last?.role === 'user') {
    const words = last.content
      .split('\n\n')
      .at(-1)!
      .replace(/[^\p{L}\p{N} ]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3)
      .join(' ');
    yield { type: 'tool_call', call: { id: 'o1', name: 'search', arguments: { query: words || 'offsite' } } };
  } else
    yield {
      type: 'text',
      text: transcript
        .filter((t) => t.role === 'tool')
        .map((t) => t.content)
        .join('\n')
        .slice(0, 400),
    };
  yield { type: 'done', finish: 'stop' };
};

// ---------------------------------------------------------------- main
async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const judgeOnly = flag('judge-only');
  let ownedDir: string | null = null;
  let db: Db;
  const retrievalLog: RetrievalTrace[] = [];
  let semantic = true;
  if (has('synthetic')) {
    db = await syntheticCorpus();
    semantic = false;
  } else {
    let path = flag('copy');
    if (path) refuseLiveProfile(path, homedir());
    else if (judgeOnly) throw new Error('--judge-only needs --copy <the owned copy the runs used>');
    else {
      const source = flag('source') ?? join(liveProfileDir(homedir()), 'brief.db');
      const snap = snapshotProfile(source);
      path = snap.path;
      ownedDir = snap.dir;
    }
    db = open(realpathSync(path));
    try {
      loadSqliteVec(db);
    } catch {
      semantic = false;
    }
    // A copy a migration re-enumerated (054: thread keys) replays its rag documents first, as the
    // retrieval worker would; unchanged text only updates columns, so nothing is re-embedded.
    if (ragIndexing(db)) {
      const t0 = performance.now();
      for (let steps = 0; ragIndexing(db) && steps < 1_000_000; steps++) await stepRagIndex(db);
      process.stdout.write(`index settled in ${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
    }
  }
  const deps: ToolDeps = {
    db,
    retrieval: () => hybridRetrieval(db, retrievalLog, semantic),
    now: Date.now,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    region: process.env.BENCH_REGION ?? 'US',
  };
  const host = await connectInProcess(deps);
  try {
    if (judgeOnly) {
      const traces = readTraces(OUT);
      const judged = await judgeAll(traces, host);
      writeFileSync(join(OUT, 'judge.json'), JSON.stringify(judged, null, 2));
      console.log(report(traces, judged));
      return;
    }
    const limiter = new RateLimiter(RPM);
    // --synthetic reads no profile at all, Settings included, and sends nothing anywhere.
    if (has('synthetic') && has('judge')) throw new Error('--synthetic makes no network request: drop --judge');
    const selection = has('synthetic') ? null : llmapiSelection(flag('prefs') ?? livePrefsPath(homedir()));
    const systemPromptSource: RunTrace['systemPromptSource'] =
      has('shipped-prompt') || !selection ? 'shipped' : 'settings';
    const systemPrompt =
      selection && systemPromptSource === 'settings' ? selection.systemPrompt : DEFAULT_ASK_SYSTEM_PROMPT;
    let step: Env['step'];
    let specs: string[];
    if (has('synthetic') || has('oracle')) {
      step = () => oracleStep;
      specs = ['oracle'];
    } else {
      if (!process.env.LLMAPI_API_KEY) throw new Error('LLMAPI_API_KEY is not set (.env)');
      const apiKey = process.env.LLMAPI_API_KEY;
      step = (effort, _model, upstream) => {
        // Records which upstream the gateway picked, when it says so; the request itself is the app's.
        const fetchImpl: typeof fetch = async (url, init) => {
          const res = await fetch(url, init);
          upstream.value = res.headers.get('x-llmapi-provider') ?? res.headers.get('x-provider') ?? upstream.value;
          return res;
        };
        return nativeStep(createLlmapiProvider({ apiKey, fetchImpl }), effort);
      };
      specs = (flag('models') ?? '').split(',').filter(Boolean);
      // No --models: the model and effort the user's Settings resolve to.
      if (!specs.length && selection) specs = [selectionSpec(selection)];
    }
    const qFile = flag('questions');
    const questions: Question[] = qFile
      ? loadQuestions(qFile)
      : [{ id: 'offsite', question: 'Where is the offsite, and when?', must: [['lisbon']] }];
    const sample = flag('sample') ?? (qFile ? basename(qFile, '.json') : 'synthetic');
    const snapshotMode = flag('snapshot') ?? 'on';
    const variants: RunTrace['variant'][] =
      snapshotMode === 'both' ? ['snapshot', 'no-snapshot'] : snapshotMode === 'off' ? ['no-snapshot'] : ['snapshot'];
    const env: Env = { db, host, zone: deps.zone, systemPrompt, systemPromptSource, retrievalLog, limiter, step };
    const traces: RunTrace[] = [];
    for (const spec of specs)
      for (const variant of variants)
        for (const q of questions) {
          const t = await runOne(env, sample, variant, spec, q);
          traces.push(t);
          writeFileSync(
            join(OUT, `trace-${sample}-${variant}-${spec.replace(/[^\w.@-]/g, '_')}-${q.id}.json`),
            JSON.stringify(t, null, 2),
          );
          process.stdout.write(
            `${spec} · ${variant} · ${q.id}: ${t.error ? 'error' : `${(t.wallMs / 1000).toFixed(1)} s, ${t.turns.length} turns`}\n`,
          );
        }
    let judged: JudgeRow[] = [];
    if (has('judge')) {
      // This run's answers only: a reused --out folder never mixes older runs in (--judge-only reads the folder).
      judged = await judgeAll(traces, host);
      writeFileSync(join(OUT, 'judge.json'), JSON.stringify(judged, null, 2));
    }
    console.log(`\n${report(traces, judged)}\n\nTraces: ${OUT}`);
  } finally {
    await host.close();
    db.close();
    if (ownedDir && !has('keep-copy')) rmSync(ownedDir, { recursive: true, force: true });
    else if (ownedDir) console.log(`Kept the profile copy at ${ownedDir}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
