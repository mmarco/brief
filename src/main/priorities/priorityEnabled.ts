/**
 * Whether priority matching is on (add-inbox-priorities D2, unify-ai-provider D5), checked in this order:
 *
 *   1. the AI provider serves no decision models (Anthropic, Bonsai)   → unavailable, whatever the key and the switch
 *   2. no key for THAT provider is saved in Settings                    → no-key, whatever the switch
 *   3. the switch `llm.priorityMatching` is off                         → off
 *   4. otherwise                                                        → on
 *
 * A key only in the environment does not count, so a development `.env` never starts a background send on a profile by
 * itself. The key of another provider never counts either.
 */
import { providerHasDecisions } from '../../shared/web/decisionProviders';
import type { AskBackendId } from '../../shared/web/askBackends';
import type { AskKeyStatus } from '../askKeys';

export type PriorityMatchingEnabled = 'on' | 'off' | 'no-key' | 'unavailable';

export function priorityMatchingEnabled(input: {
  provider: AskBackendId;
  /** The key status of `provider`; null for a provider without a key. */
  keyStatus: AskKeyStatus | null;
  preference: boolean;
}): PriorityMatchingEnabled {
  if (!providerHasDecisions(input.provider)) return 'unavailable';
  if (input.keyStatus !== 'saved') return 'no-key';
  return input.preference ? 'on' : 'off';
}
