/** Private delivery journal. Only an explicit action creates a dispatch authorization. */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { requireChatAccount, requireConversation } from '../chat/chatLocalState';
import { getChatDraft, validateDraftTarget } from '../chat/chatDrafts';
import { slackAccount } from './slackAccounts';
import { validateSlackMentionIdentities } from './slackMentions';
import { slackConversation } from './slackConversations';
import { serializeSlackComposition } from '../../shared/web/slackCompose';
import type {
  SlackSendAction,
  SlackSendAttempt,
  SlackSendExecution,
  SlackSendOutcome,
  SlackSendReceipt,
  SlackSendState,
} from '../../shared/web/slackSend';
import { decodeCursor, encodeCursor, MalformedCursorError } from '../_cursor';

/**
 * The attempt states that end a send. A draft with an attempt in any other state cannot send again until that attempt
 * settles, and an `uncertain` attempt can be resent. An attempt with a successor (`predecessor_id`) is replaced by it.
 * The live profile step of the personal test profiles reads this set.
 */
export const SLACK_SEND_FINAL_STATES: readonly SlackSendState[] = ['acknowledged', 'rejected'];

interface AttemptRow {
  id: string;
  account_id: string;
  generation: number;
  team_id: string;
  self_id: string;
  draft_id: string;
  draft_revision: number;
  predecessor_id: string | null;
  conversation_id: string;
  parent_id: string | null;
  body: string;
  composition_json: string | null;
  payload: string;
  payload_digest: string;
  client_message_id: string;
  state: SlackSendAttempt['state'];
  error: string | null;
  retry_after: number | null;
  receipt_json: string | null;
  published: number;
  created_at: number;
  updated_at: number;
}
interface AuthorizationRow {
  id: string;
  attempt_id: string;
  generation: number;
  state: string;
  dispatched_at: number | null;
}
function attemptFromRow(row: AttemptRow): SlackSendAttempt {
  return {
    id: row.id,
    accountId: row.account_id,
    generation: row.generation,
    teamId: row.team_id,
    selfId: row.self_id,
    draftId: row.draft_id,
    draftRevision: row.draft_revision,
    predecessorId: row.predecessor_id,
    nativeConversationId: row.conversation_id,
    parentId: row.parent_id,
    body: row.body,
    composition: row.composition_json ? JSON.parse(row.composition_json) : null,
    payload: row.payload,
    payloadDigest: row.payload_digest,
    clientMessageId: row.client_message_id,
    state: row.state,
    error: row.error,
    retryAfter: row.retry_after,
    receipt: row.receipt_json ? JSON.parse(row.receipt_json) : null,
    published: !!row.published,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
/** Main's authorization fence reads ownership only; display snapshots belong to the reader. */
export function slackSendAttemptForClient(db: Db, accountId: string, clientMessageId: string): string | null {
  const row = db
    .prepare('SELECT id FROM slack_send_attempts WHERE account_id=? AND client_message_id=?')
    .get(accountId, clientMessageId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function slackSendAttemptAccount(db: Db, id: string): string | null {
  const row = db.prepare('SELECT account_id FROM slack_send_attempts WHERE id=?').get(id) as
    { account_id: string } | undefined;
  return row?.account_id ?? null;
}

export function slackSendDraftAccount(db: Db, draftId: string): string | null {
  const row = db
    .prepare('SELECT account_id FROM slack_send_attempts WHERE draft_id=? ORDER BY created_at DESC,id LIMIT 1')
    .get(draftId) as { account_id: string } | undefined;
  return row?.account_id ?? null;
}

export function getSlackSendAttempt(db: Db, id: string): SlackSendAttempt | null {
  const row = db.prepare('SELECT * FROM slack_send_attempts WHERE id=?').get(id) as AttemptRow | undefined;
  if (!row) return null;
  requireChatAccount(db, 'slack', row.account_id);
  return attemptFromRow(row);
}
export function getSlackSendDraftAttempt(db: Db, draftId: string): SlackSendAttempt | null {
  const row = db
    .prepare('SELECT id FROM slack_send_attempts WHERE draft_id=? ORDER BY created_at DESC,id LIMIT 1')
    .get(draftId) as { id: string } | undefined;
  return row ? getSlackSendAttempt(db, row.id) : null;
}
/**
 * A write transaction that takes the write lock first. A deferred one reads, and when another connection (an import in
 * the worker) commits before its first write, SQLite refuses the write at once (SQLITE_BUSY; busy_timeout cannot wait).
 */
function immediate<T>(db: Db, work: () => T): T {
  return db.transaction(work).immediate();
}
function needAttempt(db: Db, id: string): SlackSendAttempt {
  const attempt = getSlackSendAttempt(db, id);
  if (!attempt) throw new Error('slack-send-missing');
  return attempt;
}
function active(db: Db, accountId: string, now: number) {
  requireChatAccount(db, 'slack', accountId);
  const connection = getSourceConnection(db, accountId),
    account = slackAccount(db, accountId);
  if (!connection.enabled || connection.phase !== 'idle' || !account || account.session_lost_at !== null)
    throw new Error('slack-send-disconnected');
  if (account.paused_until !== null && account.paused_until > now) throw new Error('slack-send-retry-later');
  return { connection, account };
}
function validateTarget(db: Db, attempt: Pick<SlackSendAttempt, 'accountId' | 'nativeConversationId' | 'parentId'>) {
  requireConversation(db, {
    source: 'slack',
    accountId: attempt.accountId,
    nativeConversationId: attempt.nativeConversationId,
  });
  const conversation = slackConversation(db, attempt.accountId, attempt.nativeConversationId);
  if (!conversation || conversation.is_archived || conversation.unavailable_at !== null || conversation.is_member === 0)
    throw new Error('slack-send-target-unavailable');
  validateDraftTarget(db, {
    source: 'slack',
    accountId: attempt.accountId,
    nativeConversationId: attempt.nativeConversationId,
    parentId: attempt.parentId,
    recipients: [],
  });
}
function authorization(db: Db, id: string): AuthorizationRow | undefined {
  return db
    .prepare('SELECT id,attempt_id,generation,state,dispatched_at FROM slack_send_authorizations WHERE id=?')
    .get(id) as AuthorizationRow | undefined;
}
function addAuthorization(db: Db, attempt: SlackSendAttempt, id: string, generation: number, now: number) {
  db.prepare(
    `INSERT INTO slack_send_authorizations(id,attempt_id,ordinal,generation,state,created_at)
    SELECT ?,?,COALESCE(MAX(ordinal),0)+1,?,'prepared',? FROM slack_send_authorizations WHERE attempt_id=?`,
  ).run(id, attempt.id, generation, now, attempt.id);
}
export function acceptSlackSend(
  db: Db,
  action: Extract<SlackSendAction, { action: 'send' | 'resend' }>,
  now: number,
): SlackSendAttempt {
  return immediate(db, () => {
    const duplicate = authorization(db, action.requestId);
    const predecessorId = action.action === 'resend' ? action.attemptId : null;
    if (duplicate) {
      const previous = needAttempt(db, duplicate.attempt_id);
      if (
        previous.draftId !== action.draftId ||
        previous.draftRevision !== action.revision ||
        previous.predecessorId !== predecessorId
      )
        throw new Error('slack-send-action-conflict');
      return previous;
    }
    const previous = db
      .prepare(
        predecessorId
          ? 'SELECT id FROM slack_send_attempts WHERE predecessor_id=?'
          : 'SELECT id FROM slack_send_attempts WHERE draft_id=? AND draft_revision=? AND predecessor_id IS NULL',
      )
      .get(...(predecessorId ? [predecessorId] : [action.draftId, action.revision])) as { id: string } | undefined;
    if (previous) {
      const held = needAttempt(db, previous.id);
      if (held.draftId !== action.draftId || held.draftRevision !== action.revision)
        throw new Error('slack-send-action-conflict');
      return held;
    }
    const draft = getChatDraft(db, action.draftId);
    if (!draft || draft.source !== 'slack' || draft.revision !== action.revision || !draft.nativeConversationId)
      throw new Error('slack-send-draft-conflict');
    if (draft.files.length) throw new Error('slack-send-attachments-unsupported');
    const { connection, account } = active(db, draft.accountId, now);
    if (action.action === 'resend') {
      const predecessor = needAttempt(db, action.attemptId);
      if (
        action.acknowledgeDuplicateRisk !== true ||
        predecessor.state !== 'uncertain' ||
        (predecessor.draftId !== draft.id && getChatDraft(db, predecessor.draftId) !== null) ||
        predecessor.accountId !== draft.accountId ||
        predecessor.nativeConversationId !== draft.nativeConversationId ||
        predecessor.parentId !== draft.parentId
      )
        throw new Error('slack-send-resend-conflict');
    } else if (
      db
        .prepare(
          "SELECT 1 FROM slack_send_attempts WHERE draft_id=? AND state IN ('prepared','waiting','dispatching','uncertain') LIMIT 1",
        )
        .get(draft.id)
    ) {
      throw new Error('slack-send-unresolved');
    }
    validateTarget(db, {
      accountId: draft.accountId,
      nativeConversationId: draft.nativeConversationId,
      parentId: draft.parentId,
    });
    validateSlackMentionIdentities(db, draft.accountId, draft.slackComposition ?? null);
    const payload = serializeSlackComposition(draft.body, draft.slackComposition ?? null);
    const id = randomUUID(),
      clientId = randomUUID();
    db.prepare(
      `INSERT INTO slack_send_attempts(id,account_id,generation,team_id,self_id,draft_id,draft_revision,predecessor_id,
      conversation_id,parent_id,body,composition_json,payload,payload_digest,client_message_id,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'prepared',?,?)`,
    ).run(
      id,
      draft.accountId,
      connection.generation,
      account.team_id,
      account.user_id,
      draft.id,
      draft.revision,
      predecessorId,
      draft.nativeConversationId,
      draft.parentId,
      draft.body,
      draft.slackComposition ? JSON.stringify(draft.slackComposition) : null,
      payload,
      createHash('sha256').update(payload).digest('hex'),
      clientId,
      now,
      now,
    );
    const attempt = needAttempt(db, id);
    addAuthorization(db, attempt, action.requestId, connection.generation, now);
    return attempt;
  });
}
export function authorizeSlackRetry(db: Db, id: string, requestId: string, now: number): SlackSendAttempt {
  return immediate(db, () => {
    const attempt = needAttempt(db, id),
      duplicate = authorization(db, requestId);
    if (duplicate) {
      if (duplicate.attempt_id !== id) throw new Error('slack-send-action-conflict');
      return attempt;
    }
    if (attempt.state !== 'rejected') throw new Error('slack-send-not-retryable');
    if (attempt.retryAfter !== null && attempt.retryAfter > now) throw new Error('slack-send-retry-later');
    const { connection, account } = active(db, attempt.accountId, now);
    if (account.team_id !== attempt.teamId || account.user_id !== attempt.selfId)
      throw new Error('slack-send-account-changed');
    validateTarget(db, attempt);
    addAuthorization(db, attempt, requestId, connection.generation, now);
    db.prepare(
      "UPDATE slack_send_attempts SET state='prepared',error=NULL,retry_after=NULL,updated_at=? WHERE id=?",
    ).run(now, id);
    return needAttempt(db, id);
  });
}
export function pendingSlackAuthorization(db: Db, id: string): string | null {
  needAttempt(db, id);
  return (
    (
      db
        .prepare(
          "SELECT id FROM slack_send_authorizations WHERE attempt_id=? AND state='prepared' ORDER BY ordinal DESC LIMIT 1",
        )
        .get(id) as { id: string } | undefined
    )?.id ?? null
  );
}
export function slackSendDispatchedAt(db: Db, id: string): number | null {
  needAttempt(db, id);
  return (
    (
      db
        .prepare(
          'SELECT dispatched_at FROM slack_send_authorizations WHERE attempt_id=? AND dispatched_at IS NOT NULL ORDER BY ordinal DESC LIMIT 1',
        )
        .get(id) as { dispatched_at: number } | undefined
    )?.dispatched_at ?? null
  );
}
export function claimSlackSend(db: Db, id: string, authorizationId: string, now: number): SlackSendExecution {
  return immediate(db, () => {
    const attempt = needAttempt(db, id),
      { connection, account } = active(db, attempt.accountId, now);
    const auth = authorization(db, authorizationId);
    if (
      !auth ||
      auth.attempt_id !== id ||
      auth.state !== 'prepared' ||
      !['prepared', 'waiting'].includes(attempt.state)
    )
      throw new Error('slack-send-already-claimed');
    if (
      auth.generation !== connection.generation ||
      account.team_id !== attempt.teamId ||
      account.user_id !== attempt.selfId
    )
      throw new Error('slack-send-account-changed');
    validateTarget(db, attempt);
    validateSlackMentionIdentities(db, attempt.accountId, attempt.composition);
    db.prepare("UPDATE slack_send_authorizations SET state='dispatching',dispatched_at=? WHERE id=?").run(
      now,
      authorizationId,
    );
    db.prepare("UPDATE slack_send_attempts SET state='dispatching',updated_at=? WHERE id=?").run(now, id);
    return { ...needAttempt(db, id), generation: auth.generation, authorizationId, dispatchedAt: now };
  });
}
function validateReceipt(attempt: SlackSendAttempt, receipt: SlackSendReceipt) {
  if (
    receipt.teamId !== attempt.teamId ||
    receipt.selfId !== attempt.selfId ||
    receipt.conversationId !== attempt.nativeConversationId ||
    receipt.threadTs !== attempt.parentId ||
    receipt.clientMessageId !== attempt.clientMessageId ||
    !/^\d+\.\d{6}$/.test(receipt.ts)
  )
    throw new Error('slack-send-receipt-mismatch');
}
export function settleSlackSend(db: Db, id: string, outcome: SlackSendOutcome, now: number): SlackSendAttempt {
  return immediate(db, () => {
    const attempt = needAttempt(db, id);
    if (outcome.state === 'acknowledged') validateReceipt(attempt, outcome.receipt);
    if (attempt.state === 'acknowledged') return attempt;
    const code =
      outcome.state === 'acknowledged'
        ? null
        : /^[a-z][a-z0-9-]{0,95}$/.test(outcome.code)
          ? outcome.code
          : 'slack-send-failed';
    const retryAfter =
      outcome.state === 'rejected' && Number.isSafeInteger(outcome.retryAfter) ? outcome.retryAfter! : null;
    db.prepare(
      'UPDATE slack_send_attempts SET state=?,error=?,retry_after=?,receipt_json=?,updated_at=? WHERE id=?',
    ).run(
      outcome.state,
      code,
      retryAfter,
      outcome.state === 'acknowledged' ? JSON.stringify(outcome.receipt) : null,
      now,
      id,
    );
    db.prepare(
      "UPDATE slack_send_authorizations SET state=?,outcome_json=? WHERE attempt_id=? AND state IN ('prepared','dispatching')",
    ).run(
      outcome.state,
      JSON.stringify(outcome.state === 'acknowledged' ? outcome : { state: outcome.state, code, retryAfter }),
      id,
    );
    return needAttempt(db, id);
  });
}
export function recoverSlackSendAttempts(db: Db, accountId: string, limit: number, now: number): number {
  requireChatAccount(db, 'slack', accountId);
  const rows = db
    .prepare(
      "SELECT id,state FROM slack_send_attempts WHERE account_id=? AND state IN ('prepared','waiting','dispatching') ORDER BY created_at,id LIMIT ?",
    )
    .all(accountId, Math.max(1, Math.min(50, Math.trunc(limit)))) as { id: string; state: string }[];
  for (const row of rows)
    settleSlackSend(
      db,
      row.id,
      { state: row.state === 'dispatching' ? 'uncertain' : 'rejected', code: 'slack-send-interrupted' },
      now,
    );
  return rows.length;
}
export function recoverSlackSendAttempt(db: Db, id: string, cutoff: number, now: number): SlackSendAttempt {
  return immediate(db, () => {
    const attempt = needAttempt(db, id);
    const latest = db
      .prepare('SELECT created_at FROM slack_send_authorizations WHERE attempt_id=? ORDER BY ordinal DESC LIMIT 1')
      .get(id) as { created_at: number } | undefined;
    if (!latest || latest.created_at >= cutoff || !['prepared', 'waiting', 'dispatching'].includes(attempt.state))
      return attempt;
    return settleSlackSend(
      db,
      id,
      { state: attempt.state === 'dispatching' ? 'uncertain' : 'rejected', code: 'slack-send-interrupted' },
      now,
    );
  });
}
export function cancelSlackSend(db: Db, id: string, now: number): SlackSendAttempt {
  const attempt = needAttempt(db, id);
  if (!['prepared', 'waiting', 'dispatching'].includes(attempt.state)) return attempt;
  return settleSlackSend(
    db,
    id,
    { state: attempt.state === 'dispatching' ? 'uncertain' : 'rejected', code: 'slack-send-cancelled' },
    now,
  );
}
export function markSlackSendPublished(db: Db, id: string, now: number): void {
  immediate(db, () => {
    const attempt = needAttempt(db, id);
    if (attempt.state !== 'acknowledged') throw new Error('slack-send-not-acknowledged');
    db.prepare('UPDATE slack_send_attempts SET published=1,updated_at=? WHERE id=?').run(now, id);
    db.prepare('DELETE FROM chat_drafts WHERE id=? AND account_id=? AND revision=?').run(
      attempt.draftId,
      attempt.accountId,
      attempt.draftRevision,
    );
  });
}
export function retainSlackSendProviderMessage(db: Db, id: string, raw: unknown): void {
  const attempt = needAttempt(db, id);
  if (attempt.state !== 'acknowledged' || raw === null || raw === undefined) return;
  const json = JSON.stringify(raw);
  if (Buffer.byteLength(json, 'utf8') > 1024 * 1024) throw new Error('slack-send-provider-data-too-large');
  db.prepare('UPDATE slack_send_attempts SET provider_message_json=? WHERE id=?').run(json, id);
}
export function slackSendProviderMessage(db: Db, id: string): unknown {
  needAttempt(db, id);
  const row = db.prepare('SELECT provider_message_json FROM slack_send_attempts WHERE id=?').get(id) as {
    provider_message_json: string | null;
  };
  return row.provider_message_json ? JSON.parse(row.provider_message_json) : null;
}
export function listSlackSendAttempts(
  db: Db,
  request: { accountId: string; draftId?: string; conversationId?: string; cursor?: string; limit?: number },
) {
  requireChatAccount(db, 'slack', request.accountId);
  const limit = Math.max(1, Math.min(50, Math.trunc(request.limit ?? 50))),
    prefix = `${request.accountId}:${request.draftId ?? ''}:${request.conversationId ?? ''}:`;
  const cursor = request.cursor ? decodeCursor(request.cursor) : null;
  if (cursor && !cursor.id.startsWith(prefix)) throw new MalformedCursorError('slack-send-cursor-scope');
  const rows = db
    .prepare(
      `SELECT * FROM slack_send_attempts WHERE account_id=? ${request.draftId ? 'AND draft_id=?' : ''}
    ${request.conversationId ? 'AND conversation_id=?' : ''}
    ${cursor ? 'AND (created_at<? OR (created_at=? AND id>?))' : ''} ORDER BY created_at DESC,id LIMIT ?`,
    )
    .all(
      request.accountId,
      ...(request.draftId ? [request.draftId] : []),
      ...(request.conversationId ? [request.conversationId] : []),
      ...(cursor ? [cursor.timestamp, cursor.timestamp, cursor.id.slice(prefix.length)] : []),
      limit + 1,
    ) as AttemptRow[];
  const page = rows.slice(0, limit),
    last = page.at(-1);
  return {
    items: page.map(attemptFromRow),
    nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, prefix + last.id) : null,
  };
}
