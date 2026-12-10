import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { markUpgradeStep, upgradeStepDone } from './browserUpgradeSteps';

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

it('records a done step once', () => {
  expect(upgradeStepDone(db, 'google-sign-in-again')).toBe(false);
  markUpgradeStep(db, 'google-sign-in-again', 3);
  markUpgradeStep(db, 'google-sign-in-again', 8);
  expect(upgradeStepDone(db, 'google-sign-in-again')).toBe(true);
  expect(db.prepare('SELECT done_at FROM browser_upgrade_steps').pluck().all()).toEqual([3]);
});
