import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, LATEST_SCHEMA_VERSION } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import { addPriority } from './inbox/priorities';

it('upgrades an existing priority state and adds nullable answer evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-priority-context-migration-'));
  const path = join(dir, 'brief.db');
  try {
    const older = openAt(path, 103);
    const record = seedRecord(older, 'gmail', 'before-context').id;
    const priority = addPriority(older, 1, 'Decide ownership', 123);
    older
      .prepare('INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at) VALUES(?,?,0.8,456)')
      .run(record, priority.id);
    older
      .prepare('UPDATE inbox_priority_state SET matching_on=1,reset_at=123,prompt_day=? WHERE id=1')
      .run('2026-12-01');
    older.close();
    const db = open(path);
    try {
      expect(LATEST_SCHEMA_VERSION).toBe(109);
      expect(
        db
          .prepare(
            'SELECT matching_on,reset_at,prompt_day,history_enabled,include_sent_replies,mode_revision FROM inbox_priority_state WHERE id=1',
          )
          .get(),
      ).toEqual({
        matching_on: 1,
        reset_at: 123,
        prompt_day: '2026-12-01',
        history_enabled: 0,
        include_sent_replies: 0,
        mode_revision: 0,
      });
      const columns = (db.prepare("PRAGMA table_info('inbox_priority_answers')").all() as { name: string }[]).map(
        (row) => row.name,
      );
      expect(columns).toEqual(
        expect.arrayContaining(['mode_revision', 'evidence_signature', 'evidence_dependencies_json']),
      );
      expect(
        db
          .prepare(
            'SELECT probability,answered_at,mode_revision,evidence_signature,evidence_dependencies_json FROM inbox_priority_answers WHERE record_id=?',
          )
          .get(record),
      ).toEqual({
        probability: 0.8,
        answered_at: 456,
        mode_revision: 0,
        evidence_signature: null,
        evidence_dependencies_json: null,
      });
      expect(db.prepare('SELECT version FROM schema_migrations WHERE version=104').get()).toMatchObject({
        version: 104,
      });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
