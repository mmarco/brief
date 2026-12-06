import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Each Google account's granted scope names; no credential when absent. */
const google = vi.hoisted(() => ({ granted: new Map<string, Set<string>>(), review: false }));
vi.mock('./group.js', () => ({
  googleConnection: () => ({
    exists: (key: string) => google.granted.has(key),
    granted: (key: string) => google.granted.get(key) ?? new Set<string>(),
    needsConsentReview: () => google.review,
  }),
}));

import { open, type Db } from '../../../db/index.js';
import { activateGmail } from '../../../db/gmail/gmailAccounts.js';
import { GOOGLE_SOURCES } from '../../../db/google/googleAccounts.js';
import type { SourceContext } from '../context.js';
import { GoogleScopeStatus } from './scopeStatus.js';

it('publishes a live account change even when the aggregate row stays disconnected', () => {
  const setStatus = vi.fn(() => ({ id: 'gmail', status: 'not-connected' as const }));
  const statusChanged = vi.fn();
  const status = new GoogleScopeStatus({ db: undefined, setStatus, statusChanged } as unknown as SourceContext);
  status.mark('gmail', 'one@example.com', { state: 'reconnect-needed', message: 'reconnect' });
  expect(setStatus).toHaveBeenCalledWith('gmail', 'not-connected', undefined);
  expect(statusChanged).toHaveBeenCalledOnce();
  expect(status.accountRows('gmail')).toEqual([]);
});

describe('Gmail sending on account rows (add-gmail-compose)', () => {
  const ME = 'me@gmail.com';
  const READ = ['gmail', 'calendar', 'contacts', 'drive'];
  const roots: string[] = [];
  let db: Db | undefined;
  afterEach(() => {
    db?.close();
    db = undefined;
    google.granted.clear();
    google.review = false;
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  function scopeStatus(): GoogleScopeStatus {
    const root = mkdtempSync(join(tmpdir(), 'brief-google-scope-status-'));
    roots.push(root);
    const database = open(join(root, 'brief.db'));
    db = database;
    activateGmail(database, ME, 0);
    return new GoogleScopeStatus({
      db: database,
      setStatus: vi.fn(),
      statusChanged: vi.fn(),
    } as unknown as SourceContext);
  }

  it('reports permission review separately from connected state on every Google row', () => {
    const status = scopeStatus();
    google.granted.set(ME, new Set([...READ, 'gmailCompose', 'gmailModify']));
    google.review = true;
    for (const kind of GOOGLE_SOURCES) expect(status.accountRows(kind)[0]).toMatchObject({ googleConsentReview: true });
    expect(status.accountRows('gmail')[0]?.state).toBe('connected');
    google.granted.clear();
    expect(status.accountRows('gmail')[0]).not.toHaveProperty('googleConsentReview');
  });

  it('reports sending not enabled on a connected Gmail row whose credential lacks compose', () => {
    const status = scopeStatus();
    google.granted.set(ME, new Set(READ));
    expect(status.accountRows('gmail')).toEqual([
      expect.objectContaining({ key: ME, state: 'connected', gmailSending: 'not-enabled' }),
    ]);
  });

  it('reports sending allowed when the credential holds compose', () => {
    const status = scopeStatus();
    google.granted.set(ME, new Set([...READ, 'gmailCompose']));
    expect(status.accountRows('gmail')).toEqual([
      expect.objectContaining({ key: ME, state: 'connected', gmailSending: 'allowed' }),
    ]);
  });

  it('reports star sync beside sending: allowed only when the credential holds gmail.modify', () => {
    const status = scopeStatus();
    google.granted.set(ME, new Set([...READ, 'gmailCompose']));
    expect(status.accountRows('gmail')).toEqual([
      expect.objectContaining({ key: ME, state: 'connected', gmailSending: 'allowed', gmailStarSync: 'not-enabled' }),
    ]);
    google.granted.set(ME, new Set([...READ, 'gmailModify']));
    expect(status.accountRows('gmail')).toEqual([
      expect.objectContaining({ key: ME, state: 'connected', gmailSending: 'not-enabled', gmailStarSync: 'allowed' }),
    ]);
    // Never on another Google row, and not on a Gmail row that cannot read Gmail.
    for (const kind of GOOGLE_SOURCES.filter((k) => k !== 'gmail'))
      for (const row of status.accountRows(kind)) expect(row).not.toHaveProperty('gmailStarSync');
    google.granted.set(ME, new Set(['gmailModify']));
    expect(status.accountRows('gmail')[0]).not.toHaveProperty('gmailStarSync');
  });

  it('leaves every other Google row unchanged by the compose grant and never names sending on it', () => {
    const status = scopeStatus();
    const rows = () =>
      Object.fromEntries(
        GOOGLE_SOURCES.filter((kind) => kind !== 'gmail').map((kind) => [kind, status.accountRows(kind)]),
      );
    google.granted.set(ME, new Set(READ));
    const without = rows();
    google.granted.set(ME, new Set([...READ, 'gmailCompose']));
    expect(rows()).toEqual(without);
    for (const list of Object.values(without)) {
      expect(list.length).toBeGreaterThan(0);
      for (const row of list) expect(row).not.toHaveProperty('gmailSending');
    }
  });

  it.each([
    ['compose alone', ['gmailCompose']],
    ['compose beside other sources', ['calendar', 'contacts', 'drive', 'gmailCompose']],
  ])('does not connect Gmail on a credential holding %s without Gmail read, nor name sending there', (_, granted) => {
    const status = scopeStatus();
    google.granted.set(ME, new Set(granted));
    const [row] = status.accountRows('gmail');
    expect(row).toMatchObject({ key: ME, state: 'scope-missing' });
    expect(row).not.toHaveProperty('gmailSending');
  });
});
