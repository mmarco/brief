/**
 * Playwright config — Electron QA tests.
 *
 * Vitest runs unit tests on host Node. Playwright drives the actual
 * Electron app for end-to-end QA. They live in separate directories with
 * separate runners because their `test` APIs collide, not because of
 * native modules: better-sqlite3 13 and the Apple bindings are Node-API,
 * so one build of each loads in both runtimes.
 *
 *   npm test         → Vitest    → src/**.test.ts (excluded here)
 *   npm run test:e2e → Playwright → e2e/**.spec.ts
 *
 * `pretest:e2e` fetches the Electron binary (Electron 42+ no longer does
 * that on install), rebuilds the native modules against Electron's
 * headers, builds, and refreshes Brief-Dev.app.
 */

import { defineConfig } from '@playwright/test';
import { GATE_IGNORE, REAL_SPEC, optInProjects } from './e2e/helpers/projects';
import { personalRootFromEnv, personalTestOutput } from './e2e/helpers/personalProfiles';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

// First-run Setup (self-contained-mac-install D6) opens on a Mac profile with no account and no Setup recorded, which is
// every empty fixture profile. Launches inherit this, so a dev build reads such a profile as Setup skipped and opens as
// before; e2e/setup.spec.ts launches with BRIEF_SETUP_FIXTURE=off to drive Setup itself.
process.env.BRIEF_SETUP_FIXTURE ??= 'skipped';

// Real-profile captures and Playwright's automatic failure artifacts must never
// land in the repository's Dropbox-synced QA report directory.
const privateProfile = process.env.BRIEF_MANUSCRIPT_PROFILE;
const privateEvidence = (() => {
  if (!privateProfile) return null;
  const profile = realpathSync(privateProfile);
  const allowedRoots = [join(homedir(), 'Library', 'Application Support', 'Brief-Validation'), realpathSync(tmpdir())];
  const within = (root: string): boolean => {
    const path = relative(root, profile);
    return path === '' || (!path.startsWith('..') && !isAbsolute(path));
  };
  if (
    !allowedRoots.some(within) ||
    !existsSync(join(profile, 'snapshot-summary.json')) ||
    !existsSync(join(profile, 'brief.db'))
  ) {
    throw new Error('BRIEF_MANUSCRIPT_PROFILE must name an owned snapshot outside synced workspaces');
  }
  const evidence = join(profile, 'evidence');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  if (lstatSync(evidence).isSymbolicLink() || relative(profile, realpathSync(evidence)) !== 'evidence') {
    throw new Error('Manuscript evidence directory must be a private directory inside the owned snapshot');
  }
  return evidence;
})();

// The personal and live projects (add-personal-test-profiles D10 and D11) run on personal data: their failure
// artifacts and the HTML report go to the owned root's test output folder (mode 0700), never to the synced checkout.
// A root that is not ready stops the run here, and the message names npm run test:personal:setup.
let personalEvidence: string | null = null;
const optIn = optInProjects(process.env, () => {
  personalEvidence ??= personalTestOutput(personalRootFromEnv(process.env));
  return join(personalEvidence, 'playwright-output');
});

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  // Records every app the run launches and stops any that a spec left running (e2e/helpers/launchedApps.ts).
  globalSetup: './e2e/helpers/launchLedger.ts',
  // Tests in one file share one app (a beforeAll launch) and some continue
  // from the previous test, so a file's tests run in order on one worker.
  fullyParallel: false,
  retries: 0,
  // Each spec owns its profile. Windows runs files serially for native-window
  // focus and frame-timing acceptance; profile-isolation specs still launch
  // concurrent apps. macOS keeps its measured three-file parallel default.
  // `--workers` remains available for explicit concurrency diagnostics.
  workers: process.platform === 'win32' ? 1 : 3,
  timeout: 60_000,
  projects: [
    { name: 'gate', testIgnore: [...GATE_IGNORE] },
    // Real stores and accounts, and anything shared outside the machine (the
    // LLM API's request limit, Google consent, WhatsApp linking, the
    // Manuscript evidence folder): one at a time, beside `gate`.
    { name: 'real', testMatch: REAL_SPEC, workers: 1 },
    // Opt-in projects (e2e/helpers/projects.ts), each only while its switch is 1. Reference captures
    // (compact-inbox-density-and-controls D11) write screenshots into docs/validation/:
    // `BRIEF_REFERENCE_CAPTURE=1 npx playwright test <spec> --project=references`. Personal specs run on a clone of the
    // personal fixture (`BRIEF_PERSONAL_TESTS=1 ... --project=personal`), and live specs send from the live profile
    // behind the send guard (`BRIEF_LIVE_TESTS=1 ... --project=live`, add-personal-test-profiles D10 and D11).
    ...optIn,
  ],
  reporter: [
    ['list'],
    [
      'html',
      {
        open: 'never',
        outputFolder: privateEvidence
          ? join(privateEvidence, 'playwright-report')
          : personalEvidence
            ? join(personalEvidence, 'playwright-report')
            : '.gstack/qa-reports/playwright-report',
      },
    ],
  ],
  outputDir: privateEvidence ? join(privateEvidence, 'playwright-output') : '.gstack/qa-reports/playwright-output',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
