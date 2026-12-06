import { describe, expect, it, vi } from 'vitest';
import { safeLoadWebAuth, type WebAuth } from './webAuth';

const fake: WebAuth = { start: async () => ({ kind: 'cancelled' }), cancel: () => {} };

describe('loading the macOS web-authentication binding', () => {
  it('is never loaded off macOS', () => {
    const load = vi.fn(() => fake);
    expect(safeLoadWebAuth('win32', load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('is null when the binding cannot load', () => {
    expect(
      safeLoadWebAuth('darwin', () => {
        throw new Error('dlopen failed');
      }),
    ).toBeNull();
  });

  it('is the binding on macOS', () => {
    expect(safeLoadWebAuth('darwin', () => fake)).toBe(fake);
  });
});
