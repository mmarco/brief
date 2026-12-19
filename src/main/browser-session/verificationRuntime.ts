import { randomUUID } from 'node:crypto';
import { localConnectionChecks } from '../localConnectionChecks';
import { browserAccount } from '../../db/browser/browserAccounts';
import { sourceSyncBase } from '../../db/source/sourceSyncStatus';
import { failureCategory } from '../../shared/web/sourceFailureCodes';
import type { ConnectionEvidence } from '../../shared/web/sourceSyncStatus';
import { waitForFirstPass } from '../connectionFirstPass';
import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import {
  clearSourceSyncWarningIfUnchanged,
  currentSourceSyncReconnectWarning,
  type SourceSyncHealth,
} from '../../db/source/sourceSyncSchedule';
import type { SourceKind } from '../../source/contract';

import {
  createConnectionVerification,
  type VerificationIdentity,
  type VerificationOutcome,
  type VerificationStatus,
} from './connectionVerification';
import {
  verificationProvider,
  verificationIdentities,
  verificationIdentity,
  verificationStatusFor,
  verificationWarnings,
} from './verificationAccount';

interface VerificationRuntimeDeps {
  reconcileTabs?(): void;
  db(): Db | undefined;
  read(identity: VerificationIdentity, signal: AbortSignal): Promise<VerificationOutcome>;
  changed(): void;
  stopped(identity: VerificationIdentity, outcome: 'sign-in-needed' | 'needs-update'): void;
  resumed(identity: VerificationIdentity): void;
  online?(): boolean;
  messagesPath?(): string | null;
}

export interface VerificationRuntime {
  start(): void;
  check(accountId?: string): void;
  evidence(accountId: string): ConnectionEvidence | undefined;
  browserReady(): Promise<void>;
  reconcile(): void;
  wake(): void;
  activity(source: SourceKind, accountId: string, generation: number, completedAt: number): void;
  verificationFor(source: SourceKind, accountKey: string, accountId: string): VerificationStatus | undefined;
  stop(): void;
}

const keyOf = (identity: VerificationIdentity): string => `${identity.provider}\u0000${identity.accountKey}`;

export function createVerificationRuntime(deps: VerificationRuntimeDeps): VerificationRuntime {
  const lifecycle = new AbortController();
  let releaseBrowser: (() => void) | undefined;
  let networkTimer: ReturnType<typeof setInterval> | null = null;
  let wasOnline = true;
  const browserReady = new Promise<void>((resolve) => {
    releaseBrowser = resolve;
  });
  const evidence = new Map<string, { generation: VerificationIdentity['generation']; warnings: SourceSyncHealth[] }>();
  const warned = new Map<string, string>();
  const groups = new Map<string, string>();
  const local = localConnectionChecks(deps.db, deps.changed, deps.messagesPath);
  function cooldown(identity: VerificationIdentity) {
    const db = deps.db();
    if (!db) return 0;
    let until = 0;
    for (const row of sourceSyncBase(db, Date.now())) {
      if (
        !row.enabled ||
        !row.errorCode ||
        failureCategory(row.errorCode) !== 'rate-limited' ||
        verificationProvider(row.source) !== identity.provider
      )
        continue;
      if (getSourceAccount(db, row.accountId).account_key === identity.accountKey)
        until = Math.max(until, row.nextEligibleAt ?? 0);
    }
    return until;
  }
  const queue = createConnectionVerification({
    cooldown,
    list: () => {
      const db = deps.db();
      return db ? verificationIdentities(db) : [];
    },
    verify: async (identity, signal) => {
      await browserReady;
      if (signal.aborted || deps.online?.() === false) return 'unavailable';
      const db = deps.db();
      if (!db || verificationIdentity(db, identity.provider, identity.accountKey)?.generation !== identity.generation)
        return 'unavailable';
      evidence.set(keyOf(identity), {
        generation: identity.generation,
        warnings: verificationWarnings(db, identity.provider, identity.accountKey),
      });
      return deps.read(identity, signal);
    },
    onResult: (identity, outcome) => {
      const key = keyOf(identity);
      const captured = evidence.get(key);
      evidence.delete(key);
      const db = deps.db();
      if (!db || verificationIdentity(db, identity.provider, identity.accountKey)?.generation !== identity.generation)
        return;
      if (outcome === 'verified') {
        let cleared = false;
        if (captured?.generation === identity.generation)
          for (const warning of captured.warnings) cleared = clearSourceSyncWarningIfUnchanged(db, warning) || cleared;
        if (cleared) deps.resumed(identity);
      } else if (outcome === 'sign-in-needed' || outcome === 'needs-update') {
        deps.stopped(identity, outcome);
      }
    },
    changed: deps.changed,
  });

  function verificationFor(source: SourceKind, accountKey: string, accountId: string): VerificationStatus | undefined {
    const db = deps.db();
    if (!db) return undefined;
    const current = verificationStatusFor(db, source, accountKey, accountId, (identity) => queue.status(identity));
    if (current !== 'verified') return current;
    const warning = currentSourceSyncReconnectWarning(db, accountId);
    const provider = verificationProvider(source);
    if (!warning) {
      warned.delete(accountId);
      return current;
    }
    const identity = provider && verificationIdentity(db, provider, accountKey);
    if (!identity) return undefined;
    const fingerprint = JSON.stringify([
      identity.generation,
      warning.generation,
      warning.error_code,
      warning.failed_at,
      warning.last_attempt_at,
      warning.failure_count,
    ]);
    if (warned.get(accountId) !== fingerprint) {
      warned.set(accountId, fingerprint);
      queue.invalidate(identity);
      queue.reconcile();
    }
    return queue.status(identity) ?? 'unavailable';
  }

  return {
    start() {
      queue.start();
      if (deps.online && networkTimer === null) {
        wasOnline = deps.online();
        networkTimer = setInterval(() => {
          const online = deps.online?.() ?? true;
          if (online && !wasOnline) queue.wake();
          wasOnline = online;
        }, 30_000);
      }
    },
    browserReady() {
      deps.reconcileTabs?.();
      queue.reconcile();
      releaseBrowser?.();
      releaseBrowser = undefined;
      return waitForFirstPass([queue.firstPass(), ...local.run()], lifecycle.signal);
    },
    reconcile: () => {
      if (!releaseBrowser) deps.reconcileTabs?.();
      queue.reconcile();
      void Promise.allSettled(local.run(undefined, true));
    },
    wake: () => {
      if (!releaseBrowser) deps.reconcileTabs?.();
      queue.wake();
      void Promise.allSettled(local.run());
    },
    check(id) {
      const db = deps.db();
      if (!db || lifecycle.signal.aborted) throw Error('Connection checks unavailable');
      if (id !== undefined) {
        const account = getSourceAccount(db, id);
        const connection = getSourceConnection(db, id);
        if (!connection.enabled || connection.phase !== 'idle') throw Error('Inactive account');
        const provider = verificationProvider(account.source);
        if (provider) {
          const identity = verificationIdentity(db, provider, account.account_key);
          if (!identity) throw Error('Account needs attention');
          queue.check(identity);
          return;
        }
      } else queue.check();
      void Promise.allSettled(local.run(id));
      deps.changed();
    },
    evidence(id) {
      const db = deps.db();
      if (!db) return undefined;
      const account = getSourceAccount(db, id);
      const connection = getSourceConnection(db, id);
      if (!connection.enabled || connection.phase !== 'idle') return undefined;
      const generation = String(connection.generation);
      const provider = verificationProvider(account.source);
      if (!provider) {
        const last = local.get(id);
        if (last?.generation === generation) return last;
        return { groupId: id, generation, phase: 'checking', verifiedAt: null, retryAt: null, access: 'pending' };
      }
      const accountKey = account.account_key;
      const key = keyOf({ provider, accountKey, generation });
      const groupId = groups.get(key) ?? randomUUID();
      groups.set(key, groupId);
      const identity = verificationIdentity(db, provider, accountKey);
      const state = browserAccount(db, { provider, accountKey })?.state;
      const status = identity ? verificationFor(account.source, accountKey, id) : null;
      const timing = identity ? queue.timing(identity) : undefined;
      const phase: ConnectionEvidence['phase'] =
        state === 'needs-update'
          ? 'needs-update'
          : state === 'sign-in-needed' || state === 'sign-in-again'
            ? 'sign-in-needed'
            : deps.online?.() === false
              ? 'offline'
              : status === 'verified'
                ? 'verified'
                : status === 'unavailable' || timing?.retryAt
                  ? 'waiting'
                  : identity
                    ? 'checking'
                    : 'unavailable';
      return {
        groupId,
        generation,
        phase,
        verifiedAt: timing?.verifiedAt ?? null,
        retryAt: timing?.retryAt ?? null,
        ...(timing?.retryAt && status === 'checking' ? { waitReason: 'busy' as const } : {}),
        access: 'pending',
      };
    },
    activity(source, accountId, generation, completedAt) {
      const db = deps.db();
      const provider = verificationProvider(source);
      if (!db || !provider) return;
      let account: ReturnType<typeof getSourceAccount>;
      let connection: ReturnType<typeof getSourceConnection>;
      try {
        account = getSourceAccount(db, accountId);
        connection = getSourceConnection(db, accountId);
      } catch {
        return;
      }
      if (
        account.source !== source ||
        connection.generation !== generation ||
        !connection.enabled ||
        connection.phase !== 'idle'
      )
        return;
      const identity = verificationIdentity(db, provider, account.account_key);
      if (!identity) return;
      evidence.set(keyOf(identity), {
        generation: identity.generation,
        warnings: verificationWarnings(db, provider, account.account_key).filter(
          (warning) => warning.failed_at !== null && warning.failed_at < completedAt,
        ),
      });
      queue.activity(identity);
    },
    verificationFor,
    stop() {
      local.clear();
      groups.clear();
      lifecycle.abort();
      queue.stop();
      if (networkTimer !== null) clearInterval(networkTimer);
      networkTimer = null;
      evidence.clear();
      warned.clear();
      releaseBrowser?.();
      releaseBrowser = undefined;
    },
  };
}
