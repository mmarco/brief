import { describe, expect, it, vi } from 'vitest';
import { open } from '../../db/index';
import { setBrowserAccountState } from '../../db/browser/browserAccounts';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
} from '../../db/source/sourceSyncSchedule';
import { createVerificationRuntime } from './verificationRuntime';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('verification runtime', () => {
  it('wakes an unavailable identity when the network comes back', async () => {
    vi.useFakeTimers();
    const db = open(':memory:');
    try {
      const key = 'one@example.test';
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
      const account = ensureSourceAccount(db, 'gmail', key);
      setSourceEnabled(db, account.id, true);
      let online = false;
      const read = vi.fn(async () => 'unavailable' as const);
      const runtime = createVerificationRuntime({
        db: () => db,
        read,
        online: () => online,
        changed: vi.fn(),
        stopped: vi.fn(),
        resumed: vi.fn(),
      });
      runtime.start();
      void runtime.browserReady();
      await flush();
      expect(read).toHaveBeenCalledTimes(0);
      online = true;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(read).toHaveBeenCalledTimes(1);
      runtime.stop();
    } finally {
      db.close();
      vi.useRealTimers();
    }
  });
  it('publishes checking before browser readiness and clears only the warning captured at dispatch', async () => {
    const db = open(':memory:');
    try {
      const key = 'one@example.test';
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
      const account = ensureSourceAccount(db, 'gmail', key);
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 20,
      });
      let answer: (value: 'verified') => void = () => undefined;
      const read = vi.fn(
        () =>
          new Promise<'verified'>((resolve) => {
            answer = resolve;
          }),
      );
      const changed = vi.fn();
      const runtime = createVerificationRuntime({ db: () => db, read, changed, stopped: vi.fn(), resumed: vi.fn() });
      runtime.start();
      expect(runtime.verificationFor('gmail', key, account.id)).toBe('checking');
      await flush();
      expect(read).not.toHaveBeenCalled();
      void runtime.browserReady();
      await flush();
      expect(read).toHaveBeenCalledTimes(1);
      answer('verified');
      await flush();
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ blocked_reason: null, error_code: null });
      expect(runtime.verificationFor('gmail', key, account.id)).toBe('verified');
      expect(changed).toHaveBeenCalled();
      runtime.stop();
    } finally {
      db.close();
    }
  });

  it('keeps a warning written after the probe began and rejects a stale activity generation', async () => {
    const db = open(':memory:');
    try {
      const key = 'one@example.test';
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
      const account = ensureSourceAccount(db, 'gmail', key);
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 20,
      });
      let answer: (value: 'verified') => void = () => undefined;
      const runtime = createVerificationRuntime({
        db: () => db,
        read: () =>
          new Promise<'verified'>((resolve) => {
            answer = resolve;
          }),
        changed: vi.fn(),
        stopped: vi.fn(),
        resumed: vi.fn(),
      });
      runtime.start();
      void runtime.browserReady();
      await flush();
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 30,
      });
      answer('verified');
      await flush();
      expect(listSourceSyncHealth(db)[0]?.failed_at).toBe(30);
      expect(runtime.evidence(account.id)?.phase).toBe('checking');
      expect(runtime.verificationFor('gmail', key, account.id)).toBe('checking');
      runtime.activity('gmail', account.id, generation - 1, 40);
      expect(listSourceSyncHealth(db)[0]?.failed_at).toBe(30);
      expect(runtime.evidence(account.id)?.phase).toBe('checking');
      runtime.stop();
    } finally {
      db.close();
    }
  });
});

it('groups sibling accounts without sharing access or disclosing provider keys and joins manual checks', async () => {
  const db = open(':memory:');
  const key = 'person@example.test';
  const read = vi.fn(async () => 'verified' as const);
  const runtime = createVerificationRuntime({
    db: () => db,
    read,
    changed: vi.fn(),
    stopped: vi.fn(),
    resumed: vi.fn(),
  });
  try {
    setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
    const rows = (['gmail', 'google-drive'] as const).map((source) => {
      const account = ensureSourceAccount(db, source, key);
      setSourceEnabled(db, account.id, true);
      return account;
    });
    setSourceEnabled(db, rows[1]!.id, false);
    setSourceEnabled(db, rows[1]!.id, true);
    runtime.start();
    await runtime.browserReady();
    const facts = rows.map((a) => runtime.evidence(a.id));
    expect(facts[0]?.groupId).toBe(facts[1]?.groupId);
    expect(facts[1]).toMatchObject({ phase: 'verified', access: 'pending' });
    expect(JSON.stringify(facts)).not.toContain(key);
    runtime.check(rows[0]!.id);
    runtime.check();
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(() => runtime.check('missing')).toThrow();
  } finally {
    runtime.stop();
    db.close();
  }
});

it('shares one Microsoft identity between Teams and Outlook while retaining separate service evidence', async () => {
  const db = open(':memory:');
  const key = 'work:person@example.test';
  const read = vi.fn(async () => 'verified' as const);
  const runtime = createVerificationRuntime({
    db: () => db,
    read,
    changed: vi.fn(),
    stopped: vi.fn(),
    resumed: vi.fn(),
  });
  try {
    setBrowserAccountState(db, { provider: 'microsoft', accountKey: key }, 'connected', 10);
    const teams = ensureSourceAccount(db, 'teams', key);
    const mail = ensureSourceAccount(db, 'outlook-mail', key);
    setSourceEnabled(db, teams.id, true);
    setSourceEnabled(db, mail.id, true);
    runtime.start();
    await runtime.browserReady();
    expect(runtime.evidence(teams.id)).toMatchObject({
      phase: 'verified',
      access: 'pending',
      groupId: runtime.evidence(mail.id)?.groupId,
    });
    expect(read).toHaveBeenCalledTimes(1);
    setSourceEnabled(db, mail.id, false);
    runtime.reconcile();
    await runtime.browserReady();
    expect(runtime.evidence(teams.id)?.phase).toBe('verified');
  } finally {
    runtime.stop();
    db.close();
  }
});
