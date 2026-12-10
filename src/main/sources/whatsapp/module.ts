/** WhatsApp source composition. Each collaborator receives the same runtime explicitly. */
import type { SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { createWhatsappChecks } from './checks.js';
import { createWhatsappConnection } from './connection.js';
import { createWhatsappDisconnect } from './disconnect.js';
import { createWhatsappFiles } from './files.js';
import { createWhatsappRuntime, PAIR_SLOT, WHATSAPP_ID, slot, type WhatsappSourceDeps } from './runtime.js';
import { createWhatsappSending } from './sending.js';
import { createWhatsappReacting } from './reacting.js';
import { phoneRegion } from '../../env.js';
import { enabledWhatsappAccounts } from '../../../db/whatsapp/whatsappAccounts.js';

export { WHATSAPP_ID, whatsappStoresRoot, type WhatsappSourceDeps } from './runtime.js';

export function createWhatsappSource(ctx: SourceContext, deps: WhatsappSourceDeps) {
  const r = createWhatsappRuntime(ctx, deps);
  const sending = createWhatsappSending({
    db: () => ctx.db,
    accounts: () => (ctx.db ? enabledWhatsappAccounts(ctx.db).map((a) => a.id) : []),
    activeContext: (id) => r.sendingContext(id, 'active'),
    recoverAccount: (context, input) => {
      if (!deps.recoverAccount) throw new Error('whatsapp-send-recovery-unavailable');
      return deps.recoverAccount(context, input);
    },
  });
  // The WhatsApp reaction writer (add-emoji-reactions-and-picker D4): registered for the IPC handler while this
  // source runs; its work runs on the backfill worker in the account's WhatsApp lane.
  const reacting = createWhatsappReacting({
    db: () => ctx.db,
    context: (accountId) => {
      const context = r.sendingContext(accountId, 'active');
      return context ? { ...context, region: phoneRegion() } : null;
    },
    execute: (work, context, signal) => {
      if (!deps.reactWork) throw new Error('whatsapp-react-unavailable');
      return deps.reactWork(work, context, signal);
    },
    announce: (recordId) => deps.reactionWriters?.announce(recordId),
    published: (accountId) => deps.announceSourceChange?.(accountId),
  });
  const unregisterReactions =
    deps.reactionWriters && deps.reactWork ? deps.reactionWriters.register(reacting.writer) : () => undefined;
  const files = createWhatsappFiles(r);
  const checks = createWhatsappChecks(r, files.startFiles);
  const connection = createWhatsappConnection(r, checks.runImport, checks.startFollowUps);
  const disconnect = createWhatsappDisconnect(r);
  let recoveryStarted = false;
  let stopping = false;
  const module: SourceModule = {
    kind: 'whatsapp',
    boot: 'detached',
    connect: connection.connect,
    /** No account: stop pairing. An account: stop its import, history and downloads. */
    cancel(accountId) {
      if (accountId === undefined) r.runs.abort(PAIR_SLOT);
      else r.runs.abortPrefix(slot(accountId));
      return r.connectorStatus.get(WHATSAPP_ID) ?? r.settle();
    },
    resume: checks.resume,
    runScheduled: async (accountId, generation, executionKey) => {
      const result = await checks.runScheduled(accountId, generation, executionKey);
      // A completed check of the account: its not-confirmed reactions are settled by what the check read (D4).
      if (result.state === 'completed') reacting.afterCheck(accountId);
      return result;
    },
    afterReplay: async () => {
      await disconnect.afterReplay();
      // Capture the launch-held cutoff immediately; local reconciliation runs off the boot path.
      if (!recoveryStarted) {
        recoveryStarted = true;
        const cutoff = Date.now();
        void sending
          .recoverWhatsappSending({ cutoff, batchLimit: 50, networkChecksPerAccount: 4 })
          .catch(() => console.warn('[whatsapp] local send recovery pending'));
        // Reaction recovery: never-claimed requests settle at once; the ledger reads it starts are not awaited.
        void reacting.recover(cutoff).catch(() => {
          if (!stopping) console.warn('[whatsapp] reaction recovery unavailable');
        });
      }
    },
    stop: async () => {
      stopping = true;
      unregisterReactions();
      await reacting.stop();
      await disconnect.stop();
    },
    statusExtras: (facts) => ({ accounts: r.accountRows(facts) }),
    retention: {
      ...disconnect.retention,
      quiesce: async (accountId) => {
        await reacting.stop(accountId);
        await disconnect.retention?.quiesce?.(accountId);
      },
    },
  };
  return {
    module,
    retryDownloads: files.retryDownloads,
    accountRows: r.accountRows,
    /** The reaction writer's quiesce (tests wait on it). */
    reactions: { quiesce: reacting.quiesce },
    /**
     * The browser part of a send context (add-browser-session-sources task 9.5): `{ browser: null }` while the
     * account's session is not connected.
     */
    sendBrowser: (accountId: string) => ({ browser: r.sendingContext(accountId, 'active')?.browser ?? null }),
  };
}
