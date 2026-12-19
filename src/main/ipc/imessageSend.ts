import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { getChatDraft } from '../../db/chat/chatDrafts';
import { writeWithoutHolding } from '../../db/writeRetry';
import { toE164 } from '../../shared/node/phone';
import type {
  ImessageBatch,
  ImessageFrozenFile,
  ImessageSendPart,
  ImessageSendTarget,
} from '../../shared/web/imessageSend';
import type { DomainHandlers } from './registry';
import type { ReaderPort } from '../workers/reader-protocol';
import type { BackfillClient } from '../workers/backfill-client';
import type { ImessageExecutionContext } from '../workers/imessageSendWorker';
import type { ParsedArgs } from '../../shared/web/ipc/contract';
import {
  acceptImessageBatch,
  authorizeImessageParts,
  completeImessageDraftIfAccepted,
  expireImessageBatchAuthorizations,
  getImessageBatch,
  getImessagePart,
  imessageAcceptedBatch,
  imessagePreparedAuthorization,
  settleImessagePart,
  validateImessageStoreBinding,
} from '../../db/imessage/imessageSendAttempts';
import { leaseImessageFiles } from '../../db/imessage/imessageSendFiles';
import {
  convertImessageReplyDraft,
  imessageSendSnapshot,
  prepareImessageDirectDraft,
} from '../../db/imessage/imessageSendSnapshot';
import { openInMessages } from '../sources/imessage/openInMessages';
import { devFixtures } from '../devFixturePort';
import { fencedRead } from './accountFence';
import { liveTestSendRefusal } from '../liveTestGuard';
import { imessageTargetAudience } from '../liveTestRecipients';
import { requestConversationImport } from '../conversationImport';

export interface ImessageSendIpcDeps {
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  backfill: () => Pick<BackfillClient, 'imessageSend' | 'inspectImessageDraftFile'>;
  context: (db: Db, accountId: string) => Promise<ImessageExecutionContext>;
  region: () => string;
  send: (name: 'onImessageSendChanged', payload: { accountId: string; batchId: string }) => void;
  localChanged?: (accountId: string) => void;
  now?: () => number;
  /** The profile folder, where the iMessage fixture records Messages handoffs instead of opening Messages (D8). */
  userData?: () => string;
  /**
   * Runs `check` on the confirmation schedule of the iMessage send owner after Messages accepts parts with a native
   * identity (confirm-sends-soon-after-send); true from `check` ends the schedule.
   */
  confirmAccepted?: (accountId: string, check: () => Promise<boolean>) => void;
}

/** Only an accepted part with a native identity can reach history through the exact identity check. */
const awaitingHistory = (part: ImessageSendPart): boolean => part.state === 'accepted' && part.nativeGuid !== null;

export function createImessageSendIpc(deps: ImessageSendIpcDeps) {
  const now = deps.now ?? Date.now;
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      throw new Error(/^[a-z][a-z0-9-]{2,63}$/.test(message) ? message : 'imessage-send-unavailable');
    }
  };
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('imessage-send-unavailable');
    return db;
  };
  const check = (ids: Array<string | null>): void => {
    for (const id of ids)
      if (
        id &&
        (getSourceAccount(need(), id).source !== 'imessage' || getSourceConnection(need(), id).phase === 'deleting')
      )
        throw new Error('imessage-account-unavailable');
  };
  const read = { need, reader: deps.reader, check, removing: 'imessage-account-unavailable' };
  const changed = (batch: ImessageBatch): void => {
    deps.send('onImessageSendChanged', { accountId: batch.accountId, batchId: batch.id });
    deps.localChanged?.(batch.accountId);
  };
  const same = (a: ImessageExecutionContext, b: ImessageExecutionContext): boolean =>
    a.accountId === b.accountId &&
    a.accountGeneration === b.accountGeneration &&
    a.storeIdentity === b.storeIdentity &&
    a.binaryPath === b.binaryPath &&
    a.chatDbPath === b.chatDbPath &&
    a.draftFileRoot === b.draftFileRoot &&
    a.region === b.region &&
    a.fixture === b.fixture;
  const live = async (context: ImessageExecutionContext): Promise<void> => {
    if (!same(context, await deps.context(need(), context.accountId))) throw new Error('imessage-send-stale');
  };
  /**
   * The live test send guard (add-personal-test-profiles D12), before a send is recorded: before a batch is accepted,
   * and before an existing batch gets a new authorization. Only a direct conversation passes; a group is refused. A
   * refusal records nothing; the draft keeps its text.
   */
  const refuseOutsideAllowlist = (target: ImessageSendTarget): void => {
    const refusal = liveTestSendRefusal({
      sourceKind: 'imessage',
      ...imessageTargetAudience(target),
      self: [],
    });
    if (refusal) throw new Error(refusal);
  };
  const execute = async (batch: ImessageBatch, context: ImessageExecutionContext): Promise<ImessageBatch> => {
    try {
      let dispatched = false;
      for (const part of batch.parts) {
        const authorizationId = imessagePreparedAuthorization(need(), part.id);
        if (!authorizationId) continue;
        await live(context);
        const result = await deps
          .backfill()
          .imessageSend({ action: 'execute', partId: part.id, authorizationId }, context);
        changed(batch);
        if (result.state !== 'accepted' && result.state !== 'observed') break;
        // The first dispatched part imports at once (messaging-polish D6): iMessage runs its ordinary check.
        if (!dispatched) {
          dispatched = true;
          requestConversationImport({
            accountId: context.accountId,
            generation: context.accountGeneration,
            source: 'imessage',
            nativeConversationId: batch.target.kind === 'conversation' ? batch.target.guid : batch.target.address,
          });
        }
      }
      await writeWithoutHolding(need(), () => completeImessageDraftIfAccepted(need(), batch.id));
    } catch (error) {
      for (const part of batch.parts) {
        try {
          if (getImessagePart(need(), part.id)?.state === 'dispatching')
            await writeWithoutHolding(need(), () =>
              settleImessagePart(
                need(),
                part.id,
                { kind: 'uncertain', errorCode: 'imessage-worker-unavailable' },
                now(),
              ),
            );
        } catch {
          /* A removing account cannot be resurrected by an error callback. */
        }
      }
      throw error;
    } finally {
      // A surviving token never makes an interrupted batch an automatic outbox.
      try {
        await writeWithoutHolding(need(), () => expireImessageBatchAuthorizations(need(), batch.id, now()));
      } catch {
        /* Deletion may have removed the journal. */
      }
      changed(batch);
    }
    const result = getImessageBatch(need(), batch.accountId, batch.id);
    if (!result) throw new Error('imessage-batch-missing');
    if (result.parts.some(awaitingHistory))
      deps.confirmAccepted?.(result.accountId, () => confirm(result.accountId, result.id));
    return result;
  };
  /**
   * One scheduled confirmation: the user's Check of each part that awaits history, through the same request path.
   * True ends the schedule: no part awaits history, the batch is gone, or the account is off or removed.
   */
  const confirm = async (accountId: string, batchId: string): Promise<boolean> => {
    const db = deps.db();
    if (!db) return true;
    try {
      if (getSourceConnection(db, accountId).enabled !== 1) return true;
    } catch {
      return true;
    }
    const awaiting = getImessageBatch(db, accountId, batchId)?.parts.filter(awaitingHistory) ?? [];
    for (const part of awaiting) await request({ action: 'check', accountId, batchId, partId: part.id });
    return !getImessageBatch(db, accountId, batchId)?.parts.some(awaitingHistory);
  };
  const perform = async (action: ParsedArgs<'imessageSendAction'>[0]): Promise<ImessageBatch | null> => {
    const db = need();
    if (action.action === 'convert-reply') {
      const draft = getChatDraft(db, action.draftId);
      if (!draft || draft.source !== 'imessage') throw new Error('imessage-draft-unavailable');
      const context = await deps.context(db, draft.accountId);
      await writeWithoutHolding(db, () => {
        validateImessageStoreBinding(db, context);
        convertImessageReplyDraft(db, action.draftId, action.revision, now());
      });
      deps.localChanged?.(context.accountId);
      return null;
    }
    if (action.action === 'accept') {
      const prior = imessageAcceptedBatch(db, action.draftId, action.revision);
      if (prior) {
        check([prior.accountId]);
        return prior;
      }
      const draft = getChatDraft(db, action.draftId);
      if (!draft || draft.source !== 'imessage' || draft.revision !== action.revision)
        throw new Error('imessage-draft-changed');
      const context = await deps.context(db, draft.accountId);
      if (draft.files.length > 20) throw new Error('imessage-too-many-files');
      const files: ImessageFrozenFile[] = [];
      for (const file of draft.files) {
        files.push(await deps.backfill().inspectImessageDraftFile(context.draftFileRoot, file.id, context.accountId));
        await live(context);
      }
      await live(context);
      refuseOutsideAllowlist(imessageSendSnapshot(db, action.draftId, action.revision, context, files).target);
      const batch = await writeWithoutHolding(db, () => {
        const snapshot = imessageSendSnapshot(db, action.draftId, action.revision, context, files);
        if (snapshot.service !== action.expectedService) throw new Error('imessage-preparation-changed');
        const accepted = acceptImessageBatch(db, snapshot, now());
        leaseImessageFiles(db, accepted.id, files);
        return authorizeImessageParts(db, accepted.id, 'send-remaining', action.requestId, now());
      });
      changed(batch);
      return execute(batch, context);
    }
    // The IPC schema already requires the acknowledgement; main refuses its absence itself too, before any
    // read or write, so no caller that skips the schema can authorize a duplicate-risk successor (D7).
    if (action.action === 'repeat-uncertain' && (action.duplicateRiskApproved as unknown) !== true)
      throw new Error('imessage-send-risk-unapproved');
    check([action.accountId]);
    const batch = getImessageBatch(db, action.accountId, action.batchId);
    if (!batch) throw new Error('imessage-batch-missing');
    if ('revision' in action && action.revision !== batch.revision) throw new Error('imessage-batch-changed');
    if ('partId' in action && !batch.parts.some((part) => part.id === action.partId))
      throw new Error('imessage-part-missing');
    const context = await deps.context(db, batch.accountId);
    if (action.action === 'check') {
      await deps.backfill().imessageSend({ action: 'check', partId: action.partId }, context);
      changed(batch);
      return getImessageBatch(db, action.accountId, action.batchId);
    }
    if (action.action !== 'cancel') refuseOutsideAllowlist(batch.target);
    const next = await writeWithoutHolding(db, () => {
      validateImessageStoreBinding(db, context);
      return authorizeImessageParts(
        db,
        batch.id,
        action.action,
        action.requestId,
        now(),
        'partId' in action ? action.partId : undefined,
      );
    });
    changed(next);
    return action.action === 'cancel' ? next : execute(next, context);
  };
  const inflight = new Map<string, Promise<ImessageBatch | null>>();
  const request = (action: ParsedArgs<'imessageSendAction'>[0]): Promise<ImessageBatch | null> => {
    const key = action.action === 'accept' ? `${action.draftId}:${action.revision}` : JSON.stringify(action);
    const previous = inflight.get(key);
    if (previous) return previous;
    const promise = safe(() => perform(action)).finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
    inflight.set(key, promise);
    return promise;
  };
  return {
    imessageStartDraft: (_event, input) =>
      safe(async () => {
        const db = need(),
          context = await deps.context(db, input.accountId);
        const address = input.address.includes('@') ? input.address.trim() : toE164(input.address, deps.region());
        if (!address) throw new Error('imessage-recipient-invalid');
        const draft = await writeWithoutHolding(db, () =>
          prepareImessageDirectDraft(db, { ...input, address }, context, now()),
        );
        deps.localChanged?.(draft.accountId);
        return draft;
      }),
    imessageSendAction: (_event, action) => request(action),
    imessageBatch: (_event, accountId, batchId) =>
      fencedRead(read, [accountId], 'getImessageBatch', accountId, batchId),
    imessageBatches: (_event, query) => fencedRead(read, [query.accountId], 'listImessageBatches', query),
    openImessageInMessages: (_event, action) =>
      safe(() => {
        // Only the dev fixture supplies a launcher (complete-uat-ws08-compose-sending D8); otherwise Messages opens.
        const userData = deps.userData?.();
        const kind = action.kind === 'new-group' ? 'group' : action.kind;
        const launch = userData ? devFixtures()?.messagesLauncher(userData, kind) : undefined;
        return openInMessages(need(), action, launch ? { launch } : {});
      }),
  } satisfies DomainHandlers;
}
