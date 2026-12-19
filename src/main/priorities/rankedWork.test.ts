import { describe, expect, it } from 'vitest';
import { neutralRanking, planWaves, writableScores } from './rankedWork';

describe('rebuilt priority shortlist', () => {
  const docs = Array.from({ length: 85 }, (_, i) => ({ id: String(i), conversation: 'thread' }));
  const byRank = (ordered: typeof docs) => ordered.map((t, i) => ({ id: t.id, score: 85 - i }));
  it('dispatches a target once by its best rank and caps new checks at rank 80', () => {
    const waves = planWaves(
      docs,
      new Map([
        ['a', byRank(docs)],
        ['b', byRank(docs)],
      ]),
    );
    expect(waves.map((w) => w.length)).toEqual([40, 40]);
    expect(waves[0].at(-1)?.id).toBe('39');
    expect(waves[1].at(-1)?.id).toBe('79');
  });
  it('accepts cross-priority positives, protects outside negatives and ignores omissions', () => {
    const [early] = planWaves(
      docs,
      new Map([
        ['a', byRank(docs)],
        ['b', byRank([...docs].reverse())],
      ]),
    );
    const target = early.find((t) => t.id === '0')!;
    expect(writableScores(target, { a: 0.1, b: 0.9 })).toEqual({ a: 0.1, b: 0.9 });
    expect(writableScores(target, { b: 0.1 })).toEqual({});
  });
});

// simplify-ai-provider-settings D2: without a shortlist every target has the neutral score, so the reader's order holds.
describe('one stage without a shortlist', () => {
  const docs = Array.from({ length: 120 }, (_, i) => ({ id: String(i), conversation: `c${i}` }));
  it('keeps corpus order, caps at 80 and ranks every planned target for every priority', () => {
    const waves = planWaves(
      docs,
      new Map([
        ['a', neutralRanking(docs)],
        ['b', neutralRanking(docs)],
      ]),
    );
    expect(waves[0].map((t) => t.id)).toEqual(docs.slice(0, 40).map((d) => d.id));
    expect(waves[1].map((t) => t.id)).toEqual(docs.slice(40, 80).map((d) => d.id));
    const fiftieth = waves[1].find((t) => t.id === '49')!;
    expect(writableScores(fiftieth, { a: 0.1, b: 0.2 })).toEqual({ a: 0.1, b: 0.2 });
  });
});
