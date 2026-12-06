/** Playwright-safe facade; SQL-dependent seeding runs in a closed-profile Vite process. */
export {
  assertOwnedRetentionLab,
  retentionAcceptanceEnv,
  seedOwnedRetentionLab,
} from '../../src/index/testing/retentionAcceptance';
export type { OwnedRetentionLab, Scenario } from '../../src/index/testing/retentionAcceptance';
