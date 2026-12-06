// Value: protects=a count badge in the collapsed rail fits its 40px control: above 999 it reads as whole thousands
// with a K (left-navigation-layout "The left navigation collapses to an icon rail"); fails_when=a 4-digit count
// overflows the badge, or a count is rounded up to a thousand it has not reached; why_new=the owner's 2026-12-02
// request
import { describe, expect, it } from 'vitest';
import { railCount } from './railCount.js';

describe('railCount', () => {
  it.each([
    [1, '1'],
    [13, '13'],
    [999, '999'],
    [1000, '1K'],
    [1001, '1K'],
    [1999, '1K'],
    [2000, '2K'],
    [12500, '12K'],
    [999999, '999K'],
    [1000000, '1000K'],
  ])('shows %i as %s', (count, text) => {
    expect(railCount(count)).toBe(text);
  });
});
