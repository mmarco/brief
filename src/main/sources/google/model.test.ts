import { expect, it } from 'vitest';
import { filesSlot, slot } from './model.js';

it('keeps per-source run slots distinct', () => {
  expect(slot('gmail', 'one')).toBe('gmail:one');
  expect(filesSlot('one')).toBe('gmail:files:one');
});
