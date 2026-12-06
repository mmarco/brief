import { describe, expect, it } from 'vitest';
import { sourceBodyMarkdown, type BodyDialect } from './index';
import { renderMarkup } from './testing';

/**
 * One long paragraph of punctuated lines: the shape that makes the Markdown
 * parser slow when each line holds escapes (final review, finding 1). A
 * source body must render within 2.5 times the time of the same raw text
 * with no dialect, measured in the same run, so machine load cancels out.
 */
const BODY = Array.from({ length: 5000 }, (_, n) => `Line ${n + 1}: see the report, at 10:30 (room B) - thanks!`).join(
  '\n',
);

/** The fastest of two runs, in milliseconds. */
function fastest(render: () => string): number {
  let best = Infinity;
  for (let run = 0; run < 2; run++) {
    const started = performance.now();
    render();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

describe('source body render time', () => {
  for (const dialect of ['literal', 'slack', 'whatsapp'] as const satisfies readonly BodyDialect[]) {
    it(`renders 5,000 punctuated lines in the ${dialect} dialect within 2.5 times the raw text`, () => {
      const raw = fastest(() => renderMarkup(BODY));
      const converted = fastest(() => renderMarkup(sourceBodyMarkdown(BODY, dialect), dialect));
      expect(converted, `raw ${raw.toFixed(0)} ms, ${dialect} ${converted.toFixed(0)} ms`).toBeLessThan(raw * 2.5);
    }, 120_000);
  }
});
