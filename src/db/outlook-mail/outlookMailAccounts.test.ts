import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { setSourceEnabled } from '../source/sourceAccounts';
import { seedRecord } from '../rag/testing';
import {
  activateOutlookMail,
  disableOutlookMailAccount,
  enabledOutlookMailAccounts,
  finishOutlookMailImport,
  outlookMailAccounts,
  outlookMailImported,
  outlookMailMessageCount,
} from './outlookMailAccounts';

const state = (db: Db, id: string) =>
  db.prepare('SELECT phase, lower_bound, last_success_at FROM outlook_mail_account_state WHERE account_id=?').get(id);

describe('outlook mail accounts', () => {
  it('activates an account into importing with its lower bound, and again without a second account', () => {
    const db = open(':memory:');
    const a = activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 500);
    expect(a).toMatchObject({ key: 'tenant:me@contoso.example', generation: expect.any(Number) });
    expect(state(db, a.id)).toEqual({ phase: 'importing', lower_bound: 500, last_success_at: null });
    expect(outlookMailImported(db, a.id)).toBe(false);
    const again = activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 700);
    expect(again.id).toBe(a.id);
    expect(state(db, a.id)).toMatchObject({ phase: 'importing', lower_bound: 700 });
    expect(outlookMailAccounts(db).map((x) => x.id)).toEqual([a.id]);
  });

  it('lists enabled accounts only among the enabled list', () => {
    const db = open(':memory:');
    const one = activateOutlookMail(db, 'tenant:a@contoso.example', 'a@contoso.example', 0);
    const two = activateOutlookMail(db, 'tenant:b@contoso.example', 'b@contoso.example', 0);
    setSourceEnabled(db, one.id, false);
    expect(outlookMailAccounts(db).map((x) => x.id)).toEqual([one.id, two.id]);
    expect(enabledOutlookMailAccounts(db).map((x) => x.id)).toEqual([two.id]);
  });

  it('disables only the named account, keeping its row and state', () => {
    const db = open(':memory:');
    const one = activateOutlookMail(db, 'tenant:a@contoso.example', 'a@contoso.example', 0);
    const two = activateOutlookMail(db, 'tenant:b@contoso.example', 'b@contoso.example', 0);
    disableOutlookMailAccount(db, one.id);
    expect(enabledOutlookMailAccounts(db).map((x) => x.id)).toEqual([two.id]);
    expect(outlookMailAccounts(db).map((x) => x.id)).toEqual([one.id, two.id]);
    expect(state(db, one.id)).toMatchObject({ phase: 'importing' });
  });

  it('finishes an import as complete with its success time', () => {
    const db = open(':memory:');
    const a = activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 0);
    finishOutlookMailImport(db, a.id, 1234);
    expect(state(db, a.id)).toEqual({ phase: 'complete', lower_bound: 0, last_success_at: 1234 });
    expect(outlookMailImported(db, a.id)).toBe(true);
  });

  it('refuses to activate an account whose data is being deleted', () => {
    const db = open(':memory:');
    const a = activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 0);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.id);
    expect(() => activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 0)).toThrow(
      'outlook-mail-retention-pending',
    );
  });

  it('counts held messages only', () => {
    const db = open(':memory:');
    const a = activateOutlookMail(db, 'tenant:me@contoso.example', 'me@contoso.example', 0);
    seedRecord(db, 'outlook-mail', 'kept', { accountId: a.id });
    seedRecord(db, 'outlook-mail', 'junk', {
      accountId: a.id,
      folder: { id: 'junk', role: 'junkemail', name: 'Junk Email', held: false },
    });
    expect(outlookMailMessageCount(db, a.id)).toBe(1);
  });
});
