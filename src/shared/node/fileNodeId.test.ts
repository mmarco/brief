import { expect, it } from 'vitest';
import { fileNodeId, exactNodeId, nodeIdMatches } from './fileNodeId';
it('preserves distinct full uint64 IDs and Mac numeric compatibility', () => {
  const one = 9007199254740992n,
    two = one + 1n;
  expect(fileNodeId(one, 'win32')).not.toBe(fileNodeId(two, 'win32'));
  expect(exactNodeId(fileNodeId(two, 'win32'))).toBe(two);
  expect(nodeIdMatches(two, fileNodeId(one, 'win32'))).toBe(false);
  expect(fileNodeId(42n, 'darwin')).toBe(42);
  expect(nodeIdMatches(42n, 42)).toBe(true);
});
it.each([NaN, Infinity, -1, 9007199254740992, 'win32:01', 'win32:-1', 'win32:18446744073709551616', 'wrong:42'])(
  'rejects an inexact or noncanonical ID %s',
  (value) => {
    expect(() => exactNodeId(value as never)).toThrow('file-unverified');
  },
);
