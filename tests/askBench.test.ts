/**
 * The Ask benchmark helpers (scripts/lib/askBench.ts, benchmark-fast-ask-models D1):
 * the gateway rate limiter, the live-profile guard, citation accounting and
 * the judge's answer-order mapping. Vitest collects tests/, not scripts/.
 */
import { describe, expect, it } from 'vitest';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  citationStats,
  gradeAnswer,
  judgeAnswers,
  llmapiSelection,
  parseJudge,
  percentile,
  RateLimiter,
  refuseLiveProfile,
  selectionSpec,
  toolCallAsText,
} from '../scripts/lib/askBench';
import { writeFileSync } from 'node:fs';
import { DEFAULT_LLMAPI_EFFORT, DEFAULT_LLMAPI_MODEL, DEFAULT_PREFERENCES } from '../src/shared/web/types';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../src/shared/web/askPrompt';

describe('RateLimiter', () => {
  it('never starts more than its maximum in any rolling window, and reports how long it waited', async () => {
    let now = 0;
    const limiter = new RateLimiter(
      28,
      60_000,
      () => now,
      async (ms) => {
        now += ms;
      },
    );
    const starts: number[] = [];
    let waited = 0;
    for (let i = 0; i < 100; i++) {
      waited += await limiter.acquire(1);
      limiter.record();
      starts.push(now);
      now += 250; // a fast model: four requests a second
    }
    for (const t of starts) expect(starts.filter((s) => s >= t && s < t + 60_000).length).toBeLessThanOrEqual(28);
    expect(waited).toBeGreaterThan(0);
  });

  it('waits before a question until n requests fit, capped at the maximum', async () => {
    let now = 0;
    const limiter = new RateLimiter(
      5,
      60_000,
      () => now,
      async (ms) => {
        now += ms;
      },
    );
    for (let i = 0; i < 5; i++) {
      await limiter.acquire();
      limiter.record();
      now += 1_000;
    }
    // The third-oldest start (2,000 ms) leaves the window at 62,000.
    expect(await limiter.acquire(3)).toBe(57_000);
    expect(await limiter.acquire(50)).toBeGreaterThanOrEqual(0);
  });

  it('refuses a maximum that is not a positive integer', () => {
    expect(() => new RateLimiter(0)).toThrow();
  });
});

describe('refuseLiveProfile', () => {
  it('refuses the live profile folder and anything under it, including through a symlink, and allows an owned copy', () => {
    const home = mkdtempSync(join(tmpdir(), 'brief-bench-home-'));
    try {
      const live = join(home, 'Library', 'Application Support', 'Brief');
      mkdirSync(live, { recursive: true });
      expect(() => refuseLiveProfile(join(live, 'brief.db'), home)).toThrow(/live Brief profile/);
      expect(() => refuseLiveProfile(live, home)).toThrow(/live Brief profile/);
      const link = join(home, 'sneaky');
      symlinkSync(live, link, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() => refuseLiveProfile(join(link, 'brief.db'), home)).toThrow(/live Brief profile/);
      expect(() => refuseLiveProfile(join(home, 'copy', 'brief.db'), home)).not.toThrow();
      expect(() =>
        refuseLiveProfile(join(home, 'Library', 'Application Support', 'Brief-Dev', 'brief.db'), home),
      ).not.toThrow();
      // A hard link to the live database shares its file: refused wherever it lives.
      writeFileSync(join(live, 'brief.db'), 'db');
      mkdirSync(join(home, 'copy'));
      linkSync(join(live, 'brief.db'), join(home, 'copy', 'linked.db'));
      expect(() => refuseLiveProfile(join(home, 'copy', 'linked.db'), home)).toThrow(/hard-linked/);
      writeFileSync(join(home, 'copy', 'brief.db'), 'copy');
      expect(() => refuseLiveProfile(join(home, 'copy', 'brief.db'), home)).not.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('answer accounting', () => {
  const received = new Set(['a', 'b']);
  it('separates valid citations, format slips and citations of records no tool returned', () => {
    expect(
      citationStats('x {{cite:content:a}} y {{cite:content:a, b}} z {{cite:content:zz}} {{cite:b}}', received),
    ).toEqual({ total: 4, valid: 2, unreceived: 1, formatSlips: 1 });
    expect(citationStats('no citations', received)).toEqual({ total: 0, valid: 0, unreceived: 0, formatSlips: 0 });
  });

  it('spots a tool call written as text, and not ordinary prose', () => {
    expect(toolCallAsText('assistantcommentary to=functions.list_records json{"contactId":"x"}')).toBe(true);
    expect(toolCallAsText('{"name": "search", "arguments": {"query": "x"}}')).toBe(true);
    expect(toolCallAsText('I searched your mail and found the listing.')).toBe(false);
  });

  it('grades must and mustNot patterns without the citation tokens, and only when a question has them', () => {
    expect(
      gradeAnswer('Lisbon {{cite:content:a}}', { id: 'q', question: 'q', must: [['lisbon']], mustNot: ['content:a'] }),
    ).toEqual({ pass: true, missing: [], forbidden: [] });
    expect(gradeAnswer('Porto', { id: 'q', question: 'q', must: [['lisbon']] })?.pass).toBe(false);
    expect(gradeAnswer('anything', { id: 'q', question: 'q' })).toBeNull();
  });

  it('computes nearest-rank percentiles', () => {
    expect(percentile([5, 1, 3, 2, 4], 90)).toBe(5);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(Number.isNaN(percentile([], 90))).toBe(true);
  });
});

describe('judge', () => {
  it('tells the judge when each answer was asked, so relative dates are graded against that moment', async () => {
    const { judgePrompt } = await import('../scripts/lib/askBench');
    const prompt = judgePrompt(
      'What is on tomorrow?',
      '2026-09-28',
      [],
      [
        { answer: 'Sept 28', trail: '', askedAt: '2026-09-27T23:50:00-04:00' },
        { answer: 'Sept 29', trail: '', askedAt: '2026-09-28T00:10:00-04:00' },
      ],
    );
    expect(prompt).toContain('Asked at: 2026-09-27T23:50:00-04:00');
    expect(prompt).toContain('Asked at: 2026-09-28T00:10:00-04:00');
    expect(prompt).not.toContain('Today is 2026-09-28');
    expect(judgePrompt('q', '2026-09-28', [], [{ answer: 'a', trail: '' }])).toContain('Today is 2026-09-28');
  });

  it('reads grades by label and drops malformed ones', () => {
    const grades = parseJudge(
      'ok {"grades": {"A": {"correct": 5, "complete": 4, "cites": 3, "overall": 4, "note": "fine"}, "B": {"overall": 9}}}',
      2,
    );
    expect(grades).toEqual([{ correct: 5, complete: 4, cites: 3, overall: 4, note: 'fine' }, null]);
  });

  it('maps each shuffled pass back to the original answer order and averages the passes', async () => {
    const answers = [
      { answer: 'first', trail: '' },
      { answer: 'second', trail: '' },
      { answer: 'third', trail: '' },
    ];
    // The fake judge gives each answer a score fixed by its text, whatever label it gets.
    const score: Record<string, number> = { first: 5, second: 3, third: 1 };
    const complete = async (_system: string, prompt: string): Promise<string> => {
      const grades: Record<string, unknown> = {};
      for (const m of prompt.matchAll(/## Answer ([A-Z])\n[\s\S]*?Answer text:\n(\w+)/g)) {
        const s = score[m[2]!]!;
        grades[m[1]!] = { correct: s, complete: s, cites: s, overall: s, note: m[2] };
      }
      return JSON.stringify({ grades });
    };
    const { mean, grades } = await judgeAnswers(complete, 'q', '2026-09-28', [], answers, 2, 3);
    expect(grades).toHaveLength(2);
    expect(mean.map((g) => g?.overall)).toEqual([5, 3, 1]);
  });
});

describe('llmapiSelection (the Settings selection, read-only)', () => {
  const withPrefs = (ask: Record<string, unknown> | null, run: (path: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-bench-prefs-'));
    try {
      const path = join(dir, 'preferences.json');
      if (ask)
        writeFileSync(
          path,
          JSON.stringify({ version: 17, permissions: DEFAULT_PREFERENCES.permissions, llm: { ask } }),
        );
      run(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const ask = (llmapi: string | null, effort: string | null) => ({
    backend: 'llmapi',
    models: { anthropic: null, llmapi, llamacpp: null },
    efforts: { llmapi: effort },
    systemPrompt: 'Mine.',
  });

  it('uses the saved LLM API model, effort and instructions', () =>
    withPrefs(ask('some-model', 'low'), (path) => {
      expect(llmapiSelection(path, {})).toEqual({
        modelId: 'some-model',
        effort: 'low',
        systemPrompt: 'Mine.',
        savedModel: 'some-model',
        savedEffort: 'low',
      });
      expect(selectionSpec(llmapiSelection(path, {}))).toBe('some-model@low');
    }));

  it('follows the shipped default pair when nothing is saved, and a missing file reads as the defaults', () => {
    withPrefs(ask(null, null), (path) =>
      expect(llmapiSelection(path, {})).toMatchObject({ modelId: DEFAULT_LLMAPI_MODEL, effort: DEFAULT_LLMAPI_EFFORT }),
    );
    withPrefs(null, (path) =>
      expect(llmapiSelection(path, {})).toMatchObject({
        modelId: DEFAULT_LLMAPI_MODEL,
        effort: DEFAULT_LLMAPI_EFFORT,
        systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT,
      }),
    );
  });

  it('honors the env overrides the app honors', () =>
    withPrefs(ask(null, null), (path) => {
      expect(
        llmapiSelection(path, { BRIEF_LLM_MODEL_LLMAPI: 'env-model', BRIEF_LLM_EFFORT_LLMAPI: 'minimal' }),
      ).toMatchObject({ modelId: 'env-model', effort: 'minimal' });
    }));
});
