/** Resume only a retained, explicitly owned Google QA profile after a human checkpoint expires. */
import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { launchServices } from './helpers/launchServices';
import { setSourceEnabled } from '../src/db/source/sourceAccounts';
import {
  contactGroupObservation,
  gmailMuteObservation,
  observationMatches,
  observeSourceChanges,
  sourceChangeEvidence,
} from './helpers/sourceChangeObservation';

test('retained owned Google profile observes attention preference changes and restoration', async () => {
  const configured = process.env.BRIEF_SOURCE_RESUME_PROFILE;
  test.skip(!configured, 'requires an explicitly retained owned QA profile');
  test.setTimeout(65 * 60_000);
  const profile = realpathSync(configured!);
  expect(lstatSync(configured!).isSymbolicLink()).toBe(false);
  expect(dirname(profile)).toBe(realpathSync(tmpdir()));
  expect(basename(profile)).toMatch(/^brief-qa-gcontacts-[A-Za-z0-9]+$/);
  expect(readFileSync(join(profile, '.brief-attention-qa-owned'), 'utf8')).toBe('improve-attention-rules\n');
  expect(process.env.BRIEF_SOURCE_OBSERVATION_DIR).toBeTruthy();
  const source = process.env.BRIEF_SOURCE_RESUME_SOURCE ?? 'google-contacts';
  expect(['google-contacts', 'gmail']).toContain(source);
  const profileArgs = [profile, profile.replace(/^\/private(?=\/var\/)/, '')].map((path) => `--user-data-dir=${path}`);
  const active = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' })
    .split('\n')
    .some((command) => command.split(/\s+/).some((arg) => profileArgs.includes(arg)));
  expect(active, 'retained profile must be closed before writable QA setup').toBe(false);
  const file = join(profile, 'brief.db');
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    if (!existsSync(path)) continue;
    expect(lstatSync(path).isFile()).toBe(true);
    expect(lstatSync(path).isSymbolicLink()).toBe(false);
    expect(dirname(realpathSync(path))).toBe(profile);
  }
  const db = new Database(file, { readonly: true });
  const accounts = db.prepare('SELECT id FROM source_accounts WHERE source=? ORDER BY id').all(source) as Array<{
    id: string;
  }>;
  db.close();
  expect(accounts, 'resume requires exactly one retained account for this source').toHaveLength(1);
  const account = accounts[0]!;
  // All Google sources share one sync lane. Pause unrelated acquisition in this
  // owned profile before boot, retaining their records and the shared credential.
  // Disconnecting Gmail would release that credential, so use the existing local
  // connection owner instead. No provider preferences are changed.
  const setup = new Database(file);
  try {
    const google = setup
      .prepare(
        "SELECT a.id,a.source,c.enabled FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.source IN ('gmail','google-calendar','google-contacts','google-drive')",
      )
      .all() as Array<{ id: string; source: string; enabled: number }>;
    for (const row of google) {
      const enabled = row.id === account.id;
      if (Boolean(row.enabled) !== enabled) setSourceEnabled(setup, row.id, enabled);
    }
  } finally {
    setup.close();
  }
  const read = () =>
    source === 'google-contacts'
      ? contactGroupObservation(file, account.id, true)
      : gmailMuteObservation(file, account.id);
  // Capture stored facts before boot can schedule another acquisition. No credential or identity is logged.
  let baseline = read();
  const observationDir = process.env.BRIEF_SOURCE_OBSERVATION_DIR!;
  mkdirSync(observationDir, { recursive: true, mode: 0o700 });
  const baselineFile = join(observationDir, 'baseline.json');
  if (existsSync(baselineFile)) {
    expect(lstatSync(baselineFile).isFile() && !lstatSync(baselineFile).isSymbolicLink()).toBe(true);
    const saved = JSON.parse(readFileSync(baselineFile, 'utf8')) as {
      source: string;
      accountId: string;
      profile: string;
      signatures: Record<string, string>;
    };
    expect(
      Boolean(saved && saved.source === source && saved.accountId === account.id && saved.profile === profile),
      'saved baseline belongs to this source and owned profile',
    ).toBe(true);
    expect(
      Boolean(
        saved.signatures &&
        Object.keys(saved.signatures).sort().join(',') === Object.keys(baseline).sort().join(',') &&
        Object.values(saved.signatures).every((value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)),
      ),
      'saved baseline has the expected source signatures',
    ).toBe(true);
    baseline = saved.signatures;
  } else {
    writeFileSync(baselineFile, JSON.stringify({ source, accountId: account.id, profile, signatures: baseline }), {
      mode: 0o600,
      flag: 'wx',
    });
  }
  let firstRead = true;
  let phase: 'changed' | 'restored' = 'changed';
  await observeSourceChanges(
    () => {
      if (!firstRead) return read();
      firstRead = false;
      return baseline;
    },
    async () => {
      const app = await launchServices(profile, {});
      try {
        const page = await app.firstWindow();
        await page.waitForFunction(() => Boolean(window.brief));
        await expect
          .poll(() => observationMatches(sourceChangeEvidence(file, source, account.id), baseline, phase), {
            timeout: 15 * 60_000,
            intervals: [1000],
          })
          .toBe(true);
      } finally {
        await app.close();
      }
      phase = 'restored';
    },
  );
  console.log('[qa-attention-resume] owned profile preserved');
});
