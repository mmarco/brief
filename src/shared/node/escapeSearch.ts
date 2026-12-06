/**
 * Escape helpers for SQL LIKE patterns.
 *
 * Pure functions, used by the main-process search module
 * (src/db/search.ts) and reusable client-side if we ever surface a
 * "highlight matched query in plain text" affordance. No DB imports.
 */

/**
 * Escape a user input for safe use in a LIKE pattern with `ESCAPE '\'`.
 * `%` and `_` are LIKE wildcards; `\` is the escape itself.
 *
 *   buildLikePattern('foo_bar') === '%foo\\_bar%'
 */
export function escapeLike(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/** Wrap an escaped fragment with `%` on both sides for substring match. */
export function buildLikePattern(input: string): string {
  return `%${escapeLike(input)}%`;
}

/**
 * Build a multi-term LIKE pattern that requires ALL whitespace-split
 * tokens to appear (in any order). Returns a list of patterns and the
 * SQL fragment to AND them together. Caller does:
 *
 *   const { patterns, whereFragment } = buildMultiLikePattern('foo bar', 'col');
 *   // whereFragment = "col LIKE ? ESCAPE '\\' AND col LIKE ? ESCAPE '\\'"
 *   stmt.all(...patterns, ...otherParams);
 */
export function buildMultiLikePattern(input: string, column: string): { patterns: string[]; whereFragment: string } {
  const tokens = splitTokens(input);
  if (tokens.length === 0) {
    return { patterns: [], whereFragment: '' };
  }
  const patterns = tokens.map(buildLikePattern);
  const whereFragment = tokens.map(() => `${column} LIKE ? ESCAPE '\\' COLLATE NOCASE`).join(' AND ');
  return { patterns, whereFragment };
}

function splitTokens(input: string): string[] {
  return input
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}
