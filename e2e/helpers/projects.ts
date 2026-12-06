/**
 * Which e2e specs run one at a time (run-e2e-in-parallel, design D2).
 *
 * The `real` project holds specs that read real stores or accounts or share
 * something outside the machine: the LLM API's per-account request limit,
 * Google consent, a person scanning a WhatsApp code, the llama-server, the
 * Manuscript evidence folder. They run one at a time, beside the parallel
 * `gate` project. Every other spec has its own profile and fixtures.
 *
 * No `@playwright/test` import: `tests/e2eProjects.test.ts` reads this under
 * Vitest, where Playwright's `test` would collide.
 */
import { REAL_SPEC, REFERENCE_SPEC } from '../../scripts/e2e-execution.mjs';
export { REAL_SPEC, REFERENCE_SPEC };

/**
 * The project a spec file (a path or a bare name) runs in. `references` is opt-in: it exists only while
 * BRIEF_REFERENCE_CAPTURE=1, so no gate runs its specs.
 */
export function e2eProject(file: string): 'gate' | 'real' | 'references' {
  if (REFERENCE_SPEC.test(file)) return 'references';
  return REAL_SPEC.test(file) ? 'real' : 'gate';
}
