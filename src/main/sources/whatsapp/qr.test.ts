import { describe, expect, it } from 'vitest';
import { qrModules } from './qr';

describe('qrModules', () => {
  it('draws a square matrix with the three finder patterns, and never returns the payload', () => {
    const m = qrModules('2@fixture-qr-1,14155552699,abcdefghijklmnopqrstuvwxyz0123456789');
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    const n = m.length;
    for (const [r, c] of [
      [0, 0],
      [0, n - 7],
      [n - 7, 0],
    ] as const) {
      expect(m[r]![c]).toBe(true);
      expect(m[r + 1]![c + 1]).toBe(false);
      expect(m[r + 3]![c + 3]).toBe(true);
    }
    expect(JSON.stringify(m)).not.toContain('fixture-qr');
  });
});
