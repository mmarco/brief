import { expect, it } from 'vitest';
import { SCOPE, filesSlot, slot } from './model.js';

it('keeps per-source run slots and Google scopes distinct', () => {
  expect(slot('gmail', 'one')).toBe('gmail:one');
  expect(filesSlot('one')).toBe('gmail:files:one');
  expect(new Set(Object.values(SCOPE)).size).toBe(4);
});
