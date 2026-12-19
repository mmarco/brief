import type { Db } from '../../../db';
import { writeWithoutHolding } from '../../../db/writeRetry';
import {
  acceptSlackSend,
  authorizeSlackRetry,
  cancelSlackSend,
  getSlackSendAttempt,
  pendingSlackAuthorization,
  settleSlackSend,
} from '../../../db/slack/slackSendAttempts';
import type { SlackSendAction, SlackSendAttempt, SlackSendChange } from '../../../shared/web/slackSend';
import type { SlackSendWork } from '../../workers/slackSendWorker';
import { describeSyncError } from '../../sourceSyncErrors';
import { getChatDraft } from '../../../db/chat/chatDrafts';
import { liveTestSendRefusal } from '../../liveTestGuard';
import { GROUP_AUDIENCE, slackConversationAudience, slackSelf } from '../../liveTestRecipients';
import { requestConversationImport } from '../../conversationImport';

interface Dependencies {
  db(): Db;
  execute(
    request: SlackSendWork,
    accountId: string,
    signal: AbortSignal,
    changed: (state: import('../../../shared/web/slackSend').SlackSendState) => void,
  ): Promise<SlackSendAttempt>;
  changed(event: SlackSendChange): void;
  announce(accountId: string): void;
  now?: () => number;
}
export function createSlackSending(deps: Dependencies) {
  const runs = new Map<string, { accountId: string; abort: AbortController; promise: Promise<void> }>();
  let sequence = 0;
  const now = deps.now ?? Date.now;
  const changed = (a: SlackSendAttempt) =>
    deps.changed({ attemptId: a.id, accountId: a.accountId, state: a.state, sequence: ++sequence });
  function start(attempt: SlackSendAttempt, work: SlackSendWork): Promise<void> {
    const running = runs.get(attempt.id);
    if (running) return running.promise;
    const abort = new AbortController();
    const promise = Promise.resolve().then(async () => {
      try {
        const result = await deps.execute(work, attempt.accountId, abort.signal, (state) => {
          try {
            if (getSlackSendAttempt(deps.db(), attempt.id)) changed({ ...attempt, state });
          } catch {
            /* Account removal fences late progress. */
          }
        });
        // A deleted account must not receive a late mutation or a resurrection announcement.
        const current = getSlackSendAttempt(deps.db(), attempt.id);
        if (!current) return;
        changed(current);
        if (result.published) deps.announce(attempt.accountId);
        // Slack acknowledged the send: its conversation imports at once (messaging-polish D6).
        if (result.state === 'acknowledged')
          requestConversationImport({
            accountId: current.accountId,
            generation: current.generation,
            source: 'slack',
            nativeConversationId: current.nativeConversationId,
          });
      } catch (error) {
        console.warn('[slack] send work failed:', describeSyncError(error));
        try {
          const current = getSlackSendAttempt(deps.db(), attempt.id);
          if (!current || !['prepared', 'waiting', 'dispatching'].includes(current.state)) return;
          const settled = await writeWithoutHolding(deps.db(), () =>
            settleSlackSend(
              deps.db(),
              current.id,
              { state: current.state === 'dispatching' ? 'uncertain' : 'rejected', code: 'slack-send-interrupted' },
              now(),
            ),
          );
          changed(settled);
        } catch {
          /* Deleting accounts are fenced; their cleanup owns the journal. */
        }
      } finally {
        runs.delete(attempt.id);
      }
    });
    runs.set(attempt.id, { accountId: attempt.accountId, abort, promise });
    return promise;
  }
  /**
   * The live test send guard (add-personal-test-profiles D12), before a send, a resend or a retry is recorded: the
   * draft's conversation, or the attempt's. Only a direct message passes; a channel or a group DM is refused. A
   * refusal records nothing; the draft keeps its text.
   */
  function refuseOutsideAllowlist(db: Db, action: SlackSendAction): void {
    const held =
      action.action === 'send' ? getChatDraft(db, action.draftId) : getSlackSendAttempt(db, action.attemptId);
    const accountId = held?.accountId ?? '';
    const refusal = liveTestSendRefusal({
      sourceKind: 'slack',
      ...(held?.nativeConversationId
        ? slackConversationAudience(db, accountId, held.nativeConversationId)
        : GROUP_AUDIENCE),
      self: slackSelf(db, accountId),
    });
    if (refusal) throw new Error(refusal);
  }
  async function action(action: SlackSendAction): Promise<SlackSendAttempt> {
    const db = deps.db();
    if (action.action === 'send' || action.action === 'resend' || action.action === 'retry')
      refuseOutsideAllowlist(db, action);
    if (action.action === 'send' || action.action === 'resend') {
      const attempt = await writeWithoutHolding(db, () => acceptSlackSend(db, action, now()));
      changed(attempt);
      const authorizationId = pendingSlackAuthorization(db, attempt.id);
      if (authorizationId) void start(attempt, { action: 'execute', attemptId: attempt.id, authorizationId });
      return attempt;
    }
    if (action.action === 'retry') {
      const attempt = await writeWithoutHolding(db, () =>
        authorizeSlackRetry(db, action.attemptId, action.requestId, now()),
      );
      changed(attempt);
      const authorizationId = pendingSlackAuthorization(db, attempt.id);
      if (authorizationId) void start(attempt, { action: 'execute', attemptId: attempt.id, authorizationId });
      return attempt;
    }
    const attempt = getSlackSendAttempt(db, action.attemptId);
    if (!attempt) throw new Error('slack-send-missing');
    if (action.action === 'cancel') {
      const result = await writeWithoutHolding(db, () => cancelSlackSend(db, attempt.id, now()));
      runs.get(attempt.id)?.abort.abort();
      changed(result);
      return result;
    }
    void start(attempt, { action: 'check', attemptId: attempt.id });
    return attempt;
  }
  async function quiesce(accountId?: string): Promise<void> {
    const held = [...runs.values()].filter((run) => accountId === undefined || run.accountId === accountId);
    for (const run of held) run.abort.abort();
    await Promise.allSettled(held.map((run) => run.promise));
  }
  const recover = (attempt: SlackSendAttempt, recoveryCutoff: number, networkCheck: boolean): Promise<void> => {
    return start(attempt, { action: 'recover', attemptId: attempt.id, recoveryCutoff, networkCheck });
  };
  return { action, quiesce, recover };
}
