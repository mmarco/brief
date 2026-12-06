import { describe, expect, it } from 'vitest';
import {
  MIN_TIMESTAMP,
  afterTimestampCursor,
  afterTimestampCursorArgs,
  cleanText,
  cleanTextOrNull,
  emptyPage,
  pageOf,
  timestampCursorOf,
} from './inspectionHelpers';

describe('inspection helpers', () => {
  it('cleans text as plain text: dangerous markup defanged, control and bidi characters dropped, spacing tidied', () => {
    expect(cleanText('plain')).toBe('plain');
    // Plain text is not parsed as HTML: harmless tags stay literal, dangerous ones are defanged.
    expect(cleanText('<b>not markup</b>')).toBe('<b>not markup</b>');
    expect(cleanText('<script>alert(1)</script><p>Hi <i>there</i></p>')).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt;<p>Hi <i>there</i></p>',
    );
    expect(cleanText('<a href="javascript:alert(1)">click</a>')).toBe('&lt;a href="javascript:alert(1)"&gt;click</a>');
    // Markdown link syntax in plain text stays literal text.
    expect(cleanText('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
    expect(cleanText('a\u0000b\u202e')).toBe('ab');
    expect(cleanText('bell\u0007here')).toBe('bellhere');
    expect(cleanText('  spaced\n\n\nlines  ')).toBe('spaced\n\nlines');
    expect(cleanTextOrNull(null)).toBeNull();
    expect(cleanTextOrNull('<script>x</script>')).toBe('&lt;script&gt;x&lt;/script&gt;');
  });

  it('keeps the sentinel the source indexes were built on', () => {
    // Migrations 013, 014 and 016 index coalesce(timestamp,-8640000000000001).
    expect(MIN_TIMESTAMP).toBe(-8640000000000001);
    expect(String(MIN_TIMESTAMP)).toBe('-8640000000000001');
    expect(Number.isSafeInteger(MIN_TIMESTAMP)).toBe(true);
    expect(timestampCursorOf({ timestamp: null, id: 'gmail:a' })).toBe('-8640000000000001|gmail:a');
    expect(timestampCursorOf({ timestamp: 5, id: 'gmail:a' })).toBe('5|gmail:a');
  });

  it('builds the keyset condition over a nullable timestamp', () => {
    expect(afterTimestampCursor(null, 'n.timestamp', 'n.record_id')).toBe('');
    expect(afterTimestampCursorArgs(null)).toEqual([]);
    const cursor = { timestamp: 7, id: 'x' };
    expect(afterTimestampCursor(cursor, 'n.timestamp', 'n.record_id')).toBe(
      'AND (coalesce(n.timestamp,-8640000000000001)<? OR (coalesce(n.timestamp,-8640000000000001)=? AND n.record_id<?))',
    );
    expect(afterTimestampCursorArgs(cursor)).toEqual([7, 7, 'x']);
  });

  it('pages limit+1 rows', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(pageOf(rows, 2, (r) => r.id)).toEqual({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'b' });
    expect(pageOf(rows, 3, (r) => r.id)).toEqual({ items: rows, nextCursor: null });
    expect(pageOf(rows.slice(0, 1), 2, (r) => r.id)).toEqual({ items: [{ id: 'a' }], nextCursor: null });
    expect(pageOf([], 1, (r: { id: string }) => r.id)).toEqual({ items: [], nextCursor: null });
    expect(rows).toHaveLength(3); // the input is not mutated
  });

  it('returns a fresh empty page each time', () => {
    const a = emptyPage();
    expect(a).toEqual({ rows: [], nextCursor: null });
    expect(emptyPage()).not.toBe(a);
  });
});
