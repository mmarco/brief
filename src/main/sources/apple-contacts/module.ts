/**
 * Apple Contacts source cards (master increment 7): Connect, Cancel, boot
 * resume, the scheduled check and the journaled keep/delete Disconnect, moved
 * out of src/main/index.ts (task 11.4). The account is the unified local
 * Contacts store; only explicit activation resumes it, and a macOS grant or a
 * legacy row never does.
 */
import { sourceCapabilities } from '../../platform/capabilities';
import { shell } from 'electron';
import { loadNative, type NativeContacts } from '../../../connectors/apple-contacts/native/index.js';
import { requestContactsAccess } from '../../../connectors/apple-contacts/permission.js';
import {
  appleContactsAccounts as readAppleContactsAccounts,
  settleAppleContactsDeletion,
} from '../../../db/apple/appleContactsLifecycle.js';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts.js';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, APPLE_CONTACTS_REAL_ACCOUNT } from '../../appleContactsSourceDriver.js';
import { devFixtures, type ContactsFixtureScenario } from '../../devFixturePort.js';
import { phoneRegion, prefsPath } from '../../env.js';
import { readPrefs, updatePrefs } from '../../prefs-store.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { runScheduledCheck, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { NATIVE_BINDING_UNAVAILABLE, failureRow } from '../status.js';
import {
  CONTACTS_CLEANUP_PENDING,
  CONTACTS_GRANT_NEEDED,
  CONTACTS_IMPORT_CANCELLED,
  CONTACTS_NOT_ENABLED,
  CONTACTS_REIMPORT_NEEDED,
} from './status.js';

/**
 * BRIEF_CONTACTS_FIXTURE mounts a fake address book in place of
 * Contacts.framework (docs/designs/contact-docs.md §4.11). Dev only, like the
 * Gmail fixture: a packaged build always reads the real Address Book.
 */
export function contactsFixtureOn(): boolean {
  return (devFixtures()?.contactsScenario() ?? null) !== null;
}

/** The fixture part of a Contacts run's source model; an import and a scheduled check read the same book. */
function fixtureModel(): { fixture: boolean; fixtureScenario?: ContactsFixtureScenario } {
  const scenario = devFixtures()?.contactsScenario() ?? null;
  return scenario === null ? { fixture: false } : { fixture: true, fixtureScenario: scenario };
}

let cachedNative: NativeContacts | null = null;
export function safeLoadNative(platform: string = process.platform): NativeContacts | null {
  if (!sourceCapabilities(platform).nativeApple) return null;
  if (cachedNative) return cachedNative;
  const fixtures = devFixtures();
  if (fixtures?.contactsScenario()) {
    cachedNative = fixtures.contactsNative();
    return cachedNative;
  }
  try {
    cachedNative = loadNative();
    return cachedNative;
  } catch (err) {
    // Native binding missing or wrong ABI. The connector status pill
    // surfaces this; the rest of Brief still works.
    console.warn('[main] apple-contacts native binding unavailable:', (err as Error).message);
    return null;
  }
}

/** What the Contacts deletion needs from the backfill worker. */
export interface ContactsWorker {
  projectContacts(region: string): Promise<{ status: string }>;
}

export function createAppleContactsSource(ctx: SourceContext, worker: ContactsWorker) {
  const { runs, setStatus } = ctx;
  const accounts = (): ReturnType<typeof readAppleContactsAccounts> =>
    ctx.db ? readAppleContactsAccounts(ctx.db) : [];
  const accountKey = (): string => (contactsFixtureOn() ? APPLE_CONTACTS_FIXTURE_ACCOUNT : APPLE_CONTACTS_REAL_ACCOUNT);
  const anyEnabled = (): boolean => accounts().some((a) => getSourceConnection(ctx.db!, a.id).enabled);

  async function runBackfill(activate: boolean, isCurrent?: () => boolean): Promise<void> {
    {
      const joined = runs.running('apple-contacts');
      if (joined) await joined;
    }
    if (isCurrent && !isCurrent()) throw new Error('source-disconnected');
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const key = accountKey();
    if (readAppleContactsAccounts(db).some((a) => a.cleanup_phase !== 'idle'))
      throw new Error(CONTACTS_CLEANUP_PENDING);
    const account = activate
      ? ensureSourceAccount(db, 'apple-contacts', key)
      : accounts().find((a) => a.account_key === key);
    if (!account) throw new Error(CONTACTS_REIMPORT_NEEDED);
    const connection = activate ? setSourceEnabled(db, account.id, true) : getSourceConnection(db, account.id);
    if (!connection.enabled || connection.phase !== 'idle') throw new Error(CONTACTS_NOT_ENABLED);
    const abort = new AbortController();
    runs.hold('apple-contacts', abort);
    const run = runs.track(
      'apple-contacts',
      (async () => {
        await ctx.backfill(
          {
            kind: 'apple-contacts',
            sourceModel: {
              accountId: account.id,
              generation: connection.generation,
              ...fixtureModel(),
            },
          },
          abort.signal,
        );
        abort.signal.throwIfAborted();
        if (getSourceConnection(db, account.id).generation !== connection.generation) return;
        setStatus('apple-contacts', 'connected');
      })(),
    );
    try {
      await run;
    } finally {
      runs.drop('apple-contacts', abort);
    }
  }

  const module: SourceModule = {
    kind: 'apple-contacts',
    boot: 'planned',

    async connect(options) {
      const id = 'apple-contacts';
      console.log('[contacts-connect] start; native=resolving');
      const native = safeLoadNative();
      if (!native) {
        console.error('[contacts-connect] native binding unavailable');
        return setStatus(id, 'error', NATIVE_BINDING_UNAVAILABLE);
      }
      console.log(`[contacts-connect] pre-status=${native.getAuthStatus()}`);
      let result: Awaited<ReturnType<typeof requestContactsAccess>>;
      if (contactsFixtureOn()) {
        // The fake address book needs no grant; never touch node-mac-permissions
        // in a fixture run.
        updatePrefs(prefsPath(), { permissions: { contacts: 'granted' } });
        result = 'granted';
      } else {
        result = await requestContactsAccess({
          writePerms: (state) => updatePrefs(prefsPath(), { permissions: { contacts: state } }),
          openExternal: (url) => {
            void shell.openExternal(url);
          },
        });
      }
      if (options?.isCurrent && !options.isCurrent()) return setStatus('apple-contacts', 'not-connected');
      console.log(`[contacts-connect] post-status=${native.getAuthStatus()} mapped=${result}`);
      if (result === 'denied') return setStatus(id, 'permission-denied');
      // Explicit source activation; canonical Contacts remain untouched.
      try {
        await runBackfill(true, options?.isCurrent);
        return setStatus(id, 'connected');
      } catch (err) {
        if (!anyEnabled()) return setStatus(id, 'not-connected', CONTACTS_IMPORT_CANCELLED);
        return setStatus(id, 'error', (err as Error).message);
      }
    },

    cancel() {
      const db = ctx.db;
      if (db)
        for (const account of readAppleContactsAccounts(db))
          if (account.enabled) setSourceEnabled(db, account.id, false);
      runs.abort('apple-contacts');
      return setStatus('apple-contacts', 'not-connected', CONTACTS_IMPORT_CANCELLED);
    },

    /**
     * Boot. Contacts resumes only through the enabled source account of this
     * launch's store, with the binding loaded and the grant saved; otherwise
     * the row says why.
     */
    async resume(plan) {
      if (!ctx.db) return;
      const native = safeLoadNative();
      const enabled = accounts().some(
        (a) => a.account_key === accountKey() && getSourceConnection(ctx.db!, a.id).enabled,
      );
      if (enabled && plan.includes('apple-contacts')) {
        try {
          await runBackfill(false);
        } catch (e) {
          const row = failureRow(e, String(e));
          setStatus('apple-contacts', row.status, row.message);
        }
      } else if (!native) setStatus('apple-contacts', 'error', NATIVE_BINDING_UNAVAILABLE);
      else if (enabled && readPrefs(prefsPath()).permissions.contacts !== 'granted')
        setStatus('apple-contacts', 'permission-denied', CONTACTS_GRANT_NEEDED);
      else if (!enabled) setStatus('apple-contacts', 'not-connected');
    },

    runScheduled(accountId, generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const result = await ctx.backfill(
          { kind: 'apple-contacts', sourceModel: { accountId, generation, ...fixtureModel() } },
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      });
    },

    retention: {
      async quiesce() {
        await ctx.stopScheduled(`${module.kind}:`);
        runs.abort('apple-contacts');
        await runs.settle('apple-contacts');
      },
      release(_mode, replay) {
        if (!replay) updatePrefs(prefsPath(), { permissions: { contacts: 'unprompted' } });
      },
      async cleanupFiles() {
        /* Contacts copies no bytes. */
      },
      /**
       * Deleted cards leave tombstones for the Contact projection; the deletion
       * is final only once it has removed their associations. Until then it
       * stays pending, and boot replays it rather than leaving ghost people.
       */
      async settle(accountId) {
        if (!ctx.db) throw new Error('DB not open');
        await settleAppleContactsDeletion(ctx.db, accountId, () => worker.projectContacts(phoneRegion()));
      },
    },
  };

  return { module, anyEnabled };
}
