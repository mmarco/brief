import { defineConfig } from '@playwright/test';
import base from './playwright.config';
import { REAL_SPEC, REFERENCE_SPEC } from './e2e/helpers/projects';
import { ISOLATED_DELIVERY_SPEC } from './e2e/helpers/executionLanes';

/** Opt-in phases never overlap delivery apps with foreground or real-account acceptance. */
export default defineConfig({
  ...base,
  workers: 2,
  fullyParallel: false,
  projects: [
    { name: 'isolated-delivery', testMatch: ISOLATED_DELIVERY_SPEC, workers: 2 },
    {
      name: 'gate',
      testIgnore: [REAL_SPEC, ISOLATED_DELIVERY_SPEC, REFERENCE_SPEC],
      workers: 1,
      dependencies: ['isolated-delivery'],
    },
    { name: 'real', testMatch: REAL_SPEC, workers: 1, dependencies: ['gate'] },
  ],
});
