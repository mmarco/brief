import { randomUUID } from 'node:crypto';
import type { Db } from '../../db';
import { CHAT_CAPABILITIES } from '../../shared/web/chat';
import { chatDraftRow, getChatDraft } from '../../db/chat/chatDrafts';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { getWhatsappBatch } from '../../db/whatsapp/whatsappSendReads';
import { acceptWhatsappSend } from '../../db/whatsapp/whatsappSendAttempts';
import {
  whatsappAcceptedBatchId,
  whatsappBatchLocation,
  whatsappOperationLocation,
  whatsappPreparedAuthorization,
} from '../../db/whatsapp/whatsappSendActionLookup';
import { whatsappFilePreviewSnapshot, whatsappSendSnapshot } from '../../db/whatsapp/whatsappSendSnapshot';
import {
  authorizeWhatsappRemaining,
  cancelWhatsappRemaining,
  resolveWhatsappGroupUncertainty,
  retryWhatsappOperation,
} from '../../db/whatsapp/whatsappSendSuccessors';
import {
  bindWhatsappChosenGroupDraft,
  bindWhatsappCreatedGroupDraft,
  createWhatsappHeldDraft,
  createWhatsappPendingDraft,
  saveWhatsappPendingDraft,
} from '../../db/whatsapp/whatsappPreparedDraft';
import { writeWithoutHolding } from '../../db/writeRetry';
import type {
  WhatsappBatch,
  WhatsappFrozenFile,
  WhatsappSendAction,
  WhatsappSendResult,
} from '../../shared/web/whatsappSend';
import { whatsappSendPreview } from '../../shared/web/whatsappCompose';
import { validateWhatsappSend, verifyWhatsappRecipients } from '../whatsappSendValidation';
import type { BackfillClient } from '../workers/backfill-client';
import type { ReaderPort } from '../workers/reader-protocol';
import type { WhatsappExecutionContext } from '../workers/whatsappSendWorker';
import { fencedRead } from './accountFence';
import { liveTestSendRefusal } from '../liveTestGuard';
import { whatsappChatAudience } from '../liveTestRecipients';
import { requestConversationImport } from '../conversationImport';
import type { SendEvent } from './events';
import type { DomainHandlers } from './registry';

export interface WhatsappSendIpcDeps {
  db(): Db | undefined;
  reader(): ReaderPort;
  backfill(): BackfillClient;
  context(db: Db, accountId: string): WhatsappExecutionContext;
  region(): string;
  send: SendEvent;
  now?: () => number;
}

export function createWhatsappSendIpc(deps: WhatsappSendIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('whatsapp-send-unavailable');
    return db;
  };
  const checkRead = (ids: Array<string | null>): void => {
    for (const id of ids) {
      if (!id) continue;
      const account = getSourceAccount(need(), id);
      const connection = getSourceConnection(need(), id);
      if (account.source !== 'whatsapp' || connection.phase === 'deleting')
        throw new Error('whatsapp-send-account-unavailable');
    }
  };
  const read = { need, reader: deps.reader, check: checkRead, removing: 'chat-account-removing' };
  const binding = (accountId: string): WhatsappExecutionContext => deps.context(need(), accountId);
  const same = (a: WhatsappExecutionContext, b: WhatsappExecutionContext): boolean =>
    a.accountId === b.accountId &&
    a.accountJid === b.accountJid &&
    a.accountGeneration === b.accountGeneration &&
    a.storeBinding === b.storeBinding &&
    a.storeDir === b.storeDir;
  const changed = (accountId: string, batchId: string): void =>
    deps.send('onWhatsappSendChanged', { accountId, batchId });
  const inflight = new Map<string, Promise<WhatsappSendResult>>();
  const previewInflight = new Map<string, { revision: number; promise: Promise<WhatsappSendResult> }>();
  const previews = new Map<
    string,
    {
      draftId: string;
      revision: number;
      context: WhatsappExecutionContext;
      files: string;
      expiresAt: number;
    }
  >();
  const inspectFiles = async (draftId: string, context: WhatsappExecutionContext): Promise<WhatsappFrozenFile[]> => {
    const draft = getChatDraft(need(), draftId);
    if (!draft || draft.source !== 'whatsapp' || draft.accountId !== context.accountId)
      throw new Error('whatsapp-send-draft-changed');
    if (draft.files.length > 20) throw new Error('too-many-whatsapp-files');
    const inspected: WhatsappFrozenFile[] = [];
    for (const file of draft.files) {
      if (chatDraftRow(need(), draftId)?.revision !== draft.revision || !same(context, binding(context.accountId)))
        throw new Error('whatsapp-send-stale');
      const result = await deps
        .backfill()
        .chatDraftFiles(
          { action: 'inspect-whatsapp', fileId: file.id, accountId: context.accountId },
          context.draftFileRoot,
        );
      if (!result.file || result.file.id !== file.id) throw new Error('whatsapp-file-not-ready');
      inspected.push(result.file);
    }
    const current = getChatDraft(need(), draftId);
    if (
      !same(context, binding(context.accountId)) ||
      !current ||
      current.revision !== draft.revision ||
      current.files.length !== draft.files.length ||
      current.files.some((file, index) => file.id !== draft.files[index]?.id)
    )
      throw new Error('whatsapp-send-stale');
    return inspected;
  };

  /**
   * The live test send guard (add-personal-test-profiles D12), before a send is recorded: before a batch is accepted,
   * before a retry or repeat makes a successor, and before Send remaining authorizes a part. Only a direct chat passes;
   * a group, a new group and every other chat is refused. A refusal records nothing; the draft keeps its text.
   */
  const refuseOutsideAllowlist = (targetJid: string | null, context: WhatsappExecutionContext): void => {
    const refusal = liveTestSendRefusal({
      sourceKind: 'whatsapp',
      ...whatsappChatAudience(targetJid),
      self: [context.accountJid],
    });
    if (refusal) throw new Error(refusal);
  };

  /**
   * After the first part of a batch is dispatched, the chat imports at once (messaging-polish D6). A created group
   * names its chat only once its creation is bound, so the batch is read again.
   */
  const importChat = (batch: WhatsappBatch, context: WhatsappExecutionContext): void => {
    const targetJid = getWhatsappBatch(need(), context.accountId, batch.id)?.targetJid ?? batch.targetJid;
    if (targetJid)
      requestConversationImport({
        accountId: context.accountId,
        generation: context.accountGeneration,
        source: 'whatsapp',
        nativeConversationId: targetJid,
      });
  };
  const execute = async (batch: WhatsappBatch, context: WhatsappExecutionContext): Promise<WhatsappSendResult> => {
    let dispatched = false;
    for (const part of batch.operations) {
      const authorizationId = whatsappPreparedAuthorization(need(), part.id);
      if (!authorizationId) break;
      const outcome = await deps
        .backfill()
        .whatsappSend({ action: 'execute', operationId: part.id, authorizationId }, context);
      if (part.kind === 'create-group' && outcome.state === 'sent') {
        if (!same(context, binding(context.accountId))) throw new Error('whatsapp-send-stale');
        await writeWithoutHolding(need(), () =>
          bindWhatsappCreatedGroupDraft(need(), context.accountId, batch.id, now()),
        );
      }
      changed(context.accountId, batch.id);
      if (outcome.state === 'sent' && !dispatched) {
        dispatched = true;
        importChat(batch, context);
      }
      if (outcome.state !== 'sent')
        return outcome.state === 'failed-before-dispatch' || outcome.state === 'uncertain'
          ? { state: outcome.state, operationId: outcome.id, code: outcome.errorCode ?? 'whatsapp-send-unavailable' }
          : { state: outcome.state === 'prepared' ? 'waiting' : outcome.state, operationId: outcome.id };
    }
    return { state: 'accepted', batch: getWhatsappBatch(need(), context.accountId, batch.id) ?? batch };
  };

  const accountFor = (action: WhatsappSendAction): { accountId: string; batchId: string; revision: number } => {
    const db = need();
    if (action.action === 'preview' || action.action === 'accept') {
      const draft = getChatDraft(db, action.draftId);
      if (!draft || draft.source !== 'whatsapp') throw new Error('whatsapp-send-draft-changed');
      return { accountId: draft.accountId, batchId: '', revision: draft.revision };
    }
    const location =
      action.action === 'send-remaining' || action.action === 'cancel'
        ? whatsappBatchLocation(db, action.batchId)
        : whatsappOperationLocation(db, action.operationId);
    if (!location) throw new Error('whatsapp-send-operation-missing');
    return location;
  };

  const perform = async (action: WhatsappSendAction): Promise<WhatsappSendResult> => {
    const db = need();
    const located = accountFor(action);
    const context = binding(located.accountId);
    if ('revision' in action && action.revision !== located.revision) throw new Error('whatsapp-send-revision-changed');
    if (action.action === 'preview') {
      const files = await inspectFiles(action.draftId, context);
      const snapshot = whatsappFilePreviewSnapshot(db, action.draftId, action.revision, context, files);
      const serialized = whatsappSendPreview(snapshot);
      const previewId = randomUUID();
      for (const [id, held] of previews) if (held.expiresAt <= now()) previews.delete(id);
      while (previews.size >= 100) previews.delete(previews.keys().next().value!);
      previews.set(previewId, {
        draftId: action.draftId,
        revision: action.revision,
        context,
        files: JSON.stringify(files),
        expiresAt: now() + 10 * 60_000,
      });
      return {
        state: 'preview',
        draftId: action.draftId,
        revision: action.revision,
        previewId,
        files: serialized.parts
          .filter((part) => part.kind === 'file')
          .map((part) => ({
            id: part.file.id,
            presentation: part.file.presentation,
            documentFallback:
              part.fallback ||
              (part.file.presentation === 'document' &&
                /\.(?:jpe?g|png|webp|gif|heic|mp4|mov|m4v|mp3|m4a|ogg|aac)$/i.test(part.file.filename)),
          })),
      };
    }
    if (action.action === 'accept') {
      const priorId = whatsappAcceptedBatchId(db, context.accountId, action.draftId, action.revision, 'send');
      if (priorId) return { state: 'accepted', batch: getWhatsappBatch(db, context.accountId, priorId)! };
      const inspected = await inspectFiles(action.draftId, context);
      if (inspected.length) {
        const preview = action.previewId && previews.get(action.previewId);
        if (
          !preview ||
          preview.expiresAt <= now() ||
          preview.draftId !== action.draftId ||
          preview.revision !== action.revision ||
          !same(preview.context, context) ||
          preview.files !== JSON.stringify(inspected)
        )
          throw new Error('whatsapp-send-preview-stale');
      }
      if (!same(context, binding(context.accountId))) throw new Error('whatsapp-send-stale');
      const snapshot = whatsappSendSnapshot(db, action.draftId, action.revision, context, inspected);
      await validateWhatsappSend(db, snapshot, {
        ...context,
        draftRevision: snapshot.revision,
        region: deps.region(),
        helper: {
          verifyRecipients: (request, options) =>
            deps.backfill().whatsappRecipientCheck(request, context, options.signal),
        },
        current: () => {
          const live = binding(context.accountId);
          return { ...live, draftRevision: getChatDraft(need(), snapshot.draftId)?.revision ?? -1 };
        },
        now,
      });
      if (!same(context, binding(context.accountId))) throw new Error('whatsapp-send-stale');
      refuseOutsideAllowlist(snapshot.targetJid, context);
      const batch = await writeWithoutHolding(db, () => {
        if (!same(context, binding(context.accountId))) throw new Error('whatsapp-send-stale');
        return acceptWhatsappSend(db, snapshot, now());
      });
      if (action.previewId) previews.delete(action.previewId);
      changed(context.accountId, batch.id);
      return execute(batch, context);
    }
    if (action.action === 'check') {
      const outcome = await deps.backfill().whatsappSend({ action: 'check', operationId: action.operationId }, context);
      changed(context.accountId, located.batchId);
      if (outcome.state === 'sent' && outcome.nativeMessageId)
        return {
          state: 'sent',
          operationId: outcome.id,
          nativeMessageId: outcome.nativeMessageId,
          synchronizationPending: outcome.synchronizationPending,
        };
      if (outcome.state === 'sent') throw new Error('whatsapp-send-receipt-missing');
      if (outcome.state === 'failed-before-dispatch' || outcome.state === 'uncertain')
        return {
          state: outcome.state,
          operationId: outcome.id,
          code: outcome.errorCode ?? 'whatsapp-send-unavailable',
        };
      return { state: outcome.state === 'prepared' ? 'waiting' : outcome.state, operationId: outcome.id };
    }
    if (action.action === 'cancel') {
      const batch = await writeWithoutHolding(db, () =>
        cancelWhatsappRemaining(
          db,
          { accountId: context.accountId, batchId: action.batchId, requestId: action.requestId },
          now(),
        ),
      );
      changed(context.accountId, batch.id);
      return { state: 'accepted', batch };
    }
    if (action.action === 'resolve-group') {
      await writeWithoutHolding(db, () => {
        if (!same(context, binding(context.accountId))) throw new Error('whatsapp-send-stale');
        resolveWhatsappGroupUncertainty(
          db,
          {
            accountId: context.accountId,
            operationId: action.operationId,
            selectedGroupJid: action.groupJid,
            requestId: action.requestId,
          },
          now(),
        );
        bindWhatsappChosenGroupDraft(db, context.accountId, located.batchId, now());
      });
      changed(context.accountId, located.batchId);
      return { state: 'uncertain', operationId: action.operationId, code: 'whatsapp-group-user-resolved' };
    }
    if (action.action === 'retry' || action.action === 'repeat-uncertain') {
      refuseOutsideAllowlist(getWhatsappBatch(db, context.accountId, located.batchId)?.targetJid ?? null, context);
      const batch = await writeWithoutHolding(db, () =>
        retryWhatsappOperation(
          db,
          {
            accountId: context.accountId,
            operationId: action.operationId,
            requestId: action.requestId,
            duplicateRiskApproved: action.action === 'repeat-uncertain',
          },
          now(),
        ),
      );
      changed(context.accountId, batch.id);
      return execute(batch, context);
    }
    const batch = getWhatsappBatch(db, context.accountId, action.batchId);
    if (!batch) throw new Error('whatsapp-send-batch-missing');
    refuseOutsideAllowlist(batch.targetJid, context);
    let dispatched = false;
    for (const part of batch.operations) {
      if (part.state !== 'prepared') continue;
      const authority = await writeWithoutHolding(db, () =>
        authorizeWhatsappRemaining(
          db,
          {
            accountId: context.accountId,
            batchId: batch.id,
            operationId: part.id,
            requestId: `${action.requestId}:${part.id}`,
          },
          now(),
        ),
      );
      const outcome = await deps.backfill().whatsappSend({ action: 'execute', ...authority }, context);
      changed(context.accountId, batch.id);
      if (outcome.state === 'sent' && !dispatched) {
        dispatched = true;
        importChat(batch, context);
      }
      if (outcome.state !== 'sent')
        return outcome.state === 'failed-before-dispatch' || outcome.state === 'uncertain'
          ? { state: outcome.state, operationId: outcome.id, code: outcome.errorCode ?? 'whatsapp-send-unavailable' }
          : { state: outcome.state === 'prepared' ? 'waiting' : outcome.state, operationId: outcome.id };
    }
    return { state: 'accepted', batch: getWhatsappBatch(db, context.accountId, batch.id)! };
  };

  return {
    whatsappStartDraft: async (_event, input) => {
      const db = need();
      const context = binding(input.accountId);
      if (input.mode === 'selected') {
        // Brief does not create WhatsApp groups (add-browser-session-sources D18): a held draft has 1 recipient.
        if (input.recipients.length !== 1) throw new Error('whatsapp-direct-recipient-required');
        return writeWithoutHolding(db, () => {
          if (!same(context, binding(input.accountId))) throw new Error('whatsapp-recipient-stale');
          return createWhatsappHeldDraft(db, input.recipients, null, context, now());
        });
      }
      const proofs = await verifyWhatsappRecipients(
        {
          protocolVersion: 1,
          accountJid: context.accountJid,
          storeBinding: context.storeBinding,
          phone: input.phone.slice(1),
        },
        {
          ...context,
          draftRevision: 1,
          selectedIdentity: input.selectedIdentity,
          region: deps.region(),
          helper: {
            verifyRecipients: (request, options) =>
              deps.backfill().whatsappRecipientCheck(request, context, options.signal),
          },
          current: () => ({ ...binding(input.accountId), draftRevision: 1 }),
          now,
        },
      );
      if (!same(context, binding(input.accountId))) throw new Error('whatsapp-recipient-stale');
      return writeWithoutHolding(db, () => {
        if (!same(context, binding(input.accountId))) throw new Error('whatsapp-recipient-stale');
        return createWhatsappPendingDraft(db, proofs[0]!, context, now());
      });
    },
    whatsappSavePendingDraft: (_event, request) => {
      const db = need();
      const draft = getChatDraft(db, request.draftId);
      if (!draft || draft.source !== 'whatsapp') throw new Error('whatsapp-send-draft-changed');
      const context = binding(draft.accountId);
      return writeWithoutHolding(db, () => {
        if (!same(context, binding(draft.accountId))) throw new Error('whatsapp-send-stale');
        return saveWhatsappPendingDraft(db, request, context, now());
      });
    },
    whatsappSendAction: (_event, action) => {
      if (
        !CHAT_CAPABILITIES.whatsapp.sending &&
        action.action !== 'check' &&
        action.action !== 'cancel' &&
        action.action !== 'resolve-group'
      )
        throw new Error('whatsapp-send-disabled');
      if (action.action === 'preview') {
        const previous = previewInflight.get(action.draftId);
        if (previous?.revision === action.revision) return previous.promise;
        const work = (previous ? previous.promise.catch(() => undefined) : Promise.resolve()).then(() =>
          perform(action),
        );
        previewInflight.set(action.draftId, { revision: action.revision, promise: work });
        void work.then(
          () => {
            if (previewInflight.get(action.draftId)?.promise === work) previewInflight.delete(action.draftId);
          },
          () => {
            if (previewInflight.get(action.draftId)?.promise === work) previewInflight.delete(action.draftId);
          },
        );
        return work;
      }
      const key =
        action.action === 'accept'
          ? `${action.action}:${action.draftId}:${action.revision}:${action.previewId ?? ''}`
          : 'requestId' in action
            ? `${action.action}:${action.requestId}`
            : `${action.action}:${action.operationId}`;
      const existing = inflight.get(key);
      if (existing) return existing;
      const work = perform(action).finally(() => {
        if (inflight.get(key) === work) inflight.delete(key);
      });
      inflight.set(key, work);
      return work;
    },
    whatsappBatch: (_event, accountId, batchId) =>
      fencedRead(read, [accountId], 'getWhatsappBatch', accountId, batchId),
    whatsappBatches: (_event, query) => fencedRead(read, [query.accountId], 'listWhatsappBatches', query),
  } satisfies DomainHandlers;
}
