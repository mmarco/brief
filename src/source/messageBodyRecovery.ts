/** Compare only source content. The adapter verifies identity and owns revision ordering. */
export function bodyDecision(
  prior: string | undefined,
  body: string,
  order: 'newer' | 'same' | 'stale' | 'deleted',
  evidence: 'incomplete' | 'empty' | 'complete' | 'deleted',
  legacyBody?: string,
): 'accept' | 'unchanged' | 'defer' | 'reject' {
  if (order === 'stale' || order === 'deleted') return 'reject';
  if (evidence === 'deleted') return 'accept';
  if (evidence === 'incomplete' || (!body.trim() && evidence !== 'empty')) return 'defer';
  if (prior === body) return 'unchanged';
  if (prior === undefined || order === 'newer' || (legacyBody === prior && !!body.trim())) return 'accept';
  return 'defer';
}
