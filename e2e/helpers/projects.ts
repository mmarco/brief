/**
 * Which e2e specs run one at a time (run-e2e-in-parallel, design D2).
 *
 * The `real` project holds specs that read real stores or accounts or share
 * something outside the machine: the LLM API's per-account request limit,
 * Google consent, a person scanning a WhatsApp code, the user's Ollama, the
 * Manuscript evidence folder. They run one at a time, beside the parallel
 * `gate` project. Every other spec has its own profile and fixtures.
 *
 * No `@playwright/test` import: `tests/e2eProjects.test.ts` reads this under
 * Vitest, where Playwright's `test` would collide.
 */
import { LIVE_SPEC, PERSONAL_SPEC, REAL_SPEC, REFERENCE_SPEC } from '../../scripts/e2e-execution.mjs';
export { LIVE_SPEC, PERSONAL_SPEC, REAL_SPEC, REFERENCE_SPEC };

/** The specs that the `gate` project of each config ignores. */
export const GATE_IGNORE: readonly RegExp[] = [REAL_SPEC, REFERENCE_SPEC, PERSONAL_SPEC, LIVE_SPEC];

/**
 * The project a spec file (a path or a bare name) runs in. `references`, `personal` and `live` are opt-in: each
 * exists only while its switch is 1, so no gate runs their specs.
 */
export function e2eProject(file: string): 'gate' | 'real' | 'references' | 'personal' | 'live' {
  if (REFERENCE_SPEC.test(file)) return 'references';
  if (PERSONAL_SPEC.test(file)) return 'personal';
  if (LIVE_SPEC.test(file)) return 'live';
  return REAL_SPEC.test(file) ? 'real' : 'gate';
}

export interface OptInProject {
  name: 'references' | 'personal' | 'live';
  testMatch: RegExp;
  workers: number;
  retries?: number;
  /** Playwright's failure artifacts (screenshots, traces, error context) of the project. */
  outputDir?: string;
}

/**
 * The opt-in projects of the serial config, each only while its switch is 1:
 * - `references` (BRIEF_REFERENCE_CAPTURE, compact-inbox-density-and-controls D11): screenshots for manual scoring.
 * - `personal` (BRIEF_PERSONAL_TESTS, add-personal-test-profiles D10): specs on a clone of the personal fixture.
 * - `live` (BRIEF_LIVE_TESTS, add-personal-test-profiles D11): sends on the live profile, one worker and no retry.
 *
 * The failure artifacts of `personal` and `live` show the personal data, so they go to `personalOutput()` (the
 * owned root's test output folder, e2e/helpers/personalProfiles.ts `personalTestOutput`) and never to the synced
 * checkout. The function is called only while one of these projects exists.
 */
export function optInProjects(env: Record<string, string | undefined>, personalOutput?: () => string): OptInProject[] {
  const personal = env.BRIEF_PERSONAL_TESTS === '1';
  const live = env.BRIEF_LIVE_TESTS === '1';
  const outputDir = (personal || live) && personalOutput ? personalOutput() : undefined;
  const output = outputDir ? { outputDir } : {};
  return [
    ...(env.BRIEF_REFERENCE_CAPTURE === '1'
      ? [{ name: 'references' as const, testMatch: REFERENCE_SPEC, workers: 1 }]
      : []),
    ...(personal ? [{ name: 'personal' as const, testMatch: PERSONAL_SPEC, workers: 1, ...output }] : []),
    ...(live ? [{ name: 'live' as const, testMatch: LIVE_SPEC, workers: 1, retries: 0, ...output }] : []),
  ];
}
