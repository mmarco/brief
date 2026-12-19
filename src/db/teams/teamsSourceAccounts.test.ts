import { MICROSOFT_SOURCES } from '../../shared/web/microsoft';
import { afterEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import {
  connectTeamsAccount,
  disconnectTeamsAccount,
  enabledTeamsSourceStates,
  failTeamsAccount,
  finishTeamsAccount,
  pauseTeamsAccount,
  teamsAccountId,
  teamsSourceGenerationCurrent,
  teamsSourceState,
} from './teamsSourceAccounts';
import { seedRecord } from '../rag/testing';
import { getSourceRecord } from '../source/sourceRecords';
import { browserAccountsToRelease } from '../../main/browser-session/disconnect';
import { microsoftSiblingSourceHeld } from '../microsoft/microsoftAccounts';
import { TeamsStore } from './store';
import { setTeamsImportChoice, setTeamsImportWindow } from './teamsImportSettings';
import { historyStream, serializeHistoryCursor, type HistoryCursor } from '../../source/teamsHistoryStreams';

describe('Teams source account migration', () => {
  let db: Db | null = null;
  let dir: string | null = null;
  afterEach(() => {
    db?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test('starts off for an existing work account and advances its own generation on pause', () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-teams-source-'));
    db = open(join(dir, 'brief.db'));
    const key = 'tenant:ada@contoso.test';
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@contoso.test', 'tenant');
    expect(MICROSOFT_SOURCES).toContain('teams');
    expect(teamsSourceState(db, key).state).toBe('off');
    const connected = connectTeamsAccount(db, key);
    expect(connected.state).toBe('importing');
    expect(teamsSourceGenerationCurrent(db, key, connected.generation)).toBe(true);
    expect(microsoftSiblingSourceHeld(db, key, 'teams')).toBe(false);
    const paused = pauseTeamsAccount(db, key);
    expect(paused.state).toBe('paused');
    expect(teamsSourceGenerationCurrent(db, key, connected.generation)).toBe(false);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=127').get()).toBeTruthy();
  });

  test('Keep and Delete fence Teams without changing its Outlook sibling', () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-teams-source-'));
    db = open(join(dir, 'brief.db'));
    const key = 'tenant:ada@contoso.test';
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@contoso.test', 'tenant');
    db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES('outlook-1','outlook-mail',?,?)").run(
      key,
      'ada@contoso.test',
    );
    db.prepare(
      "INSERT INTO source_connections(account_id,connection_operation_id,enabled,generation) VALUES('outlook-1','op',1,5)",
    ).run();
    const outlookRecord = seedRecord(db, 'outlook-mail', 'kept', { accountId: 'outlook-1' });
    const active = connectTeamsAccount(db, key);
    const teams = teamsAccountId(db, key)!;
    const teamsRecord = seedRecord(db, 'teams', 'chat', { accountId: teams });
    db.prepare("INSERT INTO teams_checkpoints VALUES(?, 'chat:chat', 'cursor')").run(teams);
    expect(microsoftSiblingSourceHeld(db, key, 'outlook-mail')).toBe(true);
    expect(teamsSourceState(db, key)).toMatchObject({ conversationCount: 1, messageCount: 1 });
    db.prepare("UPDATE source_connections SET enabled=0 WHERE account_id='outlook-1'").run();
    expect(browserAccountsToRelease(db, 'outlook-mail', [key])).toEqual([]);
    expect(microsoftSiblingSourceHeld(db, key, 'outlook-mail')).toBe(true);
    db.prepare("UPDATE source_connections SET enabled=1 WHERE account_id='outlook-1'").run();
    expect(disconnectTeamsAccount(db, key, 'keep').state).toBe('disconnected-retained');
    expect(teamsSourceGenerationCurrent(db, key, active.generation)).toBe(false);
    expect(db.prepare("SELECT enabled,generation FROM source_connections WHERE account_id='outlook-1'").get()).toEqual({
      enabled: 1,
      generation: 5,
    });
    expect(db.prepare('SELECT cursor FROM teams_checkpoints WHERE account_id=?').get(teams)).toEqual({
      cursor: 'cursor',
    });
    expect(getSourceRecord(db, teamsRecord.id)?.state).toBe('live');
    expect(microsoftSiblingSourceHeld(db, key, 'outlook-mail')).toBe(true);
    expect(disconnectTeamsAccount(db, key, 'delete').state).toBe('off');
    // The Teams records go; the account row and its generation stay as the fence a late worker meets.
    expect(getSourceRecord(db, teamsRecord.id)?.state).toBe('deleted');
    expect(db.prepare('SELECT count(*) FROM teams_messages WHERE account_id=?').pluck().get(teams)).toBe(0);
    expect(db.prepare('SELECT 1 FROM teams_conversations WHERE account_id=?').get(teams)).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM teams_checkpoints WHERE account_id=?').get(teams)).toBeUndefined();
    expect(db.prepare('SELECT account_key FROM microsoft_accounts WHERE account_key=?').get(key)).toEqual({
      account_key: key,
    });
    // Outlook Mail of the same Microsoft account is unchanged.
    expect(db.prepare("SELECT enabled,generation FROM source_connections WHERE account_id='outlook-1'").get()).toEqual({
      enabled: 1,
      generation: 5,
    });
    expect(getSourceRecord(db, outlookRecord.id)?.state).toBe('live');
    const reconnected = connectTeamsAccount(db, key);
    expect(teamsAccountId(db, key)).toBe(teams);
    expect(reconnected.generation).toBeGreaterThan(active.generation);
    expect(teamsSourceGenerationCurrent(db, key, active.generation)).toBe(false);
  });

  test('a Teams account is a source account of its own, with a connection', () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-teams-source-'));
    db = open(join(dir, 'brief.db'));
    const key = 'tenant:ada@contoso.test';
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@contoso.test', 'tenant');
    expect(teamsAccountId(db, key)).toBeUndefined();
    const connected = connectTeamsAccount(db, key);
    const id = teamsAccountId(db, key)!;
    expect(db.prepare('SELECT source,account_key,label FROM source_accounts WHERE id=?').get(id)).toEqual({
      source: 'teams',
      account_key: key,
      label: 'ada@contoso.test',
    });
    expect(db.prepare('SELECT enabled,generation,phase FROM source_connections WHERE account_id=?').get(id)).toEqual({
      enabled: 1,
      generation: connected.generation,
      phase: 'idle',
    });
    expect(finishTeamsAccount(db, key, connected.generation - 1, 10)).toBe(false);
    expect(finishTeamsAccount(db, key, connected.generation, 10)).toBe(true);
    expect(teamsSourceState(db, key)).toMatchObject({ state: 'connected', lastSuccessAt: 10, enabled: true });
    expect(failTeamsAccount(db, key, connected.generation, 'teams-import-stopped')).toBe(true);
    expect(teamsSourceState(db, key)).toMatchObject({ state: 'interrupted', errorCode: 'teams-import-stopped' });
    expect(enabledTeamsSourceStates(db).map((state) => state.accountKey)).toEqual([key]);
  });

  test('refuses a personal Microsoft account', () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-teams-source-'));
    db = open(join(dir, 'brief.db'));
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES('p','me@outlook.test','t','personal',0,0)",
    ).run();
    expect(() => connectTeamsAccount(db!, 'p')).toThrow('teams-work-account-required');
    expect(teamsAccountId(db, 'p')).toBeUndefined();
  });

  // import-full-teams-history 5.1, design decision 6: the Teams row reports coverage from the saved cursors.
  test('counts the selected conversations that are complete for the current window', () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-teams-source-'));
    db = open(join(dir, 'brief.db'));
    const key = 'tenant:ada@contoso.test';
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@contoso.test', 'tenant');
    const DAY = 86_400_000;
    const NOW = Date.parse('2026-12-15T12:00:00.000Z');
    connectTeamsAccount(db, key);
    setTeamsImportWindow(db, key, 90);
    const windowStart = NOW - 90 * DAY;
    const store = new TeamsStore(db, key);
    const ids = ['origin', 'window', 'later-start', 'open', 'stopped', 'not-selected', 'gone'];
    store.commit({
      accountKey: key,
      stream: 'seed',
      previous: null,
      next: 'seed-1',
      conversations: ids.map((id) => ({ id, kind: 'group' as const, name: id })),
      messages: [],
    });
    const cursors: Record<string, HistoryCursor> = {
      origin: { v: 1, done: 'origin' },
      window: { v: 1, done: 'window', start: windowStart - DAY },
      // Complete for a shorter window only: the window grew after the page reached its start.
      'later-start': { v: 1, done: 'window', start: windowStart + DAY },
      open: { v: 1, link: 'https://teams.cloud.microsoft/x', oldest: NOW - DAY },
      stopped: {
        v: 1,
        done: 'origin',
        stop: { reason: 'shape', at: NOW, attempts: 1, retryAt: NOW + 3_600_000, scope: 'a'.repeat(64) },
      },
      'not-selected': { v: 1, done: 'origin' },
      gone: { v: 1, done: 'origin' },
    };
    for (const id of ids)
      store.commit({
        accountKey: key,
        stream: historyStream(id),
        previous: null,
        next: serializeHistoryCursor(cursors[id]!),
        conversations: [],
        messages: [],
      });
    for (const id of ids.filter((id) => id !== 'not-selected')) setTeamsImportChoice(db, key, id, true);
    // A selected conversation that is no longer accessible counts in neither number.
    store.commit({
      accountKey: key,
      stream: 'seed',
      previous: 'seed-1',
      next: 'seed-2',
      conversations: [],
      messages: [],
      accessLost: ['gone'],
    });
    expect(teamsSourceState(db, key, NOW)).toMatchObject({ selectedCount: 5, completeCount: 2 });
    // An account with no Teams source account has nothing selected or complete.
    expect(teamsSourceState(db, 'tenant:eve@contoso.test', NOW)).toMatchObject({ selectedCount: 0, completeCount: 0 });
  });
});
