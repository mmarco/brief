/**
 * The rule that turns priority matching on (add-inbox-priorities D2, unify-ai-provider D5): a provider with decision
 * models, a key for that provider saved in Settings, and the switch on. A key only in the environment never turns it
 * on ("A key only in the environment").
 */
import { describe, expect, it } from 'vitest';
import type { AskBackendId } from '../../shared/web/askBackends';
import type { AskKeyStatus } from '../askKeys';
import { priorityMatchingEnabled, type PriorityMatchingEnabled } from './priorityEnabled';

describe('priorityMatchingEnabled', () => {
  it.each<[AskKeyStatus, boolean, PriorityMatchingEnabled]>([
    ['saved', true, 'on'],
    ['saved', false, 'off'],
    ['environment', true, 'no-key'],
    ['missing', true, 'no-key'],
    ['unreadable', true, 'no-key'],
    ['environment', false, 'no-key'],
    ['missing', false, 'no-key'],
  ])('LLM API: key %s with the switch %s is %s', (keyStatus, preference, expected) => {
    expect(priorityMatchingEnabled({ provider: 'llmapi', keyStatus, preference })).toBe(expected);
  });

  it.each<AskBackendId>(['openrouter', 'openai'])('%s follows the same rule with its own key', (provider) => {
    expect(priorityMatchingEnabled({ provider, keyStatus: 'saved', preference: true })).toBe('on');
    expect(priorityMatchingEnabled({ provider, keyStatus: 'saved', preference: false })).toBe('off');
    expect(priorityMatchingEnabled({ provider, keyStatus: 'environment', preference: true })).toBe('no-key');
    expect(priorityMatchingEnabled({ provider, keyStatus: 'missing', preference: false })).toBe('no-key');
  });

  it.each<AskBackendId>(['anthropic', 'llamacpp'])('%s is unavailable whatever the key and the switch', (provider) => {
    for (const keyStatus of ['saved', 'environment', 'missing', 'unreadable', null] as const)
      for (const preference of [true, false])
        expect(priorityMatchingEnabled({ provider, keyStatus, preference })).toBe('unavailable');
  });
});
