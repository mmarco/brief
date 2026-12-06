/**
 * complete-uat-ws10-navigation-recovery task 3.3: the owned profile builder
 * behind computer UAT rows F04-b to F04-i. Each kind leaves the facts its row
 * needs, and the builder writes only into a new, empty, non-default directory.
 */
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MB, inspect } from '../e2e/helpers/profileBuilders';
import { buildOwnedProfile, parseOwnedProfileArgs } from '../scripts/uat/owned-profile';

const roots: string[] = [];
function freshOut(): string {
  const root = mkdtempSync(join(tmpdir(), 'brief-owned-profile-test-'));
  roots.push(root);
  return join(root, 'profile');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('owned profile builder', () => {
  it('newer: a 9999 stamp', () => {
    const out = freshOut();
    buildOwnedProfile({ kind: 'newer', out, mb: 1 });
    const db = new Database(join(out, 'brief.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual({ v: 9999 });
    } finally {
      db.close();
    }
  });

  it('legacy-reclaimable: auto_vacuum 0 and free pages at or above the requested MB', { timeout: 60_000 }, () => {
    const out = freshOut();
    buildOwnedProfile({ kind: 'legacy-reclaimable', out, mb: 12 });
    const facts = inspect(out);
    expect(facts).toMatchObject({ mode: 0, chat: 1, integrity: 'ok' });
    expect(facts.freeBytes).toBeGreaterThanOrEqual(12 * MB);
    expect(existsSync(join(out, 'storage-maintenance.json'))).toBe(false);
  });

  it('incremental-free: auto_vacuum 2 and free pages above 32 MB', { timeout: 60_000 }, () => {
    const out = freshOut();
    buildOwnedProfile({ kind: 'incremental-free', out, mb: 40 });
    const facts = inspect(out);
    expect(facts).toMatchObject({ mode: 2, chat: 1, integrity: 'ok' });
    expect(facts.freeBytes).toBeGreaterThan(32 * MB);
    expect(() => buildOwnedProfile({ kind: 'incremental-free', out: freshOut(), mb: 32 })).toThrow(/more than 32/);
  });

  it('recent-failure: storage-maintenance.json remembers a failure from now', { timeout: 60_000 }, () => {
    const out = freshOut();
    buildOwnedProfile({ kind: 'recent-failure', out, mb: 4, now: 1_800_000_000_000 });
    expect(JSON.parse(readFileSync(join(out, 'storage-maintenance.json'), 'utf8'))).toEqual({
      failedAt: 1_800_000_000_000,
      outcome: 'failed',
    });
    // A failure is remembered only for a profile the launch compaction would otherwise rewrite.
    expect(inspect(out).mode).toBe(0);
  });

  it('refuses a non-empty or default-profile path', () => {
    const occupied = freshOut();
    mkdirSync(occupied);
    writeFileSync(join(occupied, 'something'), 'x');
    expect(() => buildOwnedProfile({ kind: 'newer', out: occupied, mb: 1 })).toThrow(/empty/);
    expect(readdirSync(occupied)).toEqual(['something']);

    const support = join(homedir(), 'Library', 'Application Support');
    for (const path of [
      join(support, 'Brief-Dev'),
      join(support, 'Brief'),
      join(support, 'Brief', 'nested'),
      `${join(support, 'Brief-Dev')}/`,
    ]) {
      expect(() => buildOwnedProfile({ kind: 'newer', out: path, mb: 1 }), path).toThrow(/default profile/);
    }
  });

  it('parses the CLI flags', () => {
    expect(parseOwnedProfileArgs(['--kind', 'legacy-reclaimable', '--out', '/tmp/x', '--mb', '300'])).toEqual({
      kind: 'legacy-reclaimable',
      out: '/tmp/x',
      mb: 300,
      liveMb: 1,
    });
    expect(parseOwnedProfileArgs(['--kind', 'newer', '--out', '/tmp/y'])).toMatchObject({ kind: 'newer', mb: 64 });
    expect(() => parseOwnedProfileArgs(['--kind', 'nope', '--out', '/tmp/x'])).toThrow(/--kind/);
    expect(() => parseOwnedProfileArgs(['--kind', 'newer'])).toThrow(/--out/);
    expect(() => parseOwnedProfileArgs(['--kind', 'newer', '--out', '/tmp/x', '--mb', '0'])).toThrow(/--mb/);
  });
});
