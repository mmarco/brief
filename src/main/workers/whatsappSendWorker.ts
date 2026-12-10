import { validFileNodeId } from '../../shared/node/fileNodeId';
import type { Db } from '../../db/index';
import { whatsappFileLease } from '../../db/whatsapp/whatsappSendFiles';
import type { WhatsappOperationExecution } from '../../db/whatsapp/whatsappSendExecution';
import { digestBriefRequest, type WhatsappHelperExecution } from '../../connectors/whatsapp/send-protocol';
import { verifiedChatDraftFile } from './chatDraftFileWorker';
import type {
  WhatsappHelperOutcome,
  WhatsappOperationLookup,
  WhatsappRecipientCheckInput,
  WhatsappRecipientCheckResult,
} from '../../connectors/whatsapp/send-protocol';
import {
  getWhatsappOperationExecution,
  listWhatsappRecoveryPage,
  recordWhatsappHelperObservation,
  recordWhatsappWireRequest,
  validateWhatsappAcceptedOperation,
} from '../../db/whatsapp/whatsappSendExecution';
import {
  claimWhatsappOperation,
  failUnclaimedWhatsappOperation,
  settleWhatsappOperation,
} from '../../db/whatsapp/whatsappSendAttempts';
import type { WhatsappOperation, WhatsappGroupCreationResult } from '../../shared/web/whatsappSend';
import { verifyWhatsappRecipients } from '../whatsappSendValidation';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { captureWhatsappOwnLid, whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import type { BriefSendRequest } from '../../connectors/whatsapp/send-protocol';
import { createWhatsappBrowserPort } from '../../connectors/whatsapp/browser/port';
import { getWhatsappBrowserDispatch, recordWhatsappBrowserDispatch } from '../../db/whatsapp/whatsappBrowserDispatches';
import type { Page } from '../../shared/node/browser-session/attach';
import { createPacer, PACING } from '../../shared/node/browser-session/pacing';
import { systemClock } from '../../shared/node/browser-session/clock';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';

export type WhatsappSendWork =
  | { action: 'execute'; operationId: string; authorizationId: string }
  | { action: 'check' | 'recover'; operationId: string }
  | { action: 'cancel'; operationId: string; requestId: string };

/** Structured-clone-safe account binding; closures/DB/helper instances stay in the worker. */
export interface WhatsappExecutionContext {
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  /** The account's Brief-owned folder. */
  storeDir: string;
  draftFileRoot: string;
  /**
   * The account's WhatsApp Web page in the one Brief-owned Chrome (add-browser-session-sources task 9.5). The write
   * runs in the page under the account's lease. Absent while the account's session is not connected: such a context
   * only reads Brief's own journal.
   */
  browser?: { endpoint: string; account: BrowserAccountKey; origins: ProviderOriginSet };
}

interface WhatsappHelperPort {
  executeOperation(request: WhatsappHelperExecution, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  operationStatus(lookup: WhatsappOperationLookup, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  status?(): Promise<{ authenticated: boolean; linkedJid?: string; linkedLid?: string }>;
  verifyRecipients?(
    request: WhatsappRecipientCheckInput,
    opts?: { signal?: AbortSignal },
  ): Promise<WhatsappRecipientCheckResult>;
}

export interface WhatsappSendWorkerOptions {
  client?: WhatsappHelperPort;
  /**
   * The browser path's page under the account's lease (`withWorkerAccountPage` of browserLeaseClient.ts, D1). The
   * worker entry passes it: this module does not import the lease client, which imports the worker protocol.
   */
  withPage?: <T>(
    spec: NonNullable<WhatsappExecutionContext['browser']>,
    run: (page: Page) => Promise<T>,
    signal: AbortSignal,
  ) => Promise<T>;
  /** The browser path's port for the leased page; tests inject one. */
  browserPort?: (page: Page) => WhatsappHelperPort;
  signal?: AbortSignal;
  now?: () => number;
  publish?: (db: Db, operation: WhatsappOperation, context: WhatsappExecutionContext) => Promise<void>;
}

/** A prepared helper request is derived only from an accepted, account-filtered batch. */
export async function buildWhatsappHelperRequest(
  db: Db,
  execution: WhatsappOperationExecution,
  draftFileRoot: string,
): Promise<WhatsappHelperExecution> {
  const { operation, authorization, part } = execution;
  if (!authorization || authorization.state === 'settled' || operation.kind !== part.kind)
    throw new Error('whatsapp-send-not-authorized');
  const base: WhatsappHelperExecution = {
    protocolVersion: 1,
    operationId: operation.id,
    authorizationId: authorization.id,
    accountJid: execution.accountJid,
    storeBinding: execution.storeBinding,
    kind: part.kind,
  };
  if (part.kind === 'create-group') {
    base.group = { name: part.name, members: part.members };
  } else {
    if (!execution.targetJid) throw new Error('whatsapp-send-target-missing');
    base.targetJid = execution.targetJid;
    if (part.quote)
      base.quote = {
        messageId: part.quote.messageId,
        senderJid: part.quote.senderJid,
        chatJid: part.quote.chatJid,
      };
    if (part.kind === 'text') {
      base.text = part.text;
      if (part.mentions.length) base.mentions = part.mentions;
    } else {
      const lease = whatsappFileLease(db, operation.id, part.file.id);
      if (
        !lease ||
        lease.account_id !== execution.accountId ||
        lease.digest !== part.file.sha256 ||
        lease.bytes !== part.file.bytes ||
        lease.filename !== part.file.filename ||
        !validFileNodeId(lease.expected_device) ||
        !validFileNodeId(lease.expected_inode, 1n)
      )
        throw new Error('whatsapp-send-file-lease-changed');
      const path = await verifiedChatDraftFile(db, draftFileRoot, part.file.id, operation.id);
      base.file = {
        path,
        sha256: lease.digest,
        size: lease.bytes,
        name: lease.filename,
        mime: part.file.mime,
        presentation: part.file.presentation,
        expectedDevice: lease.expected_device,
        expectedInode: lease.expected_inode,
      };
    }
  }
  return { ...base, requestDigest: digestBriefRequest(base) };
}

function sameContext(execution: WhatsappOperationExecution, context: WhatsappExecutionContext): boolean {
  return (
    execution.accountId === context.accountId &&
    execution.accountJid === context.accountJid &&
    execution.accountGeneration === context.accountGeneration &&
    execution.storeBinding === context.storeBinding
  );
}

function verifiedNativeResult(
  execution: WhatsappOperationExecution,
  outcome: WhatsappHelperOutcome,
  ownLid: string | null,
): { nativeId: string; groupResult?: WhatsappGroupCreationResult } | null {
  if (
    outcome.state !== 'acknowledged' ||
    !outcome.nativeId ||
    !outcome.envelope ||
    typeof outcome.envelope !== 'object' ||
    Array.isArray(outcome.envelope)
  )
    return null;
  const envelope = outcome.envelope as Record<string, unknown>;
  const expectedKind = execution.part.kind === 'file' ? execution.part.file.presentation : execution.part.kind;
  if (
    envelope.kind !== expectedKind ||
    envelope.accountJid !== execution.accountJid ||
    (envelope.nativeId !== undefined && envelope.nativeId !== outcome.nativeId)
  )
    return null;
  if (execution.part.kind === 'create-group') {
    if (
      envelope.jid !== outcome.nativeId ||
      envelope.name !== execution.part.name ||
      !Array.isArray(envelope.participants)
    )
      return null;
    const participants = envelope.participants as Array<Record<string, unknown>>;
    if (typeof envelope.createdAt !== 'string' || !Number.isFinite(Date.parse(envelope.createdAt))) return null;
    const members: WhatsappGroupCreationResult['members'] = [];
    const used = new Set<number>();
    for (const approved of execution.part.members) {
      const matches = participants.flatMap((candidate, index) =>
        candidate.jid === approved || candidate.phoneJid === approved ? [index] : [],
      );
      if (matches.length !== 1 || used.has(matches[0]!)) return null;
      const index = matches[0]!;
      used.add(index);
      const code = participants[index]!.error;
      if (!Number.isSafeInteger(code) || (code as number) < 0) return null;
      members.push({ jid: approved, state: code === 0 ? 'added' : 'failed', code: code === 0 ? null : String(code) });
    }
    if (
      participants.some(
        (candidate, index) =>
          !used.has(index) && candidate.jid !== execution.accountJid && candidate.phoneJid !== execution.accountJid,
      )
    )
      return null;
    return { nativeId: outcome.nativeId, groupResult: { groupJid: outcome.nativeId, members } };
  }
  if (
    (envelope.chatJid !== execution.targetJid &&
      !(
        execution.targetJid === execution.accountJid &&
        envelope.chatJid === ownLid &&
        typeof envelope.senderJid === 'string' &&
        /^([A-Za-z0-9._-]{1,128}):[0-9]+@lid$/.test(envelope.senderJid) &&
        envelope.senderJid.replace(/:[0-9]+@lid$/, '@lid') === ownLid
      )) ||
    envelope.nativeId !== outcome.nativeId ||
    typeof envelope.serverTimestamp !== 'string' ||
    !Number.isFinite(Date.parse(envelope.serverTimestamp)) ||
    !envelope.wireMessage ||
    typeof envelope.wireMessage !== 'object'
  )
    return null;
  return { nativeId: outcome.nativeId };
}

/**
 * Why the account's page refused the work before any claim, as the part's code, or null for any other error: main
 * refused the lease because the account is not usable, or the page showed that the session ended.
 */
function pageRefusalCode(error: unknown): string | null {
  const e = error as { name?: unknown; reason?: unknown } | null;
  if (e?.name === 'BrowserLeaseDeniedError' && e.reason === 'not-usable') return 'sign-in-needed';
  if (e?.name === 'BrowserSignInNeededError') return 'sign-in-needed';
  return null;
}

/** The composer port in the account's leased page (add-browser-session-sources D1, D6, task 9.5). */
function browserHelperPort(
  db: Db,
  context: WhatsappExecutionContext,
  page: Page,
  signal: AbortSignal,
): WhatsappHelperPort {
  const browser = context.browser!;
  return createWhatsappBrowserPort(page, {
    origins: browser.origins,
    pacer: createPacer({ ...PACING.whatsapp, clock: systemClock }),
    signal,
    ownJid: context.accountJid,
    // A status read after a restart looks for the request that Brief's journal froze before the claim.
    requestFor: (operationId) =>
      (getWhatsappOperationExecution(db, context.accountId, operationId)?.wireRequest?.request as
        BriefSendRequest | undefined) ?? null,
    // The dispatch evidence (review 14.1, finding 1): written before the click, read by a status read after a restart.
    recordDispatch: (operationId, evidence) => recordWhatsappBrowserDispatch(db, operationId, evidence),
    dispatchFor: (operationId) => getWhatsappBrowserDispatch(db, operationId),
  });
}

/** One durable operation only. Main's account queue invokes this once per accepted part. */
export async function runWhatsappSendWorker(
  db: Db,
  work: WhatsappSendWork,
  context: WhatsappExecutionContext,
  options: WhatsappSendWorkerOptions = {},
): Promise<WhatsappOperation> {
  // The account's page under its lease (add-browser-session-sources task 9.5). A lease is granted only for a connected
  // account, so a Disconnect fences the waiting work before any claim.
  if (!options.client) {
    const signal = options.signal ?? new AbortController().signal;
    if (!options.withPage || !context.browser) throw new Error('whatsapp-send-browser-unavailable');
    try {
      return await options.withPage(
        context.browser,
        (page) =>
          runWhatsappSendWorker(db, work, context, {
            ...options,
            client: options.browserPort?.(page) ?? browserHelperPort(db, context, page, signal),
          }),
        signal,
      );
    } catch (error) {
      // The account's page could not be used (the session ended before a check recorded it): no claim, so nothing was
      // sent. The part fails before dispatch with the reason, and Retry sends it after Reconnect (task 17.7).
      const code = work.action === 'execute' && !signal.aborted ? pageRefusalCode(error) : null;
      const failed =
        code && work.action === 'execute'
          ? failUnclaimedWhatsappOperation(
              db,
              work.operationId,
              work.authorizationId,
              code,
              (options.now ?? Date.now)(),
            )
          : null;
      if (failed) return failed;
      throw error;
    }
  }
  if (work.action === 'check' || work.action === 'recover')
    return checkWhatsappOperation(db, work.operationId, context, options);
  const signal = options.signal ?? new AbortController().signal;
  const now = options.now ?? Date.now;
  const client = options.client;
  let execution = getWhatsappOperationExecution(db, context.accountId, work.operationId);
  if (!execution || !sameContext(execution, context)) throw new Error('whatsapp-send-account-mismatch');
  if (work.action === 'cancel') {
    const { cancelWhatsappRemaining } = await import('../../db/whatsapp/whatsappSendSuccessors');
    cancelWhatsappRemaining(
      db,
      {
        accountId: context.accountId,
        batchId: execution.operation.batchId,
        requestId: work.requestId,
      },
      now(),
    );
    return getWhatsappOperationExecution(db, context.accountId, work.operationId)!.operation;
  }
  if (work.action === 'execute') {
    execution = validateWhatsappAcceptedOperation(db, context.accountId, work.operationId);
    if (execution.operation.state !== 'prepared' || execution.authorization?.id !== work.authorizationId)
      throw new Error('whatsapp-send-already-claimed');
    signal.throwIfAborted();
    for (const frozen of execution.recipientProofs) {
      if (frozen.proofKind !== 'new-number') continue;
      if (!frozen.normalizedPhone || !client.verifyRecipients)
        throw new Error('whatsapp-send-recipient-verification-unavailable');
      const helper = { verifyRecipients: client.verifyRecipients.bind(client) };
      const fresh = (
        await verifyWhatsappRecipients(
          {
            protocolVersion: 1,
            accountJid: context.accountJid,
            storeBinding: context.storeBinding,
            phone: frozen.normalizedPhone.slice(1),
          },
          {
            accountId: context.accountId,
            accountJid: context.accountJid,
            accountGeneration: context.accountGeneration,
            storeBinding: context.storeBinding,
            draftRevision: execution.snapshot.revision,
            selectedIdentity: frozen.selectedIdentity,
            region: 'US',
            helper,
            current: () => {
              const live = validateWhatsappAcceptedOperation(db, context.accountId, work.operationId);
              return {
                accountId: live.accountId,
                accountJid: live.accountJid,
                accountGeneration: live.accountGeneration,
                storeBinding: live.storeBinding,
                draftRevision: live.snapshot.revision,
              };
            },
            now,
            signal,
          },
        )
      )[0];
      if (
        !fresh ||
        fresh.verifiedJid !== frozen.verifiedJid ||
        fresh.normalizedPhone !== frozen.normalizedPhone ||
        fresh.verifiedAliases.length !== frozen.verifiedAliases.length ||
        !fresh.verifiedAliases.every((alias) => frozen.verifiedAliases.includes(alias))
      )
        throw new Error('whatsapp-send-recipient-conflict');
    }
    const request = await buildWhatsappHelperRequest(db, execution, context.draftFileRoot);
    execution = validateWhatsappAcceptedOperation(db, context.accountId, work.operationId);
    if (
      !sameContext(execution, context) ||
      execution.operation.state !== 'prepared' ||
      execution.authorization?.id !== work.authorizationId
    )
      throw new Error('whatsapp-send-already-claimed');
    signal.throwIfAborted();
    recordWhatsappWireRequest(
      db,
      context.accountId,
      work.operationId,
      work.authorizationId,
      request,
      request.requestDigest!,
      now(),
    );
    claimWhatsappOperation(db, work.operationId, work.authorizationId, now());
    execution = getWhatsappOperationExecution(db, context.accountId, work.operationId)!;
    let outcome: WhatsappHelperOutcome;
    try {
      outcome = await client.executeOperation(request, { signal });
    } catch {
      // The helper may have committed native evidence before the response was lost.
      return settleWhatsappOperation(
        db,
        work.operationId,
        { operationId: work.operationId, state: 'uncertain', code: 'whatsapp-send-response-lost' },
        now(),
      );
    }
    return observe(db, context, execution, outcome, now, options.publish, client);
  }
  throw new Error('whatsapp-send-invalid-action');
}

/**
 * Status-only path shared by explicit Check and bounded launch recovery. A sent operation only finishes its local
 * publication; every other read needs the account's page (`options.client`).
 */
async function checkWhatsappOperation(
  db: Db,
  operationId: string,
  context: WhatsappExecutionContext,
  options: WhatsappSendWorkerOptions = {},
): Promise<WhatsappOperation> {
  const signal = options.signal ?? new AbortController().signal;
  const now = options.now ?? Date.now;
  const execution = getWhatsappOperationExecution(db, context.accountId, operationId);
  if (!execution || !sameContext(execution, context)) throw new Error('whatsapp-send-account-mismatch');
  if (execution.operation.state === 'sent') {
    if (execution.operation.synchronizationPending && options.publish)
      await options.publish(db, execution.operation, context);
    return getWhatsappOperationExecution(db, context.accountId, operationId)!.operation;
  }
  if (
    execution.operation.state === 'failed-before-dispatch' ||
    execution.operation.state === 'cancelled' ||
    execution.operation.state === 'prepared'
  )
    return execution.operation;
  if (!execution.wireRequest || !execution.authorization || execution.authorization.state === 'prepared')
    throw new Error('whatsapp-send-wire-request-missing');
  const lookup: WhatsappOperationLookup = {
    protocolVersion: 1,
    operationId,
    accountJid: context.accountJid,
    storeBinding: context.storeBinding,
  };
  const client = options.client;
  if (!client) throw new Error('whatsapp-send-browser-unavailable');
  const outcome = await client.operationStatus(lookup, { signal });
  if (outcome.requestDigest !== execution.wireRequest.digest || outcome.operationId !== operationId)
    throw new Error('whatsapp-send-status-mismatch');
  return observe(db, context, execution, outcome, now, options.publish, client);
}

async function observe(
  db: Db,
  context: WhatsappExecutionContext,
  execution: WhatsappOperationExecution,
  outcome: WhatsappHelperOutcome,
  now: () => number,
  publish?: WhatsappSendWorkerOptions['publish'],
  client?: WhatsappHelperPort,
): Promise<WhatsappOperation> {
  if (outcome.operationId !== execution.operation.id || outcome.requestDigest !== execution.wireRequest?.digest)
    throw new Error('whatsapp-send-helper-observation-mismatch');
  const envelope =
    outcome.envelope && typeof outcome.envelope === 'object' && !Array.isArray(outcome.envelope)
      ? (outcome.envelope as Record<string, unknown>)
      : null;
  const selfLid =
    execution.targetJid === execution.accountJid &&
    outcome.state === 'acknowledged' &&
    envelope?.chatJid !== execution.targetJid &&
    typeof envelope?.chatJid === 'string' &&
    /^[A-Za-z0-9._-]{1,128}@lid$/.test(envelope.chatJid) &&
    envelope.nativeId === outcome.nativeId &&
    envelope.accountJid === execution.accountJid &&
    envelope.kind === (execution.part.kind === 'file' ? execution.part.file.presentation : execution.part.kind) &&
    typeof envelope.serverTimestamp === 'string' &&
    Number.isFinite(Date.parse(envelope.serverTimestamp)) &&
    envelope.wireMessage &&
    typeof envelope.wireMessage === 'object' &&
    typeof envelope.senderJid === 'string' &&
    envelope.senderJid.replace(/:[0-9]+@lid$/, '@lid') === envelope.chatJid
      ? envelope.chatJid
      : null;
  let status: Awaited<ReturnType<NonNullable<WhatsappHelperPort['status']>>> | null = null;
  if (selfLid && !whatsappStoreFor(db, context.accountId)?.own_lid && client?.status) {
    try {
      status = await client.status();
    } catch {
      /* Preserve uncertainty if local identity is unavailable. */
    }
    const current = getWhatsappOperationExecution(db, context.accountId, execution.operation.id);
    const connection = getSourceConnection(db, context.accountId);
    if (
      !current ||
      !sameContext(current, context) ||
      !connection.enabled ||
      connection.phase !== 'idle' ||
      connection.generation !== context.accountGeneration
    )
      throw new Error('whatsapp-send-account-mismatch');
  }
  // The original helper receipt is immutable. Reject a changed envelope before any trusted alias is persisted.
  recordWhatsappHelperObservation(db, context.accountId, execution.operation.id, outcome, now());
  if (selfLid && status?.authenticated && status.linkedJid === context.accountJid && status.linkedLid === selfLid)
    captureWhatsappOwnLid(db, {
      accountId: context.accountId,
      accountGeneration: context.accountGeneration,
      storeBinding: context.storeBinding,
      accountJid: context.accountJid,
      linkedLid: selfLid,
    });
  if (execution.operation.state === 'sent') return execution.operation;
  const native = verifiedNativeResult(execution, outcome, whatsappStoreFor(db, context.accountId)?.own_lid ?? null);
  let operation: WhatsappOperation;
  if (outcome.state === 'acknowledged' && native) {
    operation = settleWhatsappOperation(
      db,
      execution.operation.id,
      {
        operationId: execution.operation.id,
        state: 'sent',
        nativeMessageId: native.nativeId,
        synchronizationPending: true,
        ...(native.groupResult ? { groupResult: native.groupResult } : {}),
      },
      now(),
    );
    if (publish) {
      try {
        await publish(db, operation, context);
      } catch {
        /* Sent stays durable; later check republishes. */
      }
    }
  } else {
    const state = outcome.state === 'acknowledged' ? 'uncertain' : outcome.state;
    if (execution.operation.state === 'uncertain' && state === 'uncertain') return execution.operation;
    operation = settleWhatsappOperation(
      db,
      execution.operation.id,
      {
        operationId: execution.operation.id,
        state,
        code:
          outcome.state === 'acknowledged'
            ? 'whatsapp-send-native-evidence-incomplete'
            : outcome.reason?.slice(0, 128) || `whatsapp-send-${state}`,
      },
      now(),
    );
  }
  return operation;
}

/** One launch's held operations are scanned in stable worker-owned pages; only status checks may use the network. */
export async function recoverWhatsappLaunch(
  db: Db,
  context: WhatsappExecutionContext,
  input: { cutoff: number; highWater: number; batchLimit: 50; networkChecksPerAccount: 4 },
  options: WhatsappSendWorkerOptions & {
    /** A status read of one operation in the account's page; without it only sent operations finish locally. */
    check?: (operationId: string) => Promise<unknown>;
  } = {},
): Promise<{ pages: number; checks: number }> {
  const signal = options.signal ?? new AbortController().signal;
  const current = (): boolean => {
    try {
      const connection = getSourceConnection(db, context.accountId);
      const store = whatsappStoreFor(db, context.accountId);
      return (
        !!connection.enabled &&
        connection.phase === 'idle' &&
        connection.generation === context.accountGeneration &&
        store?.epoch === context.storeBinding &&
        store.link_state === 'linked' &&
        store.own_jid === context.accountJid
      );
    } catch {
      return false;
    }
  };
  if (!current()) return { pages: 0, checks: 0 };
  let after: { id: string; createdAt: number } | undefined;
  let pages = 0;
  let checks = 0;
  for (;;) {
    signal.throwIfAborted();
    if (!current()) return { pages, checks };
    const page = listWhatsappRecoveryPage(db, context.accountId, {
      cutoff: input.cutoff,
      highWater: input.highWater,
      limit: input.batchLimit,
      ...(after ? { after } : {}),
    });
    if (!page.length) break;
    pages++;
    for (const row of page) {
      signal.throwIfAborted();
      if (!current()) return { pages, checks };
      const execution = getWhatsappOperationExecution(db, context.accountId, row.id);
      if (!execution) continue;
      const localOnly = execution.operation.state === 'sent';
      if (!localOnly && checks >= input.networkChecksPerAccount) continue;
      if (!localOnly) checks++;
      try {
        if (!localOnly && options.check) await options.check(row.id);
        else await checkWhatsappOperation(db, row.id, context, options);
      } catch {
        /* An exact held result remains available for explicit Check. */
      }
    }
    after = page.at(-1);
    if (page.length < input.batchLimit) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { pages, checks };
}
