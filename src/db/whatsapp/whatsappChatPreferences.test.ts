import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateWhatsapp, createPairingStore, type WhatsappSourceAccount } from './whatsappAccounts';
import { publishWhatsappChatPreferences } from './whatsappChatPreferences';

const NOW = 1_800_000_000_000;
const ANA = '14155552671@s.whatsapp.net';
const BEN = '14155552672@s.whatsapp.net';

let db: Db;
let account: WhatsappSourceAccount;
let epoch: string;

beforeEach(() => {
  db = open(':memory:');
  const store = createPairingStore(db, NOW);
  epoch = store.store_epoch;
  account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: NOW,
  });
  const insert = db.prepare("INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,'direct',?)");
  insert.run(account.id, ANA, 'Ana');
  insert.run(account.id, BEN, 'Ben');
  // Every row an UPDATE actually writes, so a no-op publish is visible.
  db.exec('CREATE TEMP TABLE writes(chat_jid TEXT)');
  db.exec(
    'CREATE TEMP TRIGGER count_writes AFTER UPDATE ON whatsapp_chats BEGIN INSERT INTO writes VALUES(new.chat_jid); END',
  );
});

afterEach(() => db.close());

const writes = (): string[] => db.prepare('SELECT chat_jid FROM writes ORDER BY rowid').pluck().all() as string[];
const clearWrites = (): void => void db.prepare('DELETE FROM writes').run();
const stored = (jid: string) =>
  db
    .prepare(
      'SELECT mute_state,mute_until,preferences_acquired_at FROM whatsapp_chats WHERE account_id=? AND chat_jid=?',
    )
    .get(account.id, jid);

describe('publishWhatsappChatPreferences', () => {
  it('a second publish of the same preferences writes no row', () => {
    const rows = [
      { jid: ANA, state: 'until' as const, until: NOW + 10_000 },
      { jid: BEN, state: 'permanent' as const, until: null },
    ];
    publishWhatsappChatPreferences(db, account, epoch, rows, NOW);
    expect(writes()).toEqual([ANA, BEN]);
    clearWrites();
    publishWhatsappChatPreferences(db, account, epoch, rows, NOW + 60_000);
    expect(writes()).toEqual([]);
    expect(stored(ANA)).toEqual({ mute_state: 'until', mute_until: NOW + 10_000, preferences_acquired_at: NOW });
    expect(stored(BEN)).toEqual({ mute_state: 'permanent', mute_until: null, preferences_acquired_at: NOW });
  });

  it('a changed mute updates only that chat', () => {
    publishWhatsappChatPreferences(
      db,
      account,
      epoch,
      [
        { jid: ANA, state: 'unmuted', until: null },
        { jid: BEN, state: 'unmuted', until: null },
      ],
      NOW,
    );
    clearWrites();
    publishWhatsappChatPreferences(
      db,
      account,
      epoch,
      [
        { jid: ANA, state: 'until', until: NOW + 5_000 },
        { jid: BEN, state: 'unmuted', until: null },
      ],
      NOW + 60_000,
    );
    expect(writes()).toEqual([ANA]);
    expect(stored(ANA)).toEqual({
      mute_state: 'until',
      mute_until: NOW + 5_000,
      preferences_acquired_at: NOW + 60_000,
    });
    expect(stored(BEN)).toEqual({ mute_state: 'unmuted', mute_until: null, preferences_acquired_at: NOW });
  });

  it('a first acquisition with values equal to the defaults is still recorded', () => {
    // The stored mute facts already equal what the pass read, but no acquisition was ever recorded.
    db.prepare("UPDATE whatsapp_chats SET mute_state='unmuted',mute_until=NULL WHERE account_id=? AND chat_jid=?").run(
      account.id,
      ANA,
    );
    clearWrites();
    expect(stored(ANA)).toEqual({ mute_state: 'unmuted', mute_until: null, preferences_acquired_at: null });
    publishWhatsappChatPreferences(db, account, epoch, [{ jid: ANA, state: 'unmuted', until: null }], NOW);
    expect(writes()).toEqual([ANA]);
    expect(stored(ANA)).toEqual({ mute_state: 'unmuted', mute_until: null, preferences_acquired_at: NOW });
  });
});
