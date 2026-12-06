import type { SourceModule } from '../module.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import { activateGoogleCalendar } from '../../../db/google/googleCalendarAccounts.js';
import { workDomainsFromEnv } from '../../env.js';
import { googleCalendarFailure } from './status.js';
import type { GoogleShared, GoogleSourceBehavior } from './shared.js';

/** Calendar's Content access follows that account's scope row. */
export function createGoogleCalendarSource(shared: GoogleShared): SourceModule {
  const behavior: GoogleSourceBehavior = {
    activate: (db, key) => activateGoogleCalendar(db, key),
    run: (ctx, account, credentials, tokens, signal) =>
      ctx.backfill(
        { kind: 'google-calendar', sourceAccount: account, credentials, tokens, workDomains: workDomainsFromEnv() },
        signal,
      ),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      const failed = googleCalendarFailure(err);
      if (failed.kind === 'revoked') {
        coordinator.credentialRevoked(key, (err as Error | null)?.message ?? String(err));
        return;
      }
      if (failed.kind === 'scope-missing') {
        coordinator.mark('google-calendar', key, null);
        return;
      }
      console.error('[google-calendar] failure:', failed.logCode ?? 'unknown');
      coordinator.mark('google-calendar', key, { state: 'interrupted', message: failed.message });
    },
  };
  shared.register('google-calendar', behavior);
  const contentSummary = (summary: InspectionSummary): InspectionSummary => {
    const rows = shared.accountRows('google-calendar');
    const missing =
      summary.accountId === null
        ? rows.some((row) => row.state === 'scope-missing')
        : rows.find((row) => row.id === summary.accountId)?.state === 'scope-missing';
    return missing ? { ...summary, phase: 'access-not-granted' } : summary;
  };
  return {
    kind: 'google-calendar',
    connect: (options) => shared.connect('google-calendar', options),
    cancel: (accountId) => shared.cancel('google-calendar', accountId),
    resume: () => shared.resume('google-calendar'),
    boot: 'detached',
    runScheduled: (accountId, generation, executionKey) =>
      shared.runScheduledGoogleSource(accountId, generation, 'google-calendar', executionKey),
    retention: shared.linkOnly('google-calendar'),
    contentSummary,
    statusExtras: (facts) => ({ accounts: shared.accountRows('google-calendar', facts) }),
  };
}
