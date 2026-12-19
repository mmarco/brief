/**
 * The refusals of the live test send guard (add-personal-test-profiles design D12, src/main/liveTestGuard.ts), and
 * the sentence that a composer shows for each. The send owners return the code through their own failure paths.
 */
export const LIVE_TEST_REFUSALS = [
  'live-test-recipient-refused',
  'live-test-send-limit',
  'live-test-allowlist-invalid',
] as const;
export type LiveTestRefusal = (typeof LIVE_TEST_REFUSALS)[number];

export function isLiveTestRefusal(value: unknown): value is LiveTestRefusal {
  return typeof value === 'string' && (LIVE_TEST_REFUSALS as readonly string[]).includes(value);
}

/**
 * The refusal that a failed request carries, or null. An error from main reaches the renderer with its code at the
 * end of the message (`Error invoking remote method '…': Error: live-test-send-limit`).
 */
export function liveTestRefusalIn(cause: unknown): LiveTestRefusal | null {
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  const code = /(?:^|[\s:])(live-test-[a-z-]+)$/.exec(message.trim())?.[1];
  return isLiveTestRefusal(code) ? code : null;
}

/** The composer's sentence for a refusal. It names the reason and says that the text stays. */
export function liveTestRefusalText(code: LiveTestRefusal): string {
  switch (code) {
    case 'live-test-recipient-refused':
      return 'The live test guard refused this send: a recipient is not in the allowlist. Your text stays in Brief.';
    case 'live-test-send-limit':
      return 'The live test guard refused this send: this run reached its send limit. Your text stays in Brief.';
    case 'live-test-allowlist-invalid':
      return 'The live test guard refused this send: the allowlist is missing or invalid. Your text stays in Brief.';
  }
}
