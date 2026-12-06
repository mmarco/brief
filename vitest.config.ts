/**
 * Vitest config — unit tests only. Playwright owns e2e/ via playwright.config.ts.
 *
 * Without an explicit `exclude`, Vitest walks the whole repo and tries to run
 * `e2e/*.spec.ts` files, which import from `@playwright/test` and fail to
 * collect under Vitest's runtime.
 *
 * The `*.latency.test.ts` files time real queries against a wall clock,
 * so they fail under full-suite load (personResolution.latency measured
 * 513 ms against its 500 ms bound on 2026-10-09): there they measure the
 * machine's load, not the code. They run only with BRIEF_LATENCY=1, which `npm run
 * test:latency` sets (one file at a time); `npm run probe:hot-reads` stays the
 * real-profile measure.
 */
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { defineConfig } from 'vitest/config';
import packageInfo from './package.json';

const LATENCY_TESTS = '**/*.latency.test.ts';
const latency = process.env.BRIEF_LATENCY === '1';

// macOS hands every shell a TMPDIR under /var, a symlink to /private/var. The source-file, profile-ownership and helper
// checks refuse a path with a linked parent, on purpose, so fixtures made under that alias fail them. Give the tests the
// physical directory, as the Codex environment already does. Windows keeps its own TEMP (its short alias is under test).
const physicalTmp = process.platform === 'win32' ? {} : { TMPDIR: realpathSync(tmpdir()) };

export default defineConfig({
  // Unit tests run with development switches, as they did before the switches became a build-time value
  // (src/main/devSwitches.ts). A test of the off state passes `compiled: false` to the pure functions.
  define: { __BRIEF_APP_VERSION__: JSON.stringify(packageInfo.version), __BRIEF_DEV_SWITCHES__: 'true' },
  test: {
    // Windows cases launch real Electron/Job Object helpers per fork; bound test hosts to avoid startup starvation.
    ...(process.platform === 'win32' ? { maxWorkers: 3, minWorkers: 1 } : {}),
    env: physicalTmp,
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts', 'tools/browser-sandbox/**/*.test.ts'],
    exclude: ['node_modules', 'out', 'dist', 'e2e', ...(latency ? [] : [LATENCY_TESTS])],
  },
});
