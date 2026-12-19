import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openAt } from '../testing/openAt';
import { open, ProfileTooNewError, LATEST_SCHEMA_VERSION } from '../index';
import { config, usage, reserveAnalysis } from './queue';

it('upgrades version 128 without approval, retains reservations and refuses a future profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-file-upgrade-'));
  const path = join(root, 'isolated.sqlite');
  try {
    openAt(path, 128).close();
    const applied: number[] = [];
    const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
    const now = new Date(2026, 11, 1);
    try {
      expect(applied[0]).toBe(129);
      expect(config(db)).toBeNull();
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(reserveAnalysis(db, null, now)).toBe(true);
      const peer = open(path);
      try {
        expect(reserveAnalysis(peer, 1, now)).toBe(false);
      } finally {
        peer.close();
      }
    } finally {
      db.close();
    }
    const next = open(path);
    try {
      expect(usage(next, now)).toBe(1);
      next
        .prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)')
        .run(LATEST_SCHEMA_VERSION + 1, now.getTime());
    } finally {
      next.close();
    }
    expect(() => open(path)).toThrow(ProfileTooNewError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
