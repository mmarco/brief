/**
 * Migration 038's precheck (integrate-hindsight-memory task 2.1). The memory
 * tables are created by 038 only. A profile that already holds one without
 * 038 recorded was written by something else (an unreleased build of this
 * branch, or a hand edit), and applying 038 over it would either fail midway
 * or silently adopt a journal whose meaning this build cannot know. The
 * profile is left unchanged and boot reports the error.
 */
import type Database from 'better-sqlite3';

export class MemoryTablesExistError extends Error {
  constructor(readonly tables: string[]) {
    super(
      `This Brief profile already has memory tables (${tables.join(', ')}) that this version did not create. Nothing was changed.`,
    );
    this.name = 'MemoryTablesExistError';
  }
}

export function memoryTablesPrecheck(db: Database.Database): void {
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'memory\\_%' ESCAPE '\\' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);
  if (tables.length > 0) throw new MemoryTablesExistError(tables);
}
