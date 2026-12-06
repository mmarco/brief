/** Dev-fixture MicrosoftAuthPort (D139). Owned by src/main/devFixtures.ts; never imported by production code. */
import { FIXTURE_PERSONAL, FIXTURE_WORK } from '../../../connectors/outlook-mail/test-fixtures';
import { MicrosoftAuthError, type MicrosoftAuthPort, type MicrosoftTokenResult } from '../authPort';
import type { OutlookFixtureMode } from '../../../shared/web/microsoft';

export type { OutlookFixtureMode };
type FixtureAccount = typeof FIXTURE_PERSONAL | typeof FIXTURE_WORK;

const wantsMail = (scopes: readonly string[]): boolean => scopes.some((s) => s.endsWith('/Mail.Read'));
const wantsWrite = (scopes: readonly string[]): boolean =>
  scopes.some((s) => /\/(Mail\.ReadWrite|Mail\.Send)$/.test(s));

/**
 * `default` grants the hinted fixture account (without a hint: the personal one first, then the work one).
 * `admin-approval` refuses the work account's Mail.Read as its tenant would (AADSTS90094, `access_denied`), and every
 * account's write grants (Mail.ReadWrite: star sync and compose) the same way, so e2e can reach Allow star sync's
 * refusal on an account that reads (complete-uat-ws03-chat-threads-stars 5.4).
 * `oauth-pending` never completes until aborted. `blockSignIn` refuses the sign-in basics themselves the same way.
 */
export function fixtureMicrosoftAuth(
  mode: OutlookFixtureMode,
  now: () => number = Date.now,
  options: { blockSignIn?: boolean; blockMailWrite?: boolean } = {},
): MicrosoftAuthPort {
  let adds = 0;
  const result = (who: FixtureAccount, scopes: readonly string[]): MicrosoftTokenResult => ({
    accessToken: `fixture-at:${who.address}`,
    expiresAtMs: now() + 3_600_000,
    tenantId: who.tenantId,
    username: who.address,
    homeAccountId: `${who.address}.${who.tenantId}`,
    scopes: [...scopes],
  });
  const byHint = (hint?: string): FixtureAccount | null =>
    hint === FIXTURE_WORK.address ? FIXTURE_WORK : hint === FIXTURE_PERSONAL.address ? FIXTURE_PERSONAL : null;
  const adminRefusal = (): MicrosoftAuthError => new MicrosoftAuthError('AADSTS90094', null, 'access_denied');
  return {
    interactive: ({ scopes, loginHint, signal }) => {
      if (mode === 'oauth-pending')
        return new Promise((_, reject) => {
          const cancel = (): void => reject(new MicrosoftAuthError('user_cancelled'));
          if (signal.aborted) cancel();
          else signal.addEventListener('abort', cancel, { once: true });
        });
      if (options.blockSignIn && !wantsMail(scopes) && !wantsWrite(scopes)) return Promise.reject(adminRefusal());
      const who = byHint(loginHint) ?? (adds++ === 0 ? FIXTURE_PERSONAL : FIXTURE_WORK);
      if ((options.blockMailWrite || mode === 'admin-approval') && wantsWrite(scopes))
        return Promise.reject(adminRefusal());
      if (mode === 'admin-approval' && who === FIXTURE_WORK && wantsMail(scopes)) return Promise.reject(adminRefusal());
      return Promise.resolve({ result: result(who, scopes), cache: `fixture-cache:${who.address}` });
    },
    silent: async ({ scopes, cache }) => {
      const who = byHint(cache.replace(/^fixture-cache:/, ''));
      if (!who) throw new MicrosoftAuthError('no_tokens_found');
      if ((options.blockMailWrite || mode === 'admin-approval') && wantsWrite(scopes))
        throw new MicrosoftAuthError('AADSTS65001');
      if (mode === 'admin-approval' && who === FIXTURE_WORK && wantsMail(scopes))
        throw new MicrosoftAuthError('AADSTS65001');
      return { result: result(who, scopes), cache };
    },
  };
}
