import { describe, expect, it } from 'vitest';
import { formatShortSize } from './fileSize';

describe('formatShortSize', () => {
  it('gives one decimal for megabytes', () => {
    expect(formatShortSize(1258291)).toBe('1.2 MB');
  });
  it('gives whole bytes below one kilobyte', () => {
    expect(formatShortSize(950)).toBe('950 B');
  });
  it('switches unit at 1024', () => {
    expect(formatShortSize(1023)).toBe('1023 B');
    expect(formatShortSize(1024)).toBe('1.0 KB');
    expect(formatShortSize(1024 * 1024)).toBe('1.0 MB');
    expect(formatShortSize(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
  });
  it('never shows 1024.0 of a smaller unit after rounding', () => {
    expect(formatShortSize(1024 * 1024 - 1)).toBe('1.0 MB');
  });
});
