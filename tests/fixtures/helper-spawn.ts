/** Test transport adapters; actual providers never import this module. */
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { spawnOwned } from '../../src/shared/node/ownedProcess';
import { defaultSpawn, type GogSpawnFn } from '../../src/connectors/gmail/gog-process';
const require = createRequire(import.meta.url);
const { createFixtureSpawn, planFixtureLaunch } = require(resolve('tests/fixtures/helper-launch.cjs'));
export const wacliFixtureOptions =
  process.platform === 'win32' ? { spawnFn: createFixtureSpawn({ kind: 'wacli', spawn: spawnOwned }) } : {};
export const slacrawlFixtureOptions =
  process.platform === 'win32' ? { spawnFn: createFixtureSpawn({ kind: 'slacrawl', spawn: spawnOwned }) } : {};
export const gogFixtureSpawn: GogSpawnFn = (args, env, signal, stdin) => {
  const plan = planFixtureLaunch({ kind: 'gog', args, env });
  return defaultSpawn(plan.file)(plan.args, plan.env, signal, stdin);
};
