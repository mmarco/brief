/**
 * Migration 091 (refresh-people-and-suggest-groups, D5–D9) on owned temporary profiles: durable Group suggestion runs,
 * suggestions, evidence/member references, review drafts, receipts and Group presentation preferences. Additive:
 * foreign keys on, no precheck, stamped once. Existing Group levels, member anchors, favorites and personal overrides
 * survive unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, ProfileTooNewError } from './index';
import { openAt } from './testing/openAt';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-people-group-suggestions-091-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const NEW_TABLES = [
  'contact_group_presentation_local',
  'contact_group_presentation_imported',
  'contact_group_suggestion_runs',
  'contact_group_suggestion_run_inputs',
  'contact_group_suggestions',
  'contact_group_suggestion_members',
  'contact_group_suggestion_evidence',
  'contact_group_suggestion_dismissals',
  'contact_group_suggestion_drafts',
  'contact_group_suggestion_draft_members',
  'contact_group_suggestion_receipts',
];

describe('migration 091: people group suggestions', () => {
  it('is additive: no precheck, foreign keys on, stamped once, repeat startup applies nothing', () => {
    const migration = MIGRATIONS.find((m) => m.version === 91);
    expect(migration).toMatchObject({ version: 91, name: '091_people_group_suggestions' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(91);
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=91').get()).toEqual({ n: 1 });
      const tables = db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'contact_group_%'`)
        .all()
        .map((r) => (r as { name: string }).name);
      for (const t of NEW_TABLES) expect(tables).toContain(t);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    } finally {
      db.close();
    }
    const again = open(path);
    try {
      expect(again.prepare('SELECT count(*) n FROM schema_migrations WHERE version=91').get()).toEqual({ n: 1 });
    } finally {
      again.close();
    }
  });

  it('preserves Group levels, member anchors, Contact favorites and personal overrides', () => {
    const old = openAt(path, 90);
    old
      .prepare(
        `INSERT INTO contact_profiles(local_id,origin,created_at,updated_at,attention_override)
      VALUES('L1','edited',1,1,'never')`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO contact_groups(id,name,name_key,rank,level,created_at,updated_at)
      VALUES('G1','Close family','close family',0,'forward',1,1)`,
      )
      .run();
    old.prepare(`INSERT INTO contact_group_members(group_id,local_id,added_at) VALUES('G1','L1',2)`).run();
    old
      .prepare(
        `INSERT INTO chat_favorites(id,target_key,kind,contact_id,created_at) VALUES('F1','contact:C1','contact','C1',3)`,
      )
      .run();
    old.prepare(`UPDATE contact_priority_defaults SET favorites_attention='priorities'`).run();
    old.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT id,name,rank,level FROM contact_groups').all()).toEqual([
        { id: 'G1', name: 'Close family', rank: 0, level: 'forward' },
      ]);
      expect(db.prepare('SELECT group_id,local_id FROM contact_group_members').all()).toEqual([
        { group_id: 'G1', local_id: 'L1' },
      ]);
      expect(db.prepare('SELECT attention_override FROM contact_profiles').get()).toEqual({
        attention_override: 'never',
      });
      expect(db.prepare(`SELECT contact_id FROM chat_favorites WHERE kind='contact'`).all()).toEqual([
        { contact_id: 'C1' },
      ]);
      expect(db.prepare('SELECT favorites_attention FROM contact_priority_defaults').get()).toEqual({
        favorites_attention: 'priorities',
      });
      // A missing presentation row means unpinned and unarchived.
      expect(db.prepare('SELECT count(*) n FROM contact_group_presentation_local').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('cascades local presentation and drafts with their owners and constrains values', () => {
    const db = open(path);
    try {
      db.prepare(
        `INSERT INTO contact_groups(id,name,name_key,rank,level,created_at,updated_at)
        VALUES('G1','Recruiters','recruiters',0,'usual',1,1)`,
      ).run();
      db.prepare(
        `INSERT INTO contact_group_presentation_local(group_id,favorite,archived,updated_at) VALUES('G1',1,1,2)`,
      ).run();
      expect(() =>
        db.prepare(`UPDATE contact_group_presentation_local SET archived=2 WHERE group_id='G1'`).run(),
      ).toThrow(/CHECK/);
      db.prepare(`DELETE FROM contact_groups WHERE id='G1'`).run();
      expect(db.prepare('SELECT count(*) n FROM contact_group_presentation_local').get()).toEqual({ n: 0 });
      expect(() =>
        db
          .prepare(
            `INSERT INTO contact_group_suggestion_runs(id,trigger,state,prompt_hash,prompt_revision,route,
            settings_generation,created_at) VALUES('R1','automatic','exploded','h',1,'anthropic:default',1,1)`,
          )
          .run(),
      ).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('scrubs pending suggestion reasons and evidence when a record is purged, deleted at source or removed', () => {
    const db = open(path);
    try {
      db.prepare(`INSERT INTO source_accounts(id,source,account_key) VALUES('A1','gmail','me@example.com')`).run();
      for (const id of ['r1', 'r2', 'r3'])
        db.prepare(
          `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,
          payload_hash,state) VALUES(?, 'A1', ?, 'gmail', 1, 'i', 1, 'p', 'live')`,
        ).run(id, `n-${id}`);
      db.prepare(
        `INSERT INTO contact_group_suggestion_runs(id,trigger,state,prompt_hash,prompt_revision,route,
        settings_generation,created_at) VALUES('R1','automatic','succeeded','h',1,'anthropic:default',1,1)`,
      ).run();
      for (const [sid, rid] of [
        ['S1', 'r1'],
        ['S2', 'r2'],
        ['S3', 'r3'],
      ] as const) {
        db.prepare(
          `INSERT INTO contact_group_suggestions(id,run_id,name,reason,prompt_hash,prompt_revision,fingerprint,
          state,coverage_json,created_at,updated_at) VALUES(?, 'R1', 'Launch', 'They plan launches', 'h', 1, ?, 'pending', '{}', 1, 1)`,
        ).run(sid, `fp-${sid}`);
        db.prepare(
          `INSERT INTO contact_group_suggestion_evidence(suggestion_id,record_id,revision,position)
          VALUES(?, ?, 1, 0)`,
        ).run(sid, rid);
      }
      db.prepare(
        `INSERT INTO contact_group_suggestion_run_inputs(run_id,record_id,revision) VALUES('R1','r1',1)`,
      ).run();
      // Purged from Brief.
      db.prepare(
        `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,deletion_reason,purge_state,updated_at)
        VALUES('r1','gmail','A1','deleted-from-brief','user',  'pending',5)`,
      ).run();
      // Deleted at source (registry tombstone).
      db.prepare(`UPDATE source_records SET state='deleted' WHERE id='r2'`).run();
      // Account removal cascades the record away.
      db.prepare(`DELETE FROM source_records WHERE id='r3'`).run();
      expect(db.prepare('SELECT id,reason,evidence_state FROM contact_group_suggestions ORDER BY id').all()).toEqual([
        { id: 'S1', reason: null, evidence_state: 'unavailable' },
        { id: 'S2', reason: null, evidence_state: 'unavailable' },
        { id: 'S3', reason: null, evidence_state: 'unavailable' },
      ]);
      expect(db.prepare('SELECT count(*) n FROM contact_group_suggestion_evidence').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT count(*) n FROM contact_group_suggestion_run_inputs').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('refuses a newer profile', () => {
    const db = open(path);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,1)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
    // The refused profile is untouched.
    const raw = new Database(path, { readonly: true });
    try {
      expect(raw.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual({
        v: LATEST_SCHEMA_VERSION + 1,
      });
    } finally {
      raw.close();
    }
  });
});
