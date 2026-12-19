import { it, expect } from 'vitest';
import { verifyChatPosition, readAtPosition, type ChatSample } from './readPositions';
const now = 1797400000000;
const [a, b, c] = [now - 3, now - 2, now - 1] as const;
const sample: ChatSample = {
  id: '19:a',
  kind: 'Chat',
  latest: String(c),
  at: c,
  read: false,
  horizon: b + ';' + now + ';9007199254740993123',
  bookmark: '',
};
it('accepts only a proven bookmark immediately before the latest ID, and its cleared form', () => {
  const marked = {
    ...sample,
    horizon: c + ';' + now + ';9007199254740993123',
    bookmark: c - 1 + ';' + now + ';9007199254740993123',
  };
  const p = verifyChatPosition(marked, marked, now)!;
  expect(p?.marked).toBe(c);
  expect([a, b, c].map((t) => readAtPosition(p, String(t), t))).toEqual([true, true, false]);
  const cleared = { ...marked, read: true, bookmark: '0;' + now + ';9007199254740993123' };
  expect(verifyChatPosition(cleared, cleared, now)?.through).toBe(c);
  for (const bookmark of [c - 2 + ';' + now + ';1', c + ';' + now + ';2', c - 1 + ';' + now + ';123']) {
    const unknown = { ...marked, bookmark };
    expect(verifyChatPosition(unknown, unknown, now)).toBeNull();
  }
});
it('includes the boundary, accepts an exact read and ignores an unverified reminder', () => {
  const p = verifyChatPosition(sample, sample, now)!;
  expect([a, b, c].map((t) => readAtPosition(p, String(t), t))).toEqual([true, true, false]);
  expect(readAtPosition(p, String(c), c - 1)).toBeUndefined();
  expect(readAtPosition(p, String(now), now)).toBeUndefined();
  const done = { ...sample, read: true, horizon: c + ';' + now + ';0' };
  expect(readAtPosition(verifyChatPosition(done, done, now)!, String(c), c)).toBe(true);
  expect(verifyChatPosition(done, { ...done, read: false }, now)).toBeNull();
});
it('rejects drift, conflicts and unverifiable shapes', () => {
  for (const change of [
    { at: b },
    { read: true },
    { bookmark: '0;0;0' },
    { kind: 'Topic' },
    { horizon: '0;0;0' },
    { horizon: b + ';1' },
    { horizon: b + ';1;NaN' },
    { horizon: now + 1 + ';0;1' },
    { read: true, horizon: now + ';1;1' }, // Stable but beyond the verified latest ID.
    { latest: '1e12' },
  ]) {
    const bad = { ...sample, ...change };
    expect(verifyChatPosition(bad, bad, now)).toBeNull();
    expect(verifyChatPosition(sample, bad, now)).toBeNull();
  }
});
