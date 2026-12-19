/**
 * The file index "off" policy and the empty cloud Ask keys of an app on a personal test profile
 * (scripts/personal-profiles/fileIndexOff.ts). The stored policy is read back with the app's own reader
 * (src/db/fileIndex/queue.ts `config`) and the runtime's policy step (src/main/fileIndex/defaults.ts `policyForVendor`).
 */
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { open, type Db } from '../../src/db/index';
import { config, configure } from '../../src/db/fileIndex/queue';
import { expectFileIndexOff } from './fileIndexPolicy';
import { policyForVendor } from '../../src/main/fileIndex/defaults';
import { ASK_KEY_ENV_NAMES, askBackendKeyPresent } from '../../src/llm/askRoute';
import { KEYED_ASK_BACKEND_IDS } from '../../src/shared/web/askBackends';
import { FileIndexOffRefusal, NO_CLOUD_ASK_KEYS, turnFileIndexOff } from '../../scripts/personal-profiles/fileIndexOff';

let root = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-file-index-off-')));
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

let profiles = 0;
function profile(fill?: (db: Db) => void): string {
  const dir = join(root, `profile-${++profiles}`);
  mkdirSync(dir);
  const db = open(join(dir, 'brief.db'));
  fill?.(db);
  db.close();
  return dir;
}

describe('turnFileIndexOff', () => {
  it('stores a paused, local-only policy that the app reads as off for every Ask backend', () => {
    const dir = profile();
    expect(turnFileIndexOff(dir)).toBe(true);
    expectFileIndexOff(join(dir, 'brief.db'));
  });

  it('replaces the default cloud policy and keeps the stored vision recipe', () => {
    const dir = profile((db) =>
      configure(db, policyForVendor(undefined, { backend: 'anthropic', model: '' }), {}, 'recipe-1'),
    );
    turnFileIndexOff(dir);
    expectFileIndexOff(join(dir, 'brief.db'));
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(config(db as unknown as Db)?.recipe).toBe('recipe-1');
    db.close();
  });

  it('leaves a profile without a database as it is, and refuses a database older than the file index', () => {
    const empty = join(root, 'empty');
    mkdirSync(empty);
    expect(turnFileIndexOff(empty)).toBe(false);
    const old = join(root, 'old');
    mkdirSync(old);
    new Database(join(old, 'brief.db')).exec('CREATE TABLE schema_migrations(version INTEGER)').close();
    expect(() => turnFileIndexOff(old)).toThrow(FileIndexOffRefusal);
  });
});

describe('NO_CLOUD_ASK_KEYS', () => {
  it('names every cloud Ask key, and the app reads each as absent', () => {
    expect(Object.keys(NO_CLOUD_ASK_KEYS).sort()).toEqual(Object.values(ASK_KEY_ENV_NAMES).sort());
    const shell = Object.fromEntries(Object.values(ASK_KEY_ENV_NAMES).map((name) => [name, 'sk-test-value']));
    for (const backend of KEYED_ASK_BACKEND_IDS)
      expect(askBackendKeyPresent(backend, { ...shell, ...NO_CLOUD_ASK_KEYS }), backend).toBe(false);
  });
});
