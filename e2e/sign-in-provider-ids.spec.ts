/**
 * add-personal-test-profiles task 6.2: after the sign-in on a profile, the setup routine stores the provider ids of the
 * Slack `self` entry and of a Slack member entry in the decisions file (design D12). The sign-in is the Slack
 * browser-session fixture (e2e/helpers/slackBrowserFixture.ts) on a temporary test profile; no real account is used.
 */
import { test, expect, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SLACK_ACME,
  chooseSlackConversations,
  connectSlackFixture,
  launchSlackFixture,
  slackAccountId,
} from './helpers/slackBrowserFixture';

test('the sign-in step stores the provider ids of the Slack self and member entries', async () => {
  test.setTimeout(240_000);
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-sign-in-ids-')));
  const profile = join(base, 'profile');
  const decisionsFile = join(base, 'decisions.json');
  let app: ElectronApplication | undefined;
  const sql = <T>(query: string): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all() as T[];
    } finally {
      db.close();
    }
  };
  try {
    const launched = await launchSlackFixture(profile);
    app = launched.app;
    await connectSlackFixture(app, launched.page, profile, SLACK_ACME);
    await chooseSlackConversations(launched.page, slackAccountId(profile, SLACK_ACME), []);
    // The DM's author gets her profile from the import: the member that the allowlist names by address.
    await expect
      .poll(() => sql<{ n: number }>("SELECT count(*) n FROM slack_profiles WHERE user_id='U0002'")[0]?.n, {
        timeout: 120_000,
      })
      .toBe(1);
    await app.close();
    app = undefined;

    writeFileSync(
      decisionsFile,
      JSON.stringify({
        version: 1,
        sourceProfile: join(base, 'source'),
        sampleFraction: 0.1,
        fixtureSourceKinds: ['slack'],
        liveSendSourceKinds: ['slack'],
        allowlist: [
          { role: 'slack-self', sourceKind: 'slack', value: 'self' },
          { role: 'slack-colleague', sourceKind: 'slack', value: 'ana@acme.example' },
        ],
        sendLimit: 5,
      }),
      { mode: 0o600 },
    );
    chmodSync(decisionsFile, 0o600);
    const output = execFileSync(
      process.execPath,
      [
        resolve('node_modules/vite-node/vite-node.mjs'),
        resolve('e2e/helpers/personalSignInRuntime.ts'),
        profile,
        decisionsFile,
      ],
      { windowsHide: true, timeout: 60_000, encoding: 'utf8' },
    );
    const stored = JSON.parse(readFileSync(decisionsFile, 'utf8')) as {
      allowlist: Array<{ role: string; providerId?: string }>;
    };
    expect(Object.fromEntries(stored.allowlist.map((entry) => [entry.role, entry.providerId]))).toEqual({
      'slack-self': SLACK_ACME.user,
      'slack-colleague': 'U0002',
    });
    // The step says roles and outcomes, never an id or an address.
    expect(output).toMatch(/slack-self: resolved/);
    expect(output).not.toMatch(/U000|acme\.example/);
  } finally {
    await app?.close();
    rmSync(base, { recursive: true, force: true });
  }
});
