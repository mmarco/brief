import { expect, it } from 'vitest';
import { buildShardPlan, filesFromPlaywrightList } from '../scripts/e2e-shard-plan.mjs';

const listed = {
  suites: [
    { file: 'e2e/a.spec.ts', suites: [], specs: [{ tests: [{ projectName: 'gate' }] }] },
    { file: 'e2e/b.spec.ts', suites: [], specs: [{ tests: [{ projectName: 'gate' }] }] },
    { file: 'e2e/c.spec.ts', suites: [], specs: [{ tests: [{ projectName: 'gate' }] }] },
    { file: 'e2e/d.spec.ts', suites: [], specs: [{ tests: [{ projectName: 'gate' }] }] },
  ],
};

it('extracts active gate files from Playwright listing, deduplicating cases', () => {
  const inventory = filesFromPlaywrightList({
    suites: [
      { file: 'e2e/a.spec.ts', specs: [{ tests: [{ projectName: 'gate' }, { projectName: 'gate' }] }] },
      { file: 'e2e/real.spec.ts', specs: [{ tests: [{ projectName: 'real' }] }] },
    ],
  });
  expect(inventory).toEqual(['e2e/a.spec.ts']);
});

it('normalizes Playwright file names relative to its e2e root', () => {
  expect(
    filesFromPlaywrightList({
      suites: [{ file: 'windows-runtime.spec.ts', specs: [{ tests: [{ projectName: 'gate' }] }] }],
    }),
  ).toEqual(['e2e/windows-runtime.spec.ts']);
});

it('balances whole files by longest-first and assigns the exact inventory once', () => {
  const plan = buildShardPlan(filesFromPlaywrightList(listed), 2, {
    'e2e/a.spec.ts': 9,
    'e2e/b.spec.ts': 7,
    'e2e/c.spec.ts': 5,
    'e2e/d.spec.ts': 3,
  });
  expect(plan.assignments).toEqual([
    ['e2e/a.spec.ts', 'e2e/d.spec.ts'],
    ['e2e/b.spec.ts', 'e2e/c.spec.ts'],
  ]);
  expect(plan.inventory).toEqual(['e2e/a.spec.ts', 'e2e/b.spec.ts', 'e2e/c.spec.ts', 'e2e/d.spec.ts']);
  expect(plan.loads).toEqual([12, 12]);
});

it('breaks equal-duration ties by codepoint order on every runner', () => {
  const plan = buildShardPlan(['e2e/a.spec.ts', 'e2e/B.spec.ts'], 2);
  expect(plan.assignments).toEqual([['e2e/B.spec.ts'], ['e2e/a.spec.ts']]);
});

it('uses neutral fallback for new files and rejects malformed inventory or weights', () => {
  expect(buildShardPlan(['e2e/new.spec.ts'], 1, {}).loads).toEqual([1]);
  expect(
    buildShardPlan(['e2e/new.spec.ts', 'e2e/known.spec.ts'], 2, {
      'e2e/known.spec.ts': 8,
    }).loads,
  ).toEqual([8, 8]);
  expect(() => buildShardPlan(['e2e/a.spec.ts', 'e2e/a.spec.ts'], 2, {})).toThrow(/duplicate/i);
  expect(() => buildShardPlan(['../escape.spec.ts'], 1, {})).toThrow(/file/i);
  expect(() => buildShardPlan(['e2e/a.spec.ts'], 0, {})).toThrow(/count/i);
  expect(() => buildShardPlan(['e2e/a.spec.ts'], 1, { 'e2e/a.spec.ts': -2 })).toThrow(/weight/i);
  expect(() => filesFromPlaywrightList({ suites: [] })).toThrow(/gate|empty/i);
});
