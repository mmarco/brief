import { expect, it } from 'vitest';
import { policyForVendor, rememberSelection } from './defaults';
import { ASK_BACKEND_IDS } from '../../shared/web/askBackends';
it.each(ASK_BACKEND_IDS)('defaults to automatic indexing for %s without changing the Ask selection', (backend) => {
  const selection = { backend, model: 'saved-vision' };
  const policy = policyForVendor(undefined, selection);
  expect(policy).toMatchObject({ vendor: backend, allowance: 1000, paused: false, excluded: [] });
  expect(policy.model.length).toBeGreaterThan(0);
  expect(selection.model).toBe('saved-vision');
});
it('restores direct files on upgrade without changing pause, local-only or account choices', () => {
  const current = { backend: 'openai' as const, model: '' };
  const previous = {
    ...policyForVendor(undefined, current),
    paused: true,
    vendor: null,
    excluded: ['gmail', 'added'] as ('gmail' | 'added')[],
  };
  const restored = policyForVendor(previous, current);
  expect(restored).toEqual({ ...previous, excluded: ['gmail'] });
  expect(policyForVendor(restored, current)).toBe(restored);
});
it('keeps each provider model and preserves global choices when switching', () => {
  const ai = { backend: 'openai' as const, model: '' };
  const initial = policyForVendor(undefined, ai);
  const changed = rememberSelection(initial, {
    ...initial,
    allowance: 85,
    model: 'gpt-4.1',
    paused: true,
    excluded: ['gmail'],
  });
  const router = policyForVendor(changed, { backend: 'openrouter', model: '' });
  expect(router.model).not.toBe(changed.model);
  expect(policyForVendor(router, ai)).toMatchObject({
    paused: true,
    allowance: 85,
    model: 'gpt-4.1',
    excluded: ['gmail'],
  });
  const local = rememberSelection(router, { ...router, vendor: null, model: '', allowance: null });
  expect(policyForVendor(local, ai)).toMatchObject({ vendor: null, paused: true, allowance: 85 });
});
