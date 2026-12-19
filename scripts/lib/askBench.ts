/**
 * Shared parts of the Ask benchmark (scripts/bench-ask-llmapi.ts; the local
 * Bonsai benchmark was removed): the question format and its checks, the blind
 * comparative judge, the gateway rate limiter, citation accounting, the
 * live-profile guard and the user's Ask selection from Settings. Pure except
 * the judge's model call, which takes its stream function as an argument, and
 * the read-only preferences read.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { readPrefs } from '../../src/main/prefs-store';
import { resolveAskRoute, type RouterEnv } from '../../src/llm/askRoute';
import { DEFAULT_LLM_SETTINGS } from '../../src/shared/web/types';

// ---------------------------------------------------------------- Settings selection
/** The LLM API model, effort and Ask instructions a preferences file resolves to. */
export interface LlmapiSelection {
  modelId: string;
  effort: string | null;
  systemPrompt: string;
  savedModel: string | null;
  savedEffort: string | null;
}

/**
 * What Ask would send through LLM API with these preferences: the saved model
 * and effort, else the shipped default pair, resolved by the app's own
 * preferences reader and router (src/main/prefs-store.ts, src/llm/askRoute.ts).
 * Read-only; a missing or unreadable file reads as the defaults, as in the app.
 */
export function llmapiSelection(prefsPath: string, env: RouterEnv = process.env as RouterEnv): LlmapiSelection {
  const ask = readPrefs(prefsPath).llm?.ask ?? DEFAULT_LLM_SETTINGS.ask;
  // The router needs a key only to stay on LLM API; this value is never sent anywhere.
  const result = resolveAskRoute(
    'llmapi',
    ask.models.llmapi,
    { ...env, LLMAPI_API_KEY: 'selection-only' },
    ask.efforts.llmapi,
  );
  if (!result.ready) throw new Error(`LLM API needs ${result.missingKey}`);
  const route = result.route;
  return {
    modelId: route.modelId,
    effort: route.reasoningEffort,
    systemPrompt: ask.systemPrompt,
    savedModel: ask.models.llmapi,
    savedEffort: ask.efforts.llmapi,
  };
}

/** The normal profile's preferences file: read, never written, for the user's selection. */
export const livePrefsPath = (home: string): string => join(liveProfileDir(home), 'preferences.json');

/** A benchmark model spec (`id@effort`) for a selection. */
export const selectionSpec = (s: Pick<LlmapiSelection, 'modelId' | 'effort'>): string =>
  s.effort ? `${s.modelId}@${s.effort}` : s.modelId;

// ---------------------------------------------------------------- questions
export interface Question {
  id: string;
  question: string;
  /** Every group must match (any pattern in a group). */
  must?: string[][];
  /** None may match. */
  mustNot?: string[];
}

/** A question file: a JSON array of {id, question, must?, mustNot?}. Anything else throws. */
export function loadQuestions(path: string): Question[] {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(raw)) throw new Error(`${path}: expected a JSON array of questions`);
  return raw.map((q, i) => {
    const row = q as Partial<Question>;
    if (typeof row.id !== 'string' || typeof row.question !== 'string')
      throw new Error(`${path}[${i}]: id and question are required strings`);
    return {
      id: row.id,
      question: row.question,
      ...(row.must ? { must: row.must } : {}),
      ...(row.mustNot ? { mustNot: row.mustNot } : {}),
    };
  });
}

export interface Grade {
  pass: boolean;
  missing: string[];
  forbidden: string[];
}

/** The must/mustNot checks, ignoring citation tokens. Null when the question has none. */
export function gradeAnswer(answer: string, q: Question, failed = false): Grade | null {
  if (!q.must && !q.mustNot) return null;
  const plain = answer.replace(/\{\{cite:[^}]+\}\}/g, '');
  const missing = (q.must ?? [])
    .filter((group) => !group.some((p) => new RegExp(p, 'i').test(plain)))
    .map((g) => g.join(' | '));
  const forbidden = (q.mustNot ?? []).filter((p) => new RegExp(p, 'i').test(plain));
  return { pass: !failed && missing.length === 0 && forbidden.length === 0, missing, forbidden };
}

// ---------------------------------------------------------------- statistics
export function median(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank percentile (p in 0..100). */
export function percentile(xs: readonly number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

// ---------------------------------------------------------------- rate limit
/**
 * A rolling-window request limiter: llmapi.ai allows 30 requests per minute
 * per account (benchmark-fast-ask-models). `acquire(n)` waits until n more
 * requests fit and returns how long it waited, so a benchmark can report the
 * wait apart from model time; `record()` marks one request started.
 */
export class RateLimiter {
  private readonly starts: number[] = [];
  constructor(
    readonly max: number,
    readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    if (!Number.isInteger(max) || max < 1) throw new Error('RateLimiter needs a positive integer maximum');
  }

  private inWindow(): number {
    const cutoff = this.now() - this.windowMs;
    while (this.starts.length && this.starts[0]! <= cutoff) this.starts.shift();
    return this.starts.length;
  }

  async acquire(n = 1): Promise<number> {
    const need = Math.min(n, this.max);
    const began = this.now();
    while (this.inWindow() + need > this.max) {
      const oldest = this.starts[this.inWindow() + need - this.max - 1]!;
      await this.sleep(Math.max(1, oldest + this.windowMs - this.now()));
    }
    return this.now() - began;
  }

  record(): void {
    this.inWindow();
    this.starts.push(this.now());
  }
}

// ---------------------------------------------------------------- profile guard
/** The profile folder a benchmark must never open directly. */
export const liveProfileDir = (home: string): string => join(home, 'Library', 'Application Support', 'Brief');

/** Throws when `candidate` is inside the live profile folder (symlinks resolved). */
export function refuseLiveProfile(candidate: string, home: string): void {
  // Resolve the nearest existing ancestor, so a symlinked folder cannot hide a path that does not exist yet.
  const real = (p: string): string => {
    const rest: string[] = [];
    let at = resolve(p);
    for (;;) {
      try {
        return join(realpathSync(at), ...rest.reverse());
      } catch {
        /* not there yet */
      }
      const parent = dirname(at);
      if (parent === at) return resolve(p);
      rest.push(basename(at));
      at = parent;
    }
  };
  const live = real(liveProfileDir(home));
  const target = real(candidate);
  if (target === live || target.startsWith(live + sep)) {
    throw new Error('Refusing the live Brief profile: pass a copy (the benchmark takes its own VACUUM INTO snapshot).');
  }
  // A hard link passes the path check but IS the live database: refuse the same
  // file, and any database file with a second name, since the copy is opened writable.
  const stats = statSync(candidate, { throwIfNoEntry: false });
  if (!stats?.isFile()) return;
  const liveDb = statSync(join(liveProfileDir(home), 'brief.db'), { throwIfNoEntry: false });
  if (stats.nlink > 1 || (liveDb && liveDb.dev === stats.dev && liveDb.ino === stats.ino)) {
    throw new Error('Refusing a hard-linked database: it may be the live Brief profile. Pass a VACUUM INTO copy.');
  }
}

// ---------------------------------------------------------------- answers
export interface CitationStats {
  total: number;
  valid: number;
  unreceived: number;
  formatSlips: number;
}

/**
 * Citations in an answer against the record ids the model received. A token
 * holding several ids, or anything that is not one received id, is a format
 * slip when every id inside it was received; otherwise it cites an unreceived
 * record. Brief renders both as plain text.
 */
export function citationStats(answer: string, received: ReadonlySet<string>): CitationStats {
  const out: CitationStats = { total: 0, valid: 0, unreceived: 0, formatSlips: 0 };
  for (const m of answer.matchAll(/\{\{cite:([^}]*)\}\}/g)) {
    out.total++;
    const body = m[1]!.trim();
    const single = body.replace(/^content:/, '');
    if (!/[,\s]/.test(single) && received.has(single)) {
      out.valid++;
      continue;
    }
    const ids = body
      .split(/[,\s]+/)
      .map((s) => s.replace(/^content:/, ''))
      .filter(Boolean);
    if (ids.length > 1 && ids.every((id) => received.has(id))) out.formatSlips++;
    else out.unreceived++;
  }
  return out;
}

/** A tool call a model wrote as text (seen with gpt-oss's harmony format through the gateway). */
export function toolCallAsText(answer: string): boolean {
  return /to=functions\.|<tool_call>|<\|call\|>|"name"\s*:\s*"(?:search|list_records|list_threads|count_records|get_record|find_people|get_contact|calendar_range|brief_context)"/.test(
    answer,
  );
}

// ---------------------------------------------------------------- judge
export interface JudgeGrade {
  correct: number;
  complete: number;
  cites: number;
  overall: number;
  note: string;
}
/** One graded answer. `askedAt` is when its question was sent, in the Mac's local time: the day the answer's "today" means. */
export interface JudgeAnswer {
  answer: string;
  trail: string;
  askedAt?: string | undefined;
}

/** A deterministic shuffle, so a judge pass is reproducible from its seed. */
export function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const a = [...xs];
  let s = seed >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** The comparative prompt: every answer to one question, anonymized, graded side by side against the cited records. */
export function judgePrompt(
  question: string,
  today: string,
  evidence: readonly string[],
  answers: readonly JudgeAnswer[],
): string {
  // Each answer is graded against the moment its question was asked: runs can straddle midnight,
  // and "tomorrow" asked at 23:50 is not the judge's tomorrow.
  const blocks = answers.map(
    (a, k) =>
      `## Answer ${String.fromCharCode(65 + k)}\n${a.askedAt ? `Asked at: ${a.askedAt} (judge dates such as "today", "tomorrow" and "last week" from this moment)\n` : ''}Tool calls it made:\n${a.trail || '(none)'}\n\nAnswer text:\n${a.answer || '(empty answer)'}`,
  );
  const when = answers.some((a) => a.askedAt)
    ? 'Each answer states when its question was asked; use that moment, not today, for relative dates.'
    : `Today is ${today}.`;
  return (
    `You grade assistants that answered a question about the user's own records (mail, messages, calendar, notes) using read-only search tools. ${when}\n\n` +
    `Question: ${question}\n\n# Evidence: full text of every record any answer cited\n${evidence.join('\n\n') || '(no records were cited)'}\n\n# Answers (anonymized, random order)\n${blocks.join('\n\n')}\n\n` +
    'Grade each answer 1-5 on: correct (claims match the evidence; invented facts are heavily penalized; a "nothing found" answer is correct only if no evidence shows otherwise), ' +
    'complete (covers what the question asks, using what the tools could find), cites (claims are supported by {{cite:content:ID}} tokens that point to relevant records; missing citations on factual claims lose points). ' +
    'Then give overall 1-5. Ignore style except when it hides the answer. ' +
    'Reply with JSON only: {"grades": {"A": {"correct": n, "complete": n, "cites": n, "overall": n, "note": "one short sentence"}, ...}}'
  );
}

export const JUDGE_SYSTEM = 'You are a strict, fair grader. You never favor an answer for its length or tone.';

/** Reads the judge's JSON reply into grades in answer order; a missing grade is null. */
export function parseJudge(reply: string, count: number): (JudgeGrade | null)[] {
  const json = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)) as {
    grades?: Record<string, Partial<JudgeGrade>>;
  };
  return Array.from({ length: count }, (_, k) => {
    const g = json.grades?.[String.fromCharCode(65 + k)];
    const n = (v: unknown) => (typeof v === 'number' && v >= 1 && v <= 5 ? v : null);
    if (!g || n(g.overall) === null) return null;
    return {
      correct: n(g.correct) ?? 0,
      complete: n(g.complete) ?? 0,
      cites: n(g.cites) ?? 0,
      overall: n(g.overall)!,
      note: String(g.note ?? '').slice(0, 300),
    };
  });
}

/**
 * Grade answers to one question in `passes` shuffled orders and average them.
 * `complete(system, prompt)` is the model call (Claude in both benchmarks).
 */
export async function judgeAnswers(
  complete: (system: string, prompt: string) => Promise<string>,
  question: string,
  today: string,
  evidence: readonly string[],
  answers: readonly JudgeAnswer[],
  passes = 2,
  seed = 1,
): Promise<{ grades: (JudgeGrade | null)[][]; mean: (JudgeGrade | null)[] }> {
  const perPass: (JudgeGrade | null)[][] = [];
  for (let p = 0; p < passes; p++) {
    const order = shuffled(
      answers.map((_, i) => i),
      seed * 7919 + p * 104729,
    );
    const graded = parseJudge(
      await complete(
        JUDGE_SYSTEM,
        judgePrompt(
          question,
          today,
          evidence,
          order.map((i) => answers[i]!),
        ),
      ),
      answers.length,
    );
    const back: (JudgeGrade | null)[] = new Array(answers.length).fill(null);
    order.forEach((i, k) => {
      back[i] = graded[k] ?? null;
    });
    perPass.push(back);
  }
  const mean = answers.map((_, i) => {
    const gs = perPass.map((p) => p[i]).filter((g): g is JudgeGrade => g !== null);
    if (!gs.length) return null;
    const avg = (k: keyof Omit<JudgeGrade, 'note'>) => gs.reduce((s, g) => s + g[k], 0) / gs.length;
    return {
      correct: avg('correct'),
      complete: avg('complete'),
      cites: avg('cites'),
      overall: avg('overall'),
      note: gs.map((g) => g.note).join(' / '),
    };
  });
  return { grades: perPass, mean };
}
