/** Pairing hand-off from Connect to the first import. */
import {
  activateWhatsapp,
  whatsappAccountByKey,
  whatsappAccounts,
  whatsappNumber,
  type WhatsappSourceAccount,
} from '../../../db/whatsapp/whatsappAccounts.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import {
  readWhatsappConfig,
  setWhatsappAccountWindow,
  whatsappWindowDays,
} from '../../../connectors/whatsapp/config.js';
import { WHATSAPP_PAIR_MESSAGES, type WhatsappPairError } from '../../../shared/web/whatsappPairing.js';
import { connectorStateDir } from '../../env.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { HISTORY_CHATS_PER_CONNECT } from '../../whatsappSourceDriver.js';
import type { SourceModule } from '../module.js';
import type { WhatsappRuntime } from './runtime.js';
import { PAIR_SLOT, WHATSAPP_ID } from './runtime.js';

export function createWhatsappConnection(
  r: WhatsappRuntime,
  runImport: (account: WhatsappSourceAccount, options: { sync: boolean }) => Promise<void>,
  startFollowUps: (account: WhatsappSourceAccount, historyChats: number) => void,
) {
  const { ctx, deps, runs, connectorStatus, setStatus, account, settle } = r;

  /**
   * Add WhatsApp account, Reconnect and Sign in again on the browser path (add-browser-session-sources task 9.2). Only
   * the user's choice starts it. The user pairs in the visible Brief-owned window by scanning WhatsApp Web's own code
   * (D3); Brief shows no code of its own and types nothing. The paired number is the account (whatsapp-linked-device "A
   * WhatsApp account is the phone number paired in the Brief-owned browser"). A second number gets the limit refusal
   * before any window opens (D2), and Reconnect with another number is refused: the sign-in removes the unused session's
   * site data (D11).
   */
  const connect: SourceModule['connect'] = async (options) => {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const port = deps.browser;
    const fail = (error: WhatsappPairError): ConnectorState => settle(WHATSAPP_PAIR_MESSAGES[error]);
    if (runs.running(PAIR_SLOT))
      return { ...(connectorStatus.get(WHATSAPP_ID) ?? settle()), error: WHATSAPP_PAIR_MESSAGES['already-pairing'] };
    const config = readWhatsappConfig(connectorStateDir());
    // A linked session that the user chose after `several-signed-in` binds with no window, as a new number (D3).
    const chosenKey = options?.chooseSignedIn && options.accountKey ? options.accountKey : null;
    const expectedKey = chosenKey ? null : (options?.accountKey ?? null);
    const days = options?.backfillDays ?? (expectedKey ? whatsappWindowDays(config, expectedKey) : config.backfillDays);
    // The accounts whose binding is already the browser's: signing in again keeps it, and its generation. A number
    // in sign-in-again was connected on the earlier path (the upgrade pass, D9): its binding is the helper's.
    const browserBound = new Set(
      whatsappAccounts(db)
        .filter((a) => {
          const state = port.state(a.account_key);
          return state !== null && state !== 'sign-in-again';
        })
        .map((a) => a.account_key),
    );
    const abort = new AbortController();
    runs.hold(PAIR_SLOT, abort);
    const work = (async (): Promise<{ state: ConnectorState; account?: WhatsappSourceAccount }> => {
      const result = await port.signIn(
        chosenKey
          ? {
              provider: 'whatsapp',
              mode: 'choose',
              expected: { provider: 'whatsapp', accountKey: chosenKey },
              signal: abort.signal,
            }
          : expectedKey
            ? {
                provider: 'whatsapp',
                mode: 'reconnect',
                expected: { provider: 'whatsapp', accountKey: expectedKey },
                signal: abort.signal,
              }
            : { provider: 'whatsapp', mode: 'connect', signal: abort.signal },
      );
      // A result that links no number writes no sentence: the connect block states its outcome from the sign-in
      // progress (clarify-source-connection-settings D2). A wrong number at Reconnect is not used; the account and its
      // records stay as they were. 2 or more linked sessions from before the window, none new (D3): Brief does not
      // choose a number, and Settings offers them in the signed-in chooser. Exactly 1 such session binds at once (owner
      // decision of 2026-12-08).
      if (abort.signal.aborted || (result.kind !== 'signed-in' && result.kind !== 'already-connected'))
        return { state: settle() };
      const key = result.identity.accountKey;
      // A number that is connected already and was not asked for again is refused.
      if (result.kind === 'already-connected' && expectedKey !== key) return { state: settle() };
      if (options?.isCurrent && !options.isCurrent()) return { state: settle() };
      const e164 = whatsappNumber(key);
      const held = whatsappAccountByKey(db, key);
      const keepsBinding = !!held && browserBound.has(key);
      let bound: WhatsappSourceAccount;
      try {
        setWhatsappAccountWindow(connectorStateDir(), key, days);
        // A first sign-in on the browser path makes a new binding: a new epoch and a new generation, so the page's
        // records import into a new generation and the earlier records stay (D9 step 4).
        bound = activateWhatsapp(db, {
          e164,
          rebind: !keepsBinding,
          ownJid: `${e164.slice(1)}@s.whatsapp.net`,
          lowerBound: Date.now() - days * 86_400_000,
          now: Date.now(),
        });
      } catch (e) {
        const code = (e as { code?: string }).code ?? '';
        return { state: fail(/cleanup|retention|deleting/.test(code) ? 'cleanup-pending' : 'failed') };
      }
      setStatus(WHATSAPP_ID, 'connected');
      ctx.statusChanged?.();
      return { state: settle(), account: bound };
    })();
    void runs.track(PAIR_SLOT, work);
    let outcome: { state: ConnectorState; account?: WhatsappSourceAccount };
    try {
      outcome = await work;
    } finally {
      runs.drop(PAIR_SLOT, abort);
    }
    if (!outcome.account) return outcome.state;
    if (options?.isCurrent && !options.isCurrent()) return settle();
    // The first import reads the due chats in batches until none is due: about 70 minutes for 241 chats on a real
    // account. Connect returns once the number is bound and importing; history and media start after that import (real
    // app re-run 2026-12-07).
    const bound = outcome.account;
    void runImport(bound, { sync: true }).then(
      () => {
        // Disconnect or quit can remove the account or close the database while the first import runs.
        try {
          startFollowUps(account(bound.id), HISTORY_CHATS_PER_CONNECT);
        } catch (e) {
          console.warn('[whatsapp] follow-ups not started:', describeSyncError(e));
        }
      },
      (e: unknown) => {
        console.warn('[whatsapp] first import paused:', describeSyncError(e));
        // No row text in memory: the row reads the run's outcome from the sync status (make-source-imports-resilient
        // D10), so a later check that imports clears it.
        settle();
      },
    );
    return settle();
  };
  return { connect };
}
