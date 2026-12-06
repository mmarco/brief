import { realpath } from 'node:fs/promises';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../../db';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import {
  claimImessagePart,
  expireImessageLaunchAuthorizations,
  getImessagePart,
  imessagePartAuthority,
  markImessageObserved,
  settleImessagePart,
  validateImessageStoreBinding,
  type ImessageAuthorizedPart,
} from '../../db/imessage/imessageSendAttempts';
import type { ImessageSendPart } from '../../shared/web/imessageSend';
import {
  findObservedImessagePartIdentity,
  imessageNativeCheckReceipt,
  imessageNativeGuidAlreadyHeld,
  listImessageRecoverableParts,
} from '../../db/imessage/imessageSendReads';
import { imessageStoreIdentity } from '../../shared/node/imessageStoreIdentity';
import { ImsgClient } from '../../connectors/imessage/imsg-client';
import {
  sourceHandle,
  validateImsgChats,
  validateImsgMessages,
  type ImsgSourceChat,
  type ImsgSourceMessage,
  type ImsgSourceAttachment,
} from '../../connectors/imessage/source-mapper';
import {
  createImessageSendClient,
  ImessageAutomationDeniedError,
  type ImessageNativePart,
  type ImessageNativeOutcome,
} from '../../connectors/imessage/send-client';
import { createImessageSendOwnership, reapImessageProcessGroup } from './imessageSendOwnership';
import { verifiedImessageAttemptFile } from './chatDraftFileWorker';
import { publishExactImessageNativeMessage } from '../imessageSourceDriver';

import type { ImessageSendWork, ImessageExecutionContext } from './imessageSendTypes';
export type { ImessageSendWork, ImessageExecutionContext } from './imessageSendTypes';

export interface ImessageSendWorkerOptions {
  now?: () => number;
  signal?: AbortSignal;
  validateStore?: (db: Db, context: ImessageExecutionContext) => Promise<void>;
  validateTarget?: (
    part: Pick<ImessageAuthorizedPart, 'target' | 'service'>,
    context: ImessageExecutionContext,
  ) => Promise<void>;
  readChats?: (context: ImessageExecutionContext) => Promise<ImsgSourceChat[]>;
  createReadClient?: (context: ImessageExecutionContext) => {
    request(method: string, params?: unknown): Promise<unknown>;
    kill(): Promise<void>;
  };
  onNativeCheckError?: (error: unknown) => void;
  onSourceCommitted?: (accountId: string, generation: number) => void;
  verifyFile?: (db: Db, root: string, partId: string, fileId: string) => Promise<string>;
  createClient?: (context: ImessageExecutionContext) => {
    start(): number | undefined;
    sendPart(part: ImessageNativePart): Promise<ImessageNativeOutcome>;
    close(): Promise<void>;
  };
}

async function validateStore(db: Db, context: ImessageExecutionContext): Promise<void> {
  validateImessageStoreBinding(db, context);
  if (context.fixture) {
    const account = getSourceAccount(db, context.accountId);
    const expected = fileURLToPath(new URL('../../../seeds/imsg-fixture/imsg-stub.sh', import.meta.url));
    if (
      account.account_key !== 'fixture:imsg-stub' ||
      context.storeIdentity !== 'fixture:imsg-stub' ||
      (await realpath(context.binaryPath)) !== (await realpath(expected))
    )
      throw new Error('imessage-send-fixture-binding');
    return;
  }
  const live = join(homedir(), 'Library/Messages/chat.db');
  if (
    (await realpath(context.chatDbPath)) !== (await realpath(live)) ||
    (await imessageStoreIdentity(context.chatDbPath)) !== context.storeIdentity
  )
    throw new Error('imessage-send-live-store-required');
}

/** Read-only routing witness; absence or service drift blocks the native request. */
async function readChats(context: ImessageExecutionContext): Promise<ImsgSourceChat[]> {
  const client = new ImsgClient({
    binaryPath: context.binaryPath,
    dbPath: context.chatDbPath,
    capabilities: ['read'],
    respawn: false,
    requestTimeoutMs: 60_000,
  });
  try {
    return validateImsgChats(await client.request('chats.list', { limit: 100_000 }));
  } finally {
    await client.kill();
  }
}

async function exactFileAttachment(
  attachment: ImsgSourceAttachment,
  file: NonNullable<ImessageAuthorizedPart['file']>,
): Promise<boolean> {
  if (
    attachment.transferName !== file.filename ||
    attachment.totalBytes !== file.bytes ||
    attachment.missing ||
    !attachment.originalPath
  )
    return false;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(attachment.originalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== file.bytes) return false;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
    return hash.digest('hex') === file.sha256;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

async function exactNativeContent(
  message: ImsgSourceMessage,
  chat: ImsgSourceChat,
  authority: NonNullable<ReturnType<typeof imessagePartAuthority>>,
  receipt: NonNullable<ReturnType<typeof imessageNativeCheckReceipt>>,
): Promise<boolean> {
  if (
    message.chatId !== chat.id ||
    message.chatGuid !== chat.guid ||
    !message.isFromMe ||
    message.createdAt < receipt.claimedAt ||
    message.isGroup !== chat.isGroup ||
    message.participants.length !== chat.participants.length ||
    message.participants.some((member, index) => member !== chat.participants[index])
  )
    return false;
  if (authority.kind === 'text') return message.text === authority.text && message.attachments.length === 0;
  return (
    !!authority.file &&
    message.text === '' &&
    message.attachments.length === 1 &&
    (await exactFileAttachment(message.attachments[0]!, authority.file))
  );
}

async function inspectNativeIdentity(
  db: Db,
  partId: string,
  context: ImessageExecutionContext,
  options: ImessageSendWorkerOptions,
): Promise<boolean> {
  const receipt = imessageNativeCheckReceipt(db, partId);
  const authority = imessagePartAuthority(db, partId);
  if (!receipt || !authority || authority.accountId !== context.accountId) return false;
  const alreadyHeld = imessageNativeGuidAlreadyHeld(db, context.accountId, receipt.nativeGuid);
  const client =
    options.createReadClient?.(context) ??
    new ImsgClient({
      binaryPath: context.binaryPath,
      dbPath: context.chatDbPath,
      capabilities: ['read'],
      respawn: false,
      requestTimeoutMs: 60_000,
    });
  const kill = () => {
    void client.kill();
  };
  options.signal?.addEventListener('abort', kill, { once: true });
  try {
    options.signal?.throwIfAborted();
    const chats = validateImsgChats(await client.request('chats.list', { limit: 100_000 }));
    const target = authority.target;
    const matches =
      target.kind === 'conversation'
        ? chats.filter(
            (chat) =>
              chat.guid === target.guid && chat.id === target.rowId && chat.service.toLowerCase() === authority.service,
          )
        : chats.filter(
            (chat) =>
              !chat.isGroup &&
              chat.service.toLowerCase() === authority.service &&
              chat.participants.length === 1 &&
              sourceHandle(chat.participants[0]!, context.region)?.value === target.address &&
              sourceHandle(chat.identifier, context.region)?.value === target.address,
          );
    if (matches.length !== 1) return false;
    const chat = matches[0]!;
    if (authority.target.kind === 'conversation') {
      try {
        await validateTarget(authority, context, async () => chats);
      } catch {
        return false;
      }
    }
    const history = validateImsgMessages(
      await client.request('messages.history', {
        chat_id: chat.id,
        start: new Date(receipt.claimedAt).toISOString(),
        limit: 50,
        attachments: true,
      }),
      chat.id,
    );
    const candidates = history.filter(
      (message) =>
        message.guid === receipt.nativeGuid && (receipt.nativeRowId === null || message.id === receipt.nativeRowId),
    );
    // A full bounded page cannot establish that no further matching row exists.
    if (history.length >= 50) return false;
    if (candidates.length !== 1 || !(await exactNativeContent(candidates[0]!, chat, authority, receipt))) return false;
    // The returned GUID cannot assign ownership when a second fresh outgoing
    // message has the same content in this bounded native history window.
    for (const message of history) {
      if (message === candidates[0]) continue;
      if (await exactNativeContent(message, chat, authority, receipt)) return false;
    }
    await (options.validateStore ?? validateStore)(db, context);
    options.signal?.throwIfAborted();
    const connection = getSourceConnection(db, context.accountId);
    if (alreadyHeld) return true;
    await publishExactImessageNativeMessage(
      db,
      {
        id: context.accountId,
        key: '',
        generation: connection.generation,
      },
      chat,
      candidates[0]!,
      { region: context.region, signal: options.signal ?? new AbortController().signal },
    );
    options.onSourceCommitted?.(context.accountId, connection.generation);
    return true;
  } finally {
    options.signal?.removeEventListener('abort', kill);
    await client.kill();
  }
}

/** Membership is frozen from acquired rows, including the raw native handle. */
async function validateTarget(
  part: Pick<ImessageAuthorizedPart, 'target' | 'service'>,
  context: ImessageExecutionContext,
  chats: (context: ImessageExecutionContext) => Promise<ImsgSourceChat[]> = readChats,
): Promise<void> {
  if (part.target.kind === 'direct') return;
  const target = part.target;
  const matches = (await chats(context)).filter((chat) => chat.guid === target.guid);
  const live = matches[0];
  if (
    matches.length !== 1 ||
    !live ||
    live.service.toLowerCase() !== part.service ||
    (target.rowId !== null && live.id !== target.rowId) ||
    live.isGroup !== target.isGroup ||
    !target.members?.length ||
    live.participants.length !== target.members.length
  )
    throw new Error('imessage-send-target-changed');
  const memberKey = (member: { handle: string; kind: string; value: string }): string =>
    `${member.kind}\u0000${member.value}\u0000${member.handle}`;
  const frozen = target.members.map(memberKey).sort();
  const current = live.participants
    .map((raw) => {
      const mapped = sourceHandle(raw, context.region);
      if (!mapped) throw new Error('imessage-send-target-changed');
      return memberKey(mapped);
    })
    .sort();
  if (frozen.some((member, index) => member !== current[index])) throw new Error('imessage-send-target-changed');
}

function nativePart(part: ImessageAuthorizedPart, filePath: string | null): ImessageNativePart {
  const target =
    part.target.kind === 'direct'
      ? { kind: 'direct' as const, address: part.target.address }
      : { kind: 'conversation' as const, guid: part.target.guid };
  if (part.kind === 'text' && part.text) return { kind: 'text', target, service: part.service, text: part.text };
  if (part.kind === 'file' && filePath) return { kind: 'file', target, service: part.service, filePath };
  throw new Error('imessage-send-invalid-part');
}

export async function checkImessagePart(
  db: Db,
  partId: string,
  context: ImessageExecutionContext,
  options: ImessageSendWorkerOptions = {},
): Promise<ImessageSendPart> {
  options.signal?.throwIfAborted();
  await (options.validateStore ?? validateStore)(db, context);
  const part = getImessagePart(db, partId);
  if (!part) throw new Error('imessage-send-part-missing');
  if (part.state !== 'accepted') return part;
  if (!part.nativeGuid) return part;
  try {
    if (!(await inspectNativeIdentity(db, partId, context, options))) return part;
    const acquired = findObservedImessagePartIdentity(db, partId);
    return acquired ? markImessageObserved(db, partId, acquired.guid, (options.now ?? Date.now)()) : part;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    options.onNativeCheckError?.(error);
    return part;
  }
}

/** Launch repair never consumes a send authorization. */
export async function recoverImessageLaunch(
  db: Db,
  context: ImessageExecutionContext,
  input: { cutoff: number; highWater: number; batchLimit: 50; checksPerAccount: 4 },
  options: ImessageSendWorkerOptions = {},
): Promise<{ pages: number; checks: number }> {
  if (input.batchLimit !== 50 || input.checksPerAccount !== 4) throw new Error('imessage-send-recovery-bounds');
  await expireImessageLaunchWork(db, input.highWater, options.now ?? Date.now);
  options.signal?.throwIfAborted();
  await (options.validateStore ?? validateStore)(db, context);
  let cursor: string | undefined;
  let pages = 0;
  let checks = 0;
  do {
    options.signal?.throwIfAborted();
    const page = listImessageRecoverableParts(db, {
      accountId: context.accountId,
      cutoff: input.cutoff,
      highWater: input.highWater,
      ...(cursor ? { cursor } : {}),
      limit: 50,
    });
    pages++;
    for (const part of page.parts) {
      options.signal?.throwIfAborted();
      if (checks >= input.checksPerAccount) return { pages, checks };
      try {
        await checkImessagePart(db, part.id, context, options);
        checks++;
      } catch {
        // A disconnected, replaced or deleting store must not be inspected.
        return { pages, checks };
      }
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { pages, checks };
}

/** Local-only launch repair can run even when a native store is disconnected. */
export async function expireImessageLaunchWork(db: Db, highWater: number, now: () => number = Date.now): Promise<void> {
  while (expireImessageLaunchAuthorizations(db, highWater, now()) === 50) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

export async function runImessageSendWorker(
  db: Db,
  work: ImessageSendWork,
  context: ImessageExecutionContext,
  options: ImessageSendWorkerOptions = {},
): Promise<ImessageSendPart> {
  if (work.action === 'check') return checkImessagePart(db, work.partId, context, options);
  const signal = options.signal ?? new AbortController().signal;
  const now = options.now ?? Date.now;
  const ownership = options.createClient ? null : createImessageSendOwnership(context.draftFileRoot);
  const lease = ownership ? await ownership.acquire(signal) : null;
  let claimed = false;
  let handed = false;
  let client: ReturnType<NonNullable<ImessageSendWorkerOptions['createClient']>> | null = null;
  let pid: number | undefined;
  try {
    await (options.validateStore ?? validateStore)(db, context);
    signal.throwIfAborted();
    const authority = imessagePartAuthority(db, work.partId);
    if (!authority || authority.accountId !== context.accountId) throw new Error('imessage-send-part-missing');
    await (options.validateTarget ?? ((part, ctx) => validateTarget(part, ctx, options.readChats)))(authority, context);
    signal.throwIfAborted();
    // A claim is durable before the first native RPC. Every asynchronous
    // preflight below can still prove that no send request was handed over.
    const part = claimImessagePart(db, work.partId, work.authorizationId, context, now());
    claimed = true;
    const filePath = part.file
      ? await (options.verifyFile ?? verifiedImessageAttemptFile)(db, context.draftFileRoot, part.id, part.file.id)
      : null;
    await (options.validateStore ?? validateStore)(db, context);
    signal.throwIfAborted();
    const request = nativePart(part, filePath);
    client = (
      options.createClient ??
      ((ctx) => createImessageSendClient({ binaryPath: ctx.binaryPath, dbPath: ctx.chatDbPath }))
    )(context);
    await lease?.recordLaunchIntent();
    pid = client.start();
    if (lease) {
      if (pid === undefined) throw new Error('imessage-send-child-untracked');
      await lease.bindChild(-pid);
    }
    signal.throwIfAborted();
    handed = true;
    const result = await client.sendPart(request);
    return settleImessagePart(
      db,
      part.id,
      {
        kind: 'accepted',
        nativeGuid: result.nativeGuid,
        nativeRowId: result.nativeRowId,
      },
      now(),
    );
  } catch (error) {
    if (!claimed) throw error;
    // macOS refusing the Apple event (-1743) proves Messages never ran the request, so a denied part is Not sent
    // even after handoff (D6); every other failure after handoff stays uncertain.
    return settleImessagePart(
      db,
      work.partId,
      !handed
        ? { kind: 'failed-before-dispatch', errorCode: 'imessage-send-preflight-failed' }
        : error instanceof ImessageAutomationDeniedError
          ? { kind: 'failed-before-dispatch', errorCode: 'imessage-automation-denied' }
          : { kind: 'uncertain', errorCode: 'imessage-send-response-lost' },
      now(),
    );
  } finally {
    try {
      await client?.close();
      if (pid !== undefined && lease) await reapImessageProcessGroup(pid);
      await lease?.settle();
    } catch {
      // Keep the durable owner marker until a later quiescence check can prove
      // the helper and its descendants have ended.
    }
  }
}
