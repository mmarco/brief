import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { activateGmail } from '../gmail/gmailAccounts';
import { activateGoogleCalendar } from './googleCalendarAccounts';
import { activateGoogleContacts } from './googleContactsAccounts';
import { activateImessage } from '../imessage/imessageAccounts';
import { getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';
import { insertRetentionOperation, retentionConflict } from '../source/sourceRetentionOperations';
import {
  enabledGoogleAccountKeys,
  googleAccountKeys,
  googleKeyOfAccount,
  googleSourceAccounts,
} from './googleAccounts';
import { gmailMailboxKey, googleAccountKey } from '../../source/accountKeys';

describe('Google accounts side by side', () => {
  it('Gmail and the other Google sources key one Google account identically', () => {
    for (const address of ['Me@Gmail.com', '  me.name+tag@gmail.com ', 'ME@Work.Example', 'a.b.c@googlemail.com'])
      expect(gmailMailboxKey(address)).toBe(googleAccountKey(address));
    expect(googleAccountKey('Me.Name+Tag@Gmail.com')).toBe('me.name+tag@gmail.com');
  });

  it('activating a second Google account leaves the first enabled at its generation', () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      const meCal = activateGoogleCalendar(db, 'me@gmail.com');
      const work = activateGmail(db, 'me@work.com', 0);
      activateGoogleContacts(db, 'me@work.com');
      expect(getSourceConnection(db, me.id)).toMatchObject({ enabled: 1, generation: me.generation });
      expect(getSourceConnection(db, meCal.id)).toMatchObject({ enabled: 1, generation: meCal.generation });
      expect(getSourceConnection(db, work.id).enabled).toBe(1);
      expect(googleAccountKeys(db)).toEqual(['me@gmail.com', 'me@work.com']);
      expect(Object.keys(googleSourceAccounts(db, 'me@work.com')).sort()).toEqual(['gmail', 'google-contacts']);
      expect(googleKeyOfAccount(db, work.id)).toBe('me@work.com');
      setSourceEnabled(db, me.id, false);
      setSourceEnabled(db, meCal.id, false);
      expect(enabledGoogleAccountKeys(db)).toEqual(['me@work.com']);
    } finally {
      db.close();
    }
  });

  it('iMessage still holds one store at a time', () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, 'messages-store:/a/chat.db', 0);
      activateImessage(db, 'messages-store:/b/chat.db', 0);
      expect(getSourceConnection(db, a.id).enabled).toBe(0);
    } finally {
      db.close();
    }
  });

  it('a pending Disconnect fences only its own Google account', () => {
    const db = open(':memory:');
    try {
      const work = activateGmail(db, 'me@work.com', 0);
      activateGmail(db, 'me@gmail.com', 0);
      setSourceEnabled(db, work.id, false);
      insertRetentionOperation(db, {
        operationId: 'op',
        source: 'gmail',
        mode: 'keep',
        accountIds: [work.id],
        allAccounts: false,
        stage: 'release',
        errorCode: null,
      });
      insertRetentionOperation(db, {
        operationId: 'op',
        source: 'google-calendar',
        mode: 'keep',
        accountIds: [],
        allAccounts: false,
        stage: 'release',
        errorCode: null,
      });
      expect(retentionConflict(db, 'google-calendar', undefined, 'me@work.com')).toBe(true);
      expect(retentionConflict(db, 'google-calendar', undefined, 'me@gmail.com')).toBe(false);
      expect(retentionConflict(db, 'gmail', work.id)).toBe(true);
      expect(retentionConflict(db, 'google-contacts')).toBe(true);
      expect(() => activateGoogleCalendar(db, 'me@work.com')).toThrow('disconnect-pending');
      expect(() => activateGoogleCalendar(db, 'me@gmail.com')).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('a whole-group operation still fences every Google account', () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'me@gmail.com', 0);
      insertRetentionOperation(db, {
        operationId: 'op',
        source: 'gmail',
        mode: 'keep',
        accountIds: [],
        allAccounts: true,
        stage: 'release',
        errorCode: null,
      });
      expect(retentionConflict(db, 'google-contacts', undefined, 'me@work.com')).toBe(true);
    } finally {
      db.close();
    }
  });
});
