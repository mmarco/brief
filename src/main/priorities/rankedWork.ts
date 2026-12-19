import { PRIORITY_MATCH_THRESHOLD } from '../../shared/web/types/priorities';

export interface RankCandidate {
  id: string;
  conversation: string;
}
export interface RankedTarget extends RankCandidate {
  ranks: Map<string, number>;
  best: number;
}
export interface RankScore {
  id: string;
  score: number;
}

/**
 * Every target with one neutral score, so planWaves keeps the reader's order: unread first, then newest first. The
 * fixture path and one-stage matching without a shortlist use it (simplify-ai-provider-settings D2).
 */
export function neutralRanking(targets: readonly { id: string }[]): RankScore[] {
  return targets.map((target) => ({ id: target.id, score: 1 }));
}

/** The reader supplies the canonical tie order. Keep each pair's rank for negative-write protection. */
export function planWaves(
  targets: RankCandidate[],
  rankings: Map<string, RankScore[]>,
): [RankedTarget[], RankedTarget[]] {
  const source = new Map(targets.map((target, index) => [target.id, { target, index }]));
  const picked = new Map<string, RankedTarget>();
  for (const [priority, scores] of rankings) {
    const sorted = scores
      .slice()
      .sort((a, b) => b.score - a.score || source.get(a.id)!.index - source.get(b.id)!.index);
    for (const [i, row] of sorted.slice(0, 80).entries()) {
      const target = picked.get(row.id) ?? {
        ...source.get(row.id)!.target,
        best: i + 1,
        ranks: new Map<string, number>(),
      };
      target.best = Math.min(target.best, i + 1);
      target.ranks.set(priority, i + 1);
      picked.set(row.id, target);
    }
  }
  const ordered = [...picked.values()].sort(
    (a, b) => a.best - b.best || source.get(a.id)!.index - source.get(b.id)!.index,
  );
  return [ordered.filter((t) => t.best <= 40), ordered.filter((t) => t.best > 40)];
}

export function writableScores(target: RankedTarget, scores: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(scores).filter(
      ([id, score]) =>
        Number.isFinite(score) &&
        score >= 0 &&
        score <= 1 &&
        (score >= PRIORITY_MATCH_THRESHOLD || target.ranks.has(id)),
    ),
  );
}
