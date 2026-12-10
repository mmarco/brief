/** Bundle the offline seed with SQL text loading before Playwright imports the spec. */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { assertStoppedTestProfile } from './profileOwnership';

interface Targets {
  ownership: string;
  printing: string;
  acknowledgment: string;
  topicChange: string;
}

let runtime: Promise<{ seedSlackPriorityConversations(profileDir: string): Targets }> | undefined;

async function bundledRuntime(): Promise<{ seedSlackPriorityConversations(profileDir: string): Targets }> {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const outfile = join(mkdtempSync(join(cache, 'slack-priority-fixture-')), 'runtime.mjs');
  await build({
    entryPoints: [resolve('e2e/helpers/slackPriorityFixtureRuntime.ts')],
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

export async function seedSlackPriorityConversations(profileDir: string): Promise<Targets> {
  const owned = assertStoppedTestProfile(profileDir);
  runtime ??= bundledRuntime();
  const seed = await runtime;
  assertStoppedTestProfile(owned);
  return seed.seedSlackPriorityConversations(owned);
}
