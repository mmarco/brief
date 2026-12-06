import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../../db/index';
import { GOOGLE_SCOPES, identityCipher, tokenPath, type GmailTokens } from '../../connectors/gmail/auth';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { activateGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { GoogleConnection } from './googleConnection';
import { adoptLegacyGoogleCredential } from './googleCredentialAdoption';

const legacy: GmailTokens = {
  accessToken: 'a',
  refreshToken: 'r-me',
  expiresAtMs: 9e15,
  refreshTokenExpiresAtMs: null,
  scope: GOOGLE_SCOPES.gmail,
};

describe('adoptLegacyGoogleCredential', () => {
  let dir: string;
  let db: Db;
  const connection = () =>
    new GoogleConnection({
      stateDir: () => dir,
      cipher: () => identityCipher,
      consent: async () => {
        throw new Error('no consent at boot');
      },
      verify: {
        identity: async () => {
          throw new Error('no network at boot');
        },
        calendar: async () => {
          throw new Error('no network');
        },
        gmail: async () => {
          throw new Error('no network');
        },
      },
      fetchImpl: () => fetch,
      log: () => {},
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-adopt-'));
    db = open(':memory:');
    writeFileSync(tokenPath(dir), JSON.stringify({ version: 1, ...legacy }));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('files the credential under the one enabled Google account, with no sign-in', () => {
    activateGmail(db, 'Me@Gmail.com', 0);
    activateGoogleCalendar(db, 'me@gmail.com');
    const adopted: string[] = [];
    expect(adoptLegacyGoogleCredential(db, connection(), (key) => adopted.push(key))).toBe('me@gmail.com');
    expect(adopted).toEqual(['me@gmail.com']);
    expect(existsSync(tokenPath(dir))).toBe(false);
    expect(connection().load('me@gmail.com')?.refreshToken).toBe('r-me');
  });

  it('leaves the credential unassigned when no Google account is enabled (a cancelled import)', () => {
    const account = activateGmail(db, 'me@gmail.com', 0);
    setSourceEnabled(db, account.id, false);
    expect(adoptLegacyGoogleCredential(db, connection())).toBeNull();
    expect(existsSync(tokenPath(dir))).toBe(true);
  });

  it('does nothing without a legacy file', () => {
    rmSync(tokenPath(dir));
    activateGmail(db, 'me@gmail.com', 0);
    expect(adoptLegacyGoogleCredential(db, connection())).toBeNull();
  });
});
