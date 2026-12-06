/** Pairing hand-off from Connect to the first import. */
import { randomUUID } from 'node:crypto';
import type { WhatsappSourceAccount } from '../../../db/whatsapp/whatsappAccounts.js';
import {
  readWhatsappConfig,
  setWhatsappAccountWindow,
  whatsappWindowDays,
} from '../../../connectors/whatsapp/config.js';
import { WHATSAPP_PAIR_MESSAGES } from '../../../shared/web/whatsappPairing.js';
import { connectorStateDir } from '../../env.js';
import { HISTORY_CHATS_PER_CONNECT } from '../../whatsappSourceDriver.js';
import type { SourceModule } from '../module.js';
import { pairWhatsapp } from './pairing.js';
import { whatsappFailure } from './status.js';
import type { WhatsappRuntime } from './runtime.js';
import type { createWhatsappSending } from './sending.js';
import { PAIR_SLOT, WHATSAPP_ID } from './runtime.js';

export function createWhatsappConnection(
  r: WhatsappRuntime,
  runImport: (account: WhatsappSourceAccount, options: { sync: boolean }) => Promise<void>,
  startFollowUps: (account: WhatsappSourceAccount, historyChats: number) => void,
  sending: ReturnType<typeof createWhatsappSending>,
) {
  const { ctx, deps, runs, connectorStatus, setStatus, unlinkUnconfirmed, bootstrapping, helper, account, settle } = r;
  /**
   * Add a number or link again through a fresh store. The account is bound and shown importing once the phone links;
   * the first import runs after pairing's bootstrap sync.
   */
  const connect: SourceModule['connect'] = async (options) => {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const pairingId = randomUUID();
    if (runs.running(PAIR_SLOT)) {
      deps.sendPairing({ pairingId, state: 'failed', error: 'already-pairing' });
      return { ...(connectorStatus.get(WHATSAPP_ID) ?? settle()), error: WHATSAPP_PAIR_MESSAGES['already-pairing'] };
    }
    const config = readWhatsappConfig(connectorStateDir());
    const days =
      options?.backfillDays ??
      (options?.accountKey ? whatsappWindowDays(config, options.accountKey) : config.backfillDays);
    const abort = new AbortController();
    runs.hold(PAIR_SLOT, abort);
    let boundId: string | undefined;
    const pairing = pairWhatsapp(
      {
        ...helper(),
        db,
        now: Date.now,
        emit: deps.sendPairing,
        log: (line) => console.log(line),
        recordWindow: (key, d) => setWhatsappAccountWindow(connectorStateDir(), key, d),
        preserveStore: (id, generation) => sending.prepareWhatsappStoreRelease(id, generation, 'keep'),
        preservationContext: (id, generation) => r.sendingContext(id, 'preserve', generation),
        onBound: (a) => {
          boundId = a.id;
          bootstrapping.add(a.id);
          unlinkUnconfirmed.delete(a.id);
          setStatus(WHATSAPP_ID, 'connected');
          ctx.statusChanged?.();
        },
        ...(options?.isCurrent ? { isCurrent: options.isCurrent } : {}),
      },
      {
        pairingId,
        signal: abort.signal,
        backfillDays: days,
        ...(options?.accountKey ? { expectedKey: options.accountKey } : {}),
      },
    );
    void runs.track(PAIR_SLOT, pairing); // track returns pairing itself, awaited below
    let outcome;
    try {
      outcome = await pairing;
    } finally {
      runs.drop(PAIR_SLOT, abort);
      if (boundId) bootstrapping.delete(boundId);
    }
    if (!outcome.ok) return settle(outcome.error === 'cancelled' ? undefined : WHATSAPP_PAIR_MESSAGES[outcome.error]);
    // A Disconnect during the first sync stopped it: that account imports nothing more.
    if (options?.isCurrent && !options.isCurrent()) return settle();
    try {
      // The bootstrap sync filled the store unless it failed; a failed one needs a real sync now.
      await runImport(outcome.account, { sync: !outcome.bootstrapComplete });
    } catch (e) {
      return settle(whatsappFailure(e));
    }
    startFollowUps(account(outcome.account.id), HISTORY_CHATS_PER_CONNECT);
    return settle();
  };
  return { connect };
}
