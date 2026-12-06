import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, applyMigrations, MIGRATIONS } from '../index';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { activateGmail } from '../gmail/gmailAccounts';
import { activateGoogleCalendar } from '../google/googleCalendarAccounts';
import { acceptSourceRetention } from './sourceRetention';
import { retentionConflict, retentionOperations, requireNoRetentionConflict } from './sourceRetentionOperations';
import { activateWhatsapp, createPairingStore } from '../whatsapp/whatsappAccounts';
import { observeSourceLifecycle } from '../../shared/node/sourceLifecycle';

describe('durable retention acceptance', () => {
  it('rolls back the entire group and emits no invalidation on a mid-group database error', () => {
    const db = open(':memory:');
    try {
      const gmail = activateGmail(db, 'test@example.test', 0);
      const calendar = activateGoogleCalendar(db, 'test@example.test');
      const before = [gmail.id, calendar.id].map((id) => getSourceConnection(db, id));
      const observer = { discardSourceBuffers: vi.fn() };
      observeSourceLifecycle(db, observer);
      db.exec(`CREATE TEMP TRIGGER interrupt_group BEFORE INSERT ON source_retention_operations
        WHEN NEW.source='google-calendar' BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
      expect(() => acceptSourceRetention(db, ['gmail', 'google-calendar'], 'delete')).toThrow('interrupted');
      expect([gmail.id, calendar.id].map((id) => getSourceConnection(db, id))).toEqual(before);
      expect(retentionOperations(db)).toEqual([]);
      expect(observer.discardSourceBuffers).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('commits every member and its original choice before observers or a reopened profile can see it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-retention-atomic-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const gmail = activateGmail(db, 'test@example.test', 0);
      const calendar = activateGoogleCalendar(db, 'test@example.test');
      const observer = {
        discardSourceBuffers: vi.fn(() => {
          expect(getSourceConnection(db, gmail.id).enabled).toBe(0);
          expect(getSourceConnection(db, calendar.id).enabled).toBe(0);
          expect(retentionOperations(db)).toHaveLength(3);
        }),
      };
      observeSourceLifecycle(db, observer);
      const id = acceptSourceRetention(db, ['gmail', 'google-calendar', 'google-contacts'], 'keep');
      expect(observer.discardSourceBuffers).toHaveBeenCalledTimes(2);
      db.close();
      const reopened = open(join(dir, 'brief.db'));
      try {
        expect(retentionOperations(reopened, id).map((op) => [op.source, op.mode, op.accountIds.length])).toEqual([
          ['gmail', 'keep', 1],
          ['google-calendar', 'keep', 1],
          ['google-contacts', 'keep', 0],
        ]);
        expect(() => acceptSourceRetention(reopened, ['gmail'], 'delete')).toThrow('disconnect-pending');
        expect(() => activateGoogleCalendar(reopened, 'another@example.test')).toThrow('disconnect-pending');
      } finally {
        reopened.close();
      }
    } finally {
      if (db.open) db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fences only the selected independent Apple account', () => {
    const db = open(':memory:');
    try {
      const first = ensureSourceAccount(db, 'apple-calendar', 'first');
      const sibling = ensureSourceAccount(db, 'apple-calendar', 'sibling');
      setSourceEnabled(db, first.id, true);
      setSourceEnabled(db, sibling.id, true);
      acceptSourceRetention(db, ['apple-calendar'], 'keep', first.id);
      expect(() => setSourceEnabled(db, first.id, true)).toThrow('disconnect-pending');
      expect(() => requireNoRetentionConflict(db, 'apple-calendar', sibling.id)).not.toThrow();
      expect(getSourceConnection(db, sibling.id).enabled).toBe(1);
      expect(() => acceptSourceRetention(db, ['apple-calendar'], 'delete', 'unknown')).toThrow();
      expect(retentionOperations(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('fences a keyed account (WhatsApp) by its own key only: a sibling and a new account still activate', () => {
    const db = open(':memory:');
    try {
      const link = (e164: string) =>
        activateWhatsapp(db, {
          e164,
          storeId: createPairingStore(db, 1).store_id,
          ownJid: `${e164.slice(1)}@s.whatsapp.net`,
          lowerBound: 0,
          now: 1,
        });
      const personal = link('+14155552671');
      const work = link('+14155552672');
      acceptSourceRetention(db, ['whatsapp'], 'keep', work.id);
      expect(retentionConflict(db, 'whatsapp', undefined, work.key)).toBe(true);
      expect(retentionConflict(db, 'whatsapp', undefined, personal.key)).toBe(false);
      // The pending account stays fenced, by key and by id.
      expect(() => link('+14155552672')).toThrow('disconnect-pending');
      expect(() => setSourceEnabled(db, work.id, true)).toThrow('disconnect-pending');
      // Its sibling relinks, and an account Brief does not hold yet links, while it is pending.
      expect(link('+14155552671').id).toBe(personal.id);
      expect(() => link('+14155552673')).not.toThrow();
      expect(getSourceConnection(db, personal.id).enabled).toBe(1);
      // A source-wide activation (no account named) still conflicts with any pending operation.
      expect(retentionConflict(db, 'whatsapp')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('migration 037 is stamped, additive and idempotent', () => {
    const db = open(':memory:');
    try {
      const a = activateGmail(db, 'test@example.test', 0);
      db.exec('DROP TABLE source_retention_operations; DELETE FROM schema_migrations WHERE version=37');
      expect(applyMigrations(db, MIGRATIONS)).toEqual([37]);
      expect(getSourceConnection(db, a.id).enabled).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(retentionOperations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
