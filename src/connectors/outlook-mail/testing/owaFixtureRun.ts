/**
 * Test helper: 1 Outlook account on the fixture Outlook web app, run through the real driver (`runOutlookMailSource`),
 * the real connector, the browser client and the real ingestion on a database in memory (make-source-imports-resilient
 * D13). Never imported by production (architecture rule).
 */
import { open } from '../../../db';
import { activateOutlookMail } from '../../../db/outlook-mail/outlookMailAccounts';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  type BrowserFixture,
} from '../../../index/testing/browserResilienceHarness';
import type { ResilienceClock, ResilienceSetup } from '../../../index/testing/sourceItemResilience';
import { runOutlookMailSource, type OutlookMailDriverOptions } from '../../../main/outlookMailSourceDriver';
import { MICROSOFT_CONSUMER_TENANT } from '../../../source/accountKeys';
import { createOutlookBrowserClient } from '../browser/client';
import { createOwaWebFixture, type OwaWebFixture } from '../browser/__fixtures__/owaWeb';

/** The address of the fixture's personal corpus. */
export const OWA_FIXTURE_EMAIL = 'fixture-user@outlook.com';
/** The held messages of the personal corpus inside the window: Inbox 2, Sent Items 1, Drafts 1, Archive 1, Clients 1. */
export const OWA_FIXTURE_HELD = 6;
const DAY_MS = 86_400_000;

/**
 * 1 Outlook account on the fixture pages of `browser`. `faults` sets the fixture's faults before the first read. The
 * setup's `expected` names a refused conversation and a refused folder; a caller changes it for its own fault.
 */
export async function owaFixtureSetup(
  browser: BrowserFixture,
  clock: ResilienceClock,
  faults: (fixture: OwaWebFixture) => void = () => {},
  driver: Pick<OutlookMailDriverOptions, 'beforeAccept'> = {},
): Promise<ResilienceSetup & { fixture: OwaWebFixture }> {
  const fixture = createOwaWebFixture({ accounts: () => [{ email: OWA_FIXTURE_EMAIL }], now: clock.now });
  faults(fixture);
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateOutlookMail(
    db,
    `${MICROSOFT_CONSUMER_TENANT}:${OWA_FIXTURE_EMAIL}`,
    OWA_FIXTURE_EMAIL,
    clock.now() - 365 * DAY_MS,
  );
  const signal = new AbortController().signal;
  // The browser account is connected before the first run; a failed run goes through main's failure path.
  const browserAccount = { db, source: 'outlook-mail' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runOutlookMailSource(
            db,
            createOutlookBrowserClient(page, {
              origins: browser.origins('microsoft'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: OWA_FIXTURE_EMAIL,
            }),
            account,
            { address: OWA_FIXTURE_EMAIL, workDomains: [], signal, now: clock.now, step: 'metadata', ...driver },
          ),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    expected: { stored: OWA_FIXTURE_HELD - 1, kind: 'thread', containerKind: 'folder' },
  };
}

/** The set-aside rows of the account, without their times. */
export function setAsideRows(s: ResilienceSetup): Array<{ kind: string; key: string; code: string }> {
  return s.db
    .prepare(
      'SELECT kind, item_key AS key, reason_code AS code FROM source_set_aside_items WHERE account_id=? ORDER BY kind, item_key',
    )
    .all(s.accountId) as Array<{ kind: string; key: string; code: string }>;
}

/** The live records of the account. */
export function liveRecords(s: ResilienceSetup): number {
  return s.db
    .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
    .pluck()
    .get(s.accountId) as number;
}
