/** Offline test data only. Public entry validates ownership before any database import or write. */
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { assertOwnedTestProfile, assertStoppedTestProfile } from './profileOwnership';
import type { ImsgFixtureScenario } from '../../src/connectors/imessage/fixture-core.mjs';
type Options = {
  imessage?: boolean;
  imessageScenario?: ImsgFixtureScenario;
  contacts?: boolean;
  nameMatches?: boolean;
  appleMail?: boolean;
  afterAppleUpgrade?: boolean;
  upcomingContactEvents?: boolean;
  eventTitles?: string[];
  eventSeriesIds?: (string | null)[];
  savedChats?: { question: string; timestamp: number }[];
  now?: number;
  attachmentsRoot?: string;
};
let runtime:
  | Promise<{
      seedRetainedAppleFixtures(profile: string, options: Options): Promise<void>;
      appendRetainedMessageFixture(profile: string, options: Options): Promise<void>;
    }>
  | undefined;
async function bundledRuntime() {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const outfile = join(mkdtempSync(join(cache, 'retained-apple-fixture-')), 'runtime.mjs');
  await build({
    entryPoints: [resolve('e2e/helpers/retainedAppleFixtureRuntime.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    loader: { '.sql': 'text' },
    banner: {
      js: "import { createRequire as fixtureCreateRequire } from 'node:module'; const require = fixtureCreateRequire(import.meta.url);",
    },
  });
  return import(pathToFileURL(outfile).href);
}
export async function seedRetainedAppleFixtures(profileDir: string, options: Options): Promise<void> {
  const profile = assertOwnedTestProfile(profileDir);
  if (existsSync(join(profile, 'brief.db'))) throw Error('retained-fixture-already-seeded');
  runtime ??= bundledRuntime();
  const seed = await runtime;
  assertOwnedTestProfile(profile);
  await seed.seedRetainedAppleFixtures(profile, options);
}

/** Append the existing offline later-arrival corpus only while this owned profile is stopped. */
export async function appendRetainedMessageFixture(profileDir: string, options: Options): Promise<void> {
  const profile = assertStoppedTestProfile(profileDir);
  if (!existsSync(join(profile, 'brief.db'))) throw Error('retained-fixture-requires-seeded-profile');
  runtime ??= bundledRuntime();
  const seed = await runtime;
  assertStoppedTestProfile(profile);
  await seed.appendRetainedMessageFixture(profile, options);
}
