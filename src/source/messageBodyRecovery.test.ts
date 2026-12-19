import { expect, it } from 'vitest';
import { bodyDecision } from './messageBodyRecovery';

// Value: protects=stored evidence; fails_when=missing or stale text wins; why_new=cross-source policy; seam=pure
it('requires evidence of an edit or lossless correction and never resurrects stale data', () => {
  expect(bodyDecision(undefined, '', 'newer', 'incomplete')).toBe('defer');
  expect(bodyDecision('ok', '', 'newer', 'incomplete')).toBe('defer');
  expect(bodyDecision('ok', '', 'newer', 'empty')).toBe('accept');
  expect(bodyDecision('ok', 'x', 'newer', 'complete')).toBe('accept');
  expect(bodyDecision('ok', 'longer', 'same', 'complete')).toBe('defer');
  expect(bodyDecision('ok', 'ok😀', 'same', 'complete', 'ok')).toBe('accept');
  expect(bodyDecision('ok', 'ok', 'same', 'complete')).toBe('unchanged');
  expect(bodyDecision('ok', 'ok', 'stale', 'complete')).toBe('reject');
  expect(bodyDecision('ok', '', 'same', 'deleted')).toBe('accept');
  expect(bodyDecision('', 'old', 'deleted', 'complete')).toBe('reject');
});
