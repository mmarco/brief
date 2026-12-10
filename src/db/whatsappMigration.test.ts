/**
 * Migration 041 (add-whatsapp-source) on owned temporary profiles: a fresh
 * profile has the whatsapp kind and tables; a 040 profile gains them and
 * nothing else moves, and no WhatsApp account exists or is enabled.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';
import { SOURCE_KINDS } from '../source/contract';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-041-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const TABLES = [
  'whatsapp_stores',
  'whatsapp_chats',
  'whatsapp_chat_members',
  'whatsapp_messages',
  'whatsapp_message_participants',
  'whatsapp_reactions',
  'whatsapp_attachments',
  'whatsapp_attachment_downloads',
  'whatsapp_file_cleanup',
  'whatsapp_chat_coverage',
  'whatsapp_account_coverage',
  'whatsapp_starred_messages',
  'whatsapp_starred_state',
  'whatsapp_created_group_catalog',
  'whatsapp_draft_preparations',
  'whatsapp_recipient_proofs',
  'whatsapp_send_authorizations',
  'whatsapp_send_batches',
  'whatsapp_send_cancellations',
  'whatsapp_send_file_leases',
  'whatsapp_send_group_resolutions',
  'whatsapp_send_operations',
  'whatsapp_send_receipts',
  'whatsapp_send_resumptions',
  'whatsapp_send_successors',
  'whatsapp_send_upload_facts',
  'whatsapp_send_wire_requests',
  // Migration 106 (task 17.11, 105 before task 17.13) drops whatsapp_store_release_proofs with the WhatsApp helper store release.
  // Migration 105 (add-browser-session-sources, review 14.1 finding 1): the dispatch evidence of a send in the page.
  'whatsapp_browser_dispatches',
];
const tables = (db: Db): string[] =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'whatsapp\\_%' ESCAPE '\\' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((r) => r.name);

function snapshot(db: Db) {
  return {
    records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
    accounts: db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all(),
    connections: db
      .prepare('SELECT account_id,enabled,generation,phase FROM source_connections ORDER BY account_id')
      .all(),
    work: db.prepare('SELECT id,target_id,record_id FROM source_projection_work ORDER BY id').all(),
  };
}

describe('migration 041: whatsapp source', () => {
  it('is the last version and stamps its own row once', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(41);
    const db = open(path);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=41')).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(tables(db)).toEqual([...TABLES].sort());
      const kinds = (
        db.prepare('SELECT source FROM source_kinds ORDER BY source').all() as Array<{ source: string }>
      ).map((r) => r.source);
      expect(kinds).toEqual([...SOURCE_KINDS].sort());
    } finally {
      db.close();
    }
  });

  it('upgrades a 040 profile without moving anything or enabling WhatsApp', () => {
    const old = openAt(path, 40);
    let before: ReturnType<typeof snapshot>;
    try {
      // Every kind a 040 profile knows (WhatsApp and later kinds are not rows yet).
      seedAllSources(old);
      before = snapshot(old);
    } finally {
      old.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      expect(count(db, "SELECT count(*) n FROM source_accounts WHERE source='whatsapp'")).toBe(0);
      expect(tables(db)).toEqual([...TABLES].sort());
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
