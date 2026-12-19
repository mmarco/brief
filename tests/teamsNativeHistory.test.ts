import { expect, it } from 'vitest';
import { runCheck, type CheckSource } from '../scripts/browser-session-check';
import { attachBrowser } from '../src/shared/node/browser-session/attach';
import { createBrowserSession } from '../src/main/browser-session';
import { withKeepNamesHelper } from '../scripts/lib/browserSessionCheck/keepNames';
import { readSignedInIdentity } from '../src/main/browser-session/identity';
import { open } from '../src/db';
import { upsertMicrosoftAccount } from '../src/db/microsoft/microsoftAccounts';
import { TeamsStore } from '../src/db/teams/store';
import { getTeamsImportSettings, setTeamsImportChoice } from '../src/db/teams/teamsImportSettings';
import { connectTeamsAccount } from '../src/db/teams/teamsSourceAccounts';
import { runTeamsBrowserHistory } from '../src/main/workers/teamsBrowserHistory';
const profile = process.env.BRIEF_TEAMS_TEST_PROFILE;
const all = process.env.BRIEF_TEAMS_CATALOG_CHECK === '1';
it.skipIf(!profile || (!all && process.env.BRIEF_TEAMS_SELF_CHECK !== '1'))(
  'ingests verified selected history through the native worker without claiming complete coverage',
  async () => {
    let passed = false;
    const check: CheckSource = async (context) => {
      const launch = await context.launch();
      const session = createBrowserSession({
        userData: context.profile,
        executablePath: launch.executablePath,
        attach: withKeepNamesHelper(attachBrowser),
        ...(launch.extraArgs ? { extraArgs: launch.extraArgs } : {}),
        isUsable: () => true,
      });
      const db = open(':memory:');
      try {
        const origins = session.origins('microsoft');
        const identity = await session.withAccountPage(
          { provider: 'microsoft', accountKey: 'identity-check' },
          (page) => readSignedInIdentity(page, 'microsoft', origins, { compareMicrosoftObject: true }),
          context.signal,
        );
        if (identity.kind !== 'signed-in' || !identity.identity.tenant || !identity.identity.microsoftObjectId)
          throw Error('identity-unavailable');
        const { accountKey, tenant, label: address } = identity.identity;
        upsertMicrosoftAccount(
          db,
          { key: accountKey, address, tenantId: tenant, type: 'work', tenantDomain: null },
          [],
          0,
        );
        db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
        const settings = all
          ? getTeamsImportSettings(db, accountKey)
          : setTeamsImportChoice(db, accountKey, '48:notes', true);
        const { generation } = connectTeamsAccount(db, accountKey);
        const result = await runTeamsBrowserHistory(
          db,
          {
            accountKey,
            address,
            tenant,
            generation,
            ...settings,
            importAll: all,
            browser: { account: { provider: 'microsoft', accountKey }, origins, endpoint: '' },
          },
          context.signal,
          (spec, run, signal) => session.withAccountPage(spec.account, run, signal),
        );
        const store = new TeamsStore(db, accountKey);
        const partial = store.checkpoint('teams-cache')?.startsWith('snapshot:') ?? false;
        const rows = Number(
          db.prepare("SELECT count(*) FROM teams_messages WHERE conversation='48:notes'").pluck().get(),
        );
        const counts = db
          .prepare(
            'SELECT count(*) AS messages,count(parent) AS replies,count(distinct conversation) AS conversations FROM teams_messages WHERE payload IS NOT NULL',
          )
          .get() as { messages: number; replies: number; conversations: number };
        const chosen = getTeamsImportSettings(db, accountKey).selected.length;
        console.log({ counts, chosen, partial, code: result.errorCode });
        passed =
          partial &&
          (all ? counts.conversations > 1 && chosen > 1 : rows > 0 && counts.conversations <= 1) &&
          result.errorCode === 'teams-partial';
        return {
          partial,
          rows,
          complete: result.complete,
          interrupted: result.errorCode === 'teams-history-interrupted',
          incomplete: result.errorCode === 'teams-incomplete-page',
        };
      } finally {
        db.close();
        await session.shutdown();
      }
    };
    const code = await runCheck(['--profile', profile!, '--source', 'teams-identity', '--diagnose'], {
      sources: { 'teams-identity': check },
    });
    expect(code).toBe(0);
    expect(passed).toBe(true);
  },
  240000,
);
