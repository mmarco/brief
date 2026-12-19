/**
 * A check for the tests of the personal launch paths: the app's file runtime would use a paused, local-only file index
 * policy on the profile, whatever the Ask backend is. It reads the policy with the app's own reader
 * (src/db/fileIndex/queue.ts `config`) and the runtime's policy step (src/main/fileIndex/defaults.ts `policyForVendor`).
 */
import Database from 'better-sqlite3';
import { expect } from 'vitest';
import type { Db } from '../../src/db/index';
import { config } from '../../src/db/fileIndex/queue';
import { policyForVendor } from '../../src/main/fileIndex/defaults';
import { ASK_BACKEND_IDS } from '../../src/shared/web/askBackends';

/** Asserts that the database at `dbPath` stores a policy that the app reads as off. */
export function expectFileIndexOff(dbPath: string): void {
  const db = new Database(dbPath, { readonly: true });
  try {
    const saved = config(db as unknown as Db);
    expect(saved).not.toBeNull();
    for (const backend of ASK_BACKEND_IDS) {
      const policy = policyForVendor(saved!.policy, { backend, model: '' });
      expect(policy.paused, backend).toBe(true);
      expect(policy.vendor, backend).toBeNull();
    }
  } finally {
    db.close();
  }
}
