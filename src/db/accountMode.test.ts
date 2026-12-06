/** Account modes (add-account-modes): default kinds, a chosen kind, the saved mode and the accounts a mode shows. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kindInMode } from '../shared/web/accountMode';
import {
  accountKinds,
  accountsInMode,
  defaultAccountKind,
  getAccountMode,
  setAccountKind,
  setAccountGroupKind,
  setAccountMode,
} from './accountMode';
import { open, type Db } from './index';
import { activateAccount } from './source/sourceRepositoryHelpers';
import { visibleInboxAccounts, connectedInboxAccounts } from './inbox/inboxMembership';
import { chatScopeAccounts } from './chat/chatLocalState';
import { indexAll, seedRecord } from './rag/testing';
import { countBySource, lexicalSearch } from './rag/search';

let dir: string, db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-account-mode-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const account = (source: Parameters<typeof activateAccount>[1], key: string): string =>
  activateAccount(db, source, key, null, 'refused').account.id;

describe('account kinds', () => {
  it('saves one Google identity across grants and keeps another account independent', () => {
    const gmail = account('gmail', 'first@example.com');
    const calendar = account('google-calendar', 'first@example.com');
    const other = account('gmail', 'second@example.com');
    setAccountGroupKind(db, 'google', 'key:first@example.com', 'both');
    expect(accountKinds(db)).toContainEqual({ accountId: gmail, kind: 'both', chosen: true });
    expect(accountKinds(db)).toContainEqual({ accountId: calendar, kind: 'both', chosen: true });
    expect(accountKinds(db)).toContainEqual({ accountId: other, kind: 'work', chosen: false });
  });

  it('projects a confirmed group kind onto a newly granted app', () => {
    const gmail = account('gmail', 'first@example.com');
    setAccountGroupKind(db, 'google', 'key:first@example.com', 'personal');
    const calendar = account('google-calendar', 'first@example.com');
    expect(accountKinds(db)).toEqual(
      expect.arrayContaining([
        { accountId: gmail, kind: 'personal', chosen: true },
        { accountId: calendar, kind: 'personal', chosen: true },
      ]),
    );
  });

  it('does not let a singleton alias partially classify a known multi-app identity', () => {
    const gmail = account('gmail', 'first@example.com');
    const calendar = account('google-calendar', 'first@example.com');
    setAccountGroupKind(db, 'google', `id:gmail:${gmail}`, 'personal');
    const saved = db.prepare('SELECT account_id FROM account_mode_kinds ORDER BY account_id').all() as {
      account_id: string;
    }[];
    expect(saved.map((row) => row.account_id).sort()).toEqual([gmail, calendar].sort());
    expect(accountKinds(db)).toEqual(
      expect.arrayContaining([
        { accountId: gmail, kind: 'personal', chosen: true },
        { accountId: calendar, kind: 'personal', chosen: true },
      ]),
    );
  });

  it('rolls back every member if one grouped write fails', () => {
    const gmail = account('gmail', 'first@example.com');
    const calendar = account('google-calendar', 'first@example.com');
    setAccountKind(db, gmail, 'personal');
    setAccountKind(db, calendar, 'work');
    db.exec(`CREATE TRIGGER fail_calendar_kind BEFORE UPDATE ON account_mode_kinds
      WHEN NEW.account_id='${calendar}' BEGIN SELECT RAISE(ABORT, 'save-failed'); END`);
    expect(() => setAccountGroupKind(db, 'google', 'key:first@example.com', 'both')).toThrow('save-failed');
    expect(accountKinds(db)).toEqual(
      expect.arrayContaining([
        { accountId: gmail, kind: 'personal', chosen: true },
        { accountId: calendar, kind: 'work', chosen: true },
      ]),
    );
  });

  it('keeps vault writes with the context and relabel owner', () => {
    account('obsidian', 'obsidian:/vault');
    expect(() => setAccountGroupKind(db, 'obsidian', 'key:obsidian:/vault', 'work')).toThrow('use-vault-context');
  });

  it('gives each account a default kind', () => {
    expect(defaultAccountKind('slack', 'T1')).toBe('work');
    expect(defaultAccountKind('whatsapp', '+15550001')).toBe('personal');
    expect(defaultAccountKind('imessage', 'local')).toBe('personal');
    expect(defaultAccountKind('gmail', 'ana@gmail.com')).toBe('personal');
    expect(defaultAccountKind('gmail', 'ana@acme.example')).toBe('work');
    expect(defaultAccountKind('outlook-mail', '9188040d-6c67-4c5b-b112-36a304b66dad:ana@outlook.com')).toBe('personal');
    expect(defaultAccountKind('apple-calendar', 'calendar-account:ABC')).toBe('both');
    expect(defaultAccountKind('obsidian', 'v', 'work')).toBe('work');
    expect(defaultAccountKind('obsidian', 'v', 'ambiguous')).toBe('both');
  });

  it('shows Both in every mode and the other kinds in their own mode', () => {
    expect((['work', 'personal', 'both'] as const).map((k) => kindInMode(k, 'all'))).toEqual([true, true, true]);
    expect((['work', 'personal', 'both'] as const).map((k) => kindInMode(k, 'work'))).toEqual([true, false, true]);
    expect((['work', 'personal', 'both'] as const).map((k) => kindInMode(k, 'personal'))).toEqual([false, true, true]);
  });

  it('keeps the kind the user set, and returns to the default on null', () => {
    const personal = account('gmail', 'ana@gmail.com');
    expect(accountKinds(db)).toEqual([{ accountId: personal, kind: 'personal', chosen: false }]);
    setAccountKind(db, personal, 'both');
    expect(accountKinds(db)).toEqual([{ accountId: personal, kind: 'both', chosen: true }]);
    setAccountKind(db, personal, null);
    expect(accountKinds(db)[0]).toMatchObject({ kind: 'personal', chosen: false });
    expect(() => setAccountKind(db, 'missing', 'work')).toThrow();
  });
});

describe('account mode', () => {
  it('is All accounts until the user chooses, and is kept', () => {
    expect(getAccountMode(db)).toBe('all');
    expect(accountsInMode(db)).toBeNull();
    setAccountMode(db, 'work');
    expect(getAccountMode(db)).toBe('work');
    expect(() => setAccountMode(db, 'other' as never)).toThrow();
  });

  it('shows whole accounts by kind in Inbox and chat account lists', () => {
    const personal = account('gmail', 'ana@gmail.com');
    const work = account('gmail', 'ana@acme.example');
    const chat = account('whatsapp', '+15550001');
    const ids = (): string[] => visibleInboxAccounts(db).map((a) => a.id);
    const chats = (): string[] => chatScopeAccounts(db, { sources: ['whatsapp'], accountIds: [] }).map((a) => a.id);
    expect(ids().sort()).toEqual([personal, work, chat].sort());
    setAccountMode(db, 'work');
    expect(accountsInMode(db)).toEqual(new Set([work]));
    expect(ids()).toEqual([work]);
    expect(chats()).toEqual([]);
    // Background work covers every account in every mode.
    expect(
      connectedInboxAccounts(db)
        .map((a) => a.id)
        .sort(),
    ).toEqual([personal, work, chat].sort());
    setAccountMode(db, 'personal');
    expect(ids().sort()).toEqual([personal, chat].sort());
    expect(chats()).toEqual([chat]);
    setAccountKind(db, work, 'both');
    expect(ids().sort()).toEqual([personal, work, chat].sort());
  });
});

describe('reads under a mode', () => {
  it('Search and its counts show only records of accounts in the mode', async () => {
    const mailRecord = seedRecord(db, 'gmail', 'mail', {
      edit: (p) => {
        p.title = 'budget';
        p.body = 'budget';
      },
    });
    seedRecord(db, 'imessage', 'chat', {
      edit: (p) => {
        p.body = 'the budget is locked';
      },
    });
    await indexAll(db);
    const mailAccount = db.prepare('SELECT account_id FROM source_records WHERE id=?').pluck().get(mailRecord.id);
    setAccountKind(db, mailAccount as string, 'work');
    const found = (): string[] =>
      lexicalSearch(db, 'budget', 100)
        .map((h) => h.recordId)
        .sort();
    expect(found()).toEqual(['gmail:mail', 'imessage:chat']);
    setAccountMode(db, 'work');
    expect(found()).toEqual(['gmail:mail']);
    expect(countBySource(db, 'budget')).toEqual({ counts: { gmail: 1 }, capped: [] });
    setAccountMode(db, 'personal');
    expect(found()).toEqual(['imessage:chat']);
    expect(countBySource(db, 'budget')).toEqual({ counts: { imessage: 1 }, capped: [] });
    setAccountMode(db, 'all');
    expect(found()).toEqual(['gmail:mail', 'imessage:chat']);
  });
});
