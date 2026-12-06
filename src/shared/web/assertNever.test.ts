import { describe, expect, it } from 'vitest';
import { assertNever } from './assertNever';

describe('assertNever', () => {
  it('throws if an untyped runtime value reaches an exhaustive boundary', () => {
    expect(() => assertNever('future-source' as never)).toThrow('Unexpected source kind: future-source');
  });
});
