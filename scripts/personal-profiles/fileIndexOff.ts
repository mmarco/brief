/**
 * The file index and the cloud Ask keys of an app that runs on a personal test profile (a run clone of the fixture, the
 * agents' seed, the live profile).
 *
 * The file index of images and PDF pages (migration 129) starts by itself. With no stored policy, the app writes its
 * default policy (src/main/fileIndex/defaults.ts `policyForVendor`): the active Ask backend as vendor and a request
 * allowance. Then it can send each eligible image and PDF page to that cloud vendor. On the fixture that spends the
 * contributor's allowance on generated filler files; on the live profile it sends the contributor's real files a
 * second time. So the routine stores the app's own "off" choices in `file_index_config` before an app starts:
 * - `paused: true`: the app's Pause. The file runtime does no page work while it is set (runtime.ts `tick`).
 * - `vendor: null`: the app's local-only choice. A later Resume in the app still sends no page to a cloud vendor, and
 *   `policyForVendor` keeps a stored local-only policy as it is.
 *
 * This module uses better-sqlite3 only (no Vite raw SQL import), so the Playwright helpers can load it. The tests read
 * the stored policy back with the app's own reader (src/db/fileIndex/queue.ts `config`) and `policyForVendor`.
 */
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FilePolicy } from '../../src/shared/web/fileIndex';

/** The file index policy of every personal profile: paused and local-only. */
export const FILE_INDEX_OFF_POLICY: Readonly<FilePolicy> = {
  excluded: [],
  paused: true,
  vendor: null,
  model: '',
  allowance: null,
};

/**
 * The environment of an app on a personal profile: each cloud Ask key name (src/llm/askRoute.ts `ASK_KEY_ENV_NAMES`)
 * set to an empty value, which the app reads as no key. An empty value also stops the `.env` file of a build with
 * development switches: `process.loadEnvFile` sets only names that the environment does not have. A spec that needs a
 * cloud key gives it in its own launch environment, which comes after this one.
 */
export const NO_CLOUD_ASK_KEYS: Readonly<Record<string, string>> = {
  ANTHROPIC_API_KEY: '',
  LLMAPI_API_KEY: '',
  OPENROUTER_API_KEY: '',
  OPENAI_API_KEY: '',
};

/** A stop: the profile database has no `file_index_config`, so the policy cannot be stored before the app starts. */
export class FileIndexOffRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileIndexOffRefusal';
  }
}

/**
 * Stores the off policy in an open profile database. The stored vision recipe and import windows stay; the app keeps
 * the stored policy when it changes the recipe (runtime.ts `init`).
 */
export function writeFileIndexOff(db: Database.Database): void {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_index_config'").get())
    throw new FileIndexOffRefusal(
      'The profile database has no file_index_config table: it is older than this build. ' +
        'Run npm run test:personal:setup to build it again.',
    );
  db.prepare(
    `INSERT INTO file_index_config(singleton,policy,windows,recipe) VALUES(1,@policy,'{}','')
      ON CONFLICT(singleton) DO UPDATE SET policy=excluded.policy`,
  ).run({ policy: JSON.stringify(FILE_INDEX_OFF_POLICY) });
}

/** Stores the off policy in `<profileDir>/brief.db`. A profile without a database is left as it is. */
export function turnFileIndexOff(profileDir: string): boolean {
  const path = join(profileDir, 'brief.db');
  if (!existsSync(path)) return false;
  const db = new Database(path, { fileMustExist: true });
  try {
    writeFileIndexOff(db);
  } finally {
    db.close();
  }
  return true;
}
