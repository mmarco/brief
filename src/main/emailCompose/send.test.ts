import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { createEmailDraft, saveEmailDraft } from '../../db/email-compose/drafts';
import { recordProviderRevision } from '../../db/email-compose/revisions';
import { addEmailFile, emailFileForOperation } from '../../db/email-compose/files';
import { authorizeEmailAttempt, consumeEmailAuthorization, getEmailAttempt } from '../../db/email-compose/attempts';
import { beginEmailOperation } from '../../db/email-compose/operations';
import type { EmailAttempt } from '../../db/email-compose/types';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftSnapshot,
} from '../../shared/node/emailComposeProvider';
import type { ComposeState } from '../../shared/web/emailCompose';
import type { ConfirmationTimers } from '../../shared/web/sendConfirmation';
import { describeSyncError } from '../sourceSyncErrors';
import { EmailSendCoordinator, QUIT_SEND_SETTLE_MS } from './send';
import { requestConversationImport } from '../conversationImport';
import { installLiveProfileGuard, installOrdinaryLiveGuard, installTestLiveGuard } from '../testing/liveTestGuard';

vi.mock('../conversationImport', () => ({ requestConversationImport: vi.fn() }));

let db: Db, sender: EmailSendCoordinator, provider: EmailComposeProvider, snapshot: ProviderDraftSnapshot;
let draftId: string, dispatch: ReturnType<typeof vi.fn>, checks: ReturnType<typeof vi.fn>;
const fields = { to: 'ana@example.test', cc: '', bcc: '', subject: 'Subject', markdown: 'Hello' };
beforeEach(() => {
  vi.useFakeTimers();
  db = open(':memory:');
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const fence = { provider: 'gmail' as const, accountId: active.account.id, generation: active.connection.generation };
  const draft = createEmailDraft(db, { ...fence, kind: 'new', fields, now: Date.now() });
  draftId = draft.id;
  snapshot = {
    binding: { ...fence, draftId: 'native', messageId: 'message' },
    revision: { provider: 'gmail', token: 'revision', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: [fields.to],
      cc: [],
      bcc: [],
      subject: fields.subject,
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId,
    operationId: 'save',
    localRevision: 1,
    snapshot,
    stage: 'committed',
    now: Date.now(),
  });
  dispatch = vi.fn(async () => ({ kind: 'accepted' as const, evidence: null }));
  checks = vi.fn(async () => ({ kind: 'unknown' as const }));
  provider = {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    readDraft: async () => ({ kind: 'found', snapshot }),
    saveDraft: async () => {
      throw new Error('not a send operation');
    },
    discardDraft: async () => {
      throw new Error('not a send operation');
    },
    dispatch,
    checkOutcome: checks,
  };
  sender = makeSender();
});
function makeSender(
  emit: (id: string, state: ComposeState) => void = () => {},
  onReplyConfirmed: (parentRecordId: string, sentAt: number, accountId: string) => void = () => {},
  materialize: (attempt: EmailAttempt) => Promise<ProviderDraftSnapshot['message']> = async (attempt) => ({
    ...attempt.snapshot.message,
    files: [],
  }),
) {
  return new EmailSendCoordinator({
    db: () => db,
    now: Date.now,
    provider: () => provider,
    materialize,
    emit,
    onReplyConfirmed,
  });
}
/** A second draft whose committed snapshot carries `thread`, as a reply, reply-all or forward does. */
function threadedDraft(thread: ProviderDraftSnapshot['message']['thread']): string {
  const fence = {
    provider: 'gmail' as const,
    accountId: snapshot.binding.accountId,
    generation: snapshot.binding.generation,
  };
  const draft = createEmailDraft(db, { ...fence, kind: 'new', fields, now: Date.now() });
  snapshot = { ...snapshot, message: { ...snapshot.message, thread } };
  recordProviderRevision(db, {
    draftId: draft.id,
    operationId: 'save',
    localRevision: 1,
    snapshot,
    stage: 'committed',
    now: Date.now(),
  });
  return draft.id;
}
const thread = (kind: 'reply' | 'reply-all' | 'forward') => ({
  kind,
  parentRecordId: 'gmail:parent',
  nativeParentId: 'parent-native',
  inReplyTo: '<parent@example.test>',
  references: ['<parent@example.test>'],
});
it('settles a staged local draft read failure without dispatch', async () => {
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
  const save = vi.fn(async () => ({ kind: 'saved' as const, snapshot }));
  provider.saveDraft = save;
  provider.readDraft = async () => ({ kind: 'gone' });
  const attempt = await sender.request(draftId, 1, async () => snapshot.message);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(save).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('not-sent');
});
// Value: protects=the provider mailbox after a refused local Send; fails_when=the draft that Brief staged for the send
// stays at the provider with no owner in Brief, so Discard cannot remove it; why_new=2 refused real Gmail sends left 2
// drafts in Gmail (2026-12-15); seam=EmailSendCoordinator with a provider double
it('removes the draft that it staged when the provider read-back is refused, and logs the code', async () => {
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
  const candidate = { ...snapshot.binding, draftId: 'staged', messageId: 'staged-message' };
  const current = {
    ...snapshot,
    binding: candidate,
    revision: { ...snapshot.revision, token: 'staged-revision' },
    message: { ...snapshot.message, html: '<div>changed</div>' },
  };
  provider.saveDraft = vi.fn(async () => ({ kind: 'conflict' as const, current, candidate }));
  const discard = vi.fn(async (_input: unknown) => ({ kind: 'discarded' as const }));
  provider.discardDraft = discard;
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const attempt = await sender.request(draftId, 1, async () => snapshot.message);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).not.toHaveBeenCalled();
    expect(getEmailAttempt(db, attempt.id)?.state).toBe('not-sent');
    expect(db.prepare('SELECT outcome_json FROM email_compose_attempts WHERE id=?').pluck().get(attempt.id)).toContain(
      'email-compose-stage-conflict',
    );
    expect(discard).toHaveBeenCalledOnce();
    expect(discard.mock.calls[0]![0]).toMatchObject({
      logicalDraftId: draftId,
      binding: candidate,
      expectedRevision: current.revision,
    });
    expect(warn.mock.calls.map((call) => call.join(' ')).join('\n')).toContain('email-compose-stage-conflict');
    expect(warn.mock.calls.map((call) => call.join(' ')).join('\n')).not.toMatch(/example\.test|Subject|Hello/);
  } finally {
    warn.mockRestore();
  }
});

it('settles a refused stage as not sent when the staged draft cannot be removed or is not known', async () => {
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
  const candidate = { ...snapshot.binding, draftId: 'staged', messageId: 'staged-message' };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    provider.saveDraft = vi.fn(async () => ({
      kind: 'conflict' as const,
      current: { ...snapshot, binding: candidate },
      candidate,
    }));
    provider.discardDraft = vi.fn(async () => {
      throw new Error('provider page closed');
    });
    const first = await sender.request(draftId, 1, async () => snapshot.message);
    await vi.advanceTimersByTimeAsync(0);
    expect(getEmailAttempt(db, first.id)?.state).toBe('not-sent');
    expect(warn.mock.calls.map((call) => call.join(' ')).join('\n')).toContain('staged draft not removed');

    const discard = vi.fn(async () => ({ kind: 'discarded' as const }));
    provider.discardDraft = discard;
    provider.saveDraft = vi.fn(async () => ({ kind: 'conflict' as const, current: null, candidate: null }));
    const second = await sender.request(draftId, 1, async () => snapshot.message);
    await vi.advanceTimersByTimeAsync(0);
    expect(getEmailAttempt(db, second.id)?.state).toBe('not-sent');
    expect(discard).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it('dispatches a local Gmail attachment using its leased private file after provider readback', async () => {
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
  const selected = addEmailFile(db, {
    draftId,
    accountId: snapshot.binding.accountId,
    generation: snapshot.binding.generation,
    revision: 1,
    name: 'report.txt',
    mimeType: 'text/plain',
    size: 5,
    sha256: 'b'.repeat(64),
    storageKey: 'selected',
    now: Date.now(),
  });
  const selectedMessage = {
    ...snapshot.message,
    files: [
      {
        id: selected.id,
        name: selected.name,
        mimeType: selected.mimeType,
        size: selected.size,
        sha256: selected.sha256,
        path: 'private-selected',
      },
    ],
  };
  const staged = {
    ...snapshot,
    message: {
      ...selectedMessage,
      files: [
        {
          ...selectedMessage.files[0]!,
          id: 'provider-observed',
          mimeType: 'application/octet-stream',
          path: 'provider-observed',
        },
      ],
    },
  };
  provider.saveDraft = vi.fn(async () => ({ kind: 'saved' as const, snapshot: staged }));
  provider.readDraft = async () => ({ kind: 'found', snapshot: staged });
  sender = makeSender(
    () => {},
    () => {},
    async (attempt) => ({
      ...attempt.snapshot.message,
      files: attempt.snapshot.message.files.map((file) => {
        if (!emailFileForOperation(db, attempt.draftId, file.id, attempt.id))
          throw new Error('email-compose-file-unavailable');
        return { ...file, path: 'private-selected' };
      }),
    }),
  );
  const attempt = await sender.request(draftId, 1, async () => selectedMessage);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls[0]?.[0].message.files[0]?.id).toBe(selected.id);
});
it('checks exact durable local-stage evidence after an interrupted handoff without sending', async () => {
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
  const attempt = authorizeEmailAttempt(db, draftId, 1, Date.now() - 6_000, snapshot.message);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, Date.now())).toBe(true);
  const operation = beginEmailOperation(db, draftId, 1, 'save', Date.now(), snapshot.message);
  recordProviderRevision(db, {
    draftId,
    operationId: operation.id,
    localRevision: 1,
    snapshot,
    stage: 'prepared',
    now: Date.now(),
  });
  const result = await sender.checkOutcome(attempt.id);
  expect(result).toMatchObject({ kind: 'not-sent', code: 'email-compose-stage-not-dispatched' });
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('not-sent');
  expect(dispatch).not.toHaveBeenCalled();
});
// Value: protects=a mail reply confirmed in Brief clears its conversation before the next source check, and nothing
// else does (spec "The user can mark a conversation done": a mail reply, a forward, an uncertain send; D7);
// fails_when=a forward, a new message or an unconfirmed attempt calls the hook, or a confirmed reply calls it twice;
// seam=EmailSendDeps.onReplyConfirmed.
it.each(['reply', 'reply-all'] as const)('a confirmed %s calls onReplyConfirmed once with its parent', async (kind) => {
  await sender.stop();
  const confirmed = vi.fn();
  sender = makeSender(undefined, confirmed);
  const id = threadedDraft(thread(kind));
  dispatch.mockImplementation(async () => ({ kind: 'unknown' as const }));
  const attempt = await sender.send(id, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(confirmed).not.toHaveBeenCalled();
  checks.mockImplementation(async () => ({
    kind: 'sent-confirmed' as const,
    evidence: { nativeMessageId: 'sent', observedAt: Date.now() },
  }));
  await sender.checkOutcome(attempt.id);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  expect(confirmed).toHaveBeenCalledTimes(1);
  // The dispatch time (not the confirmation time) and the attempt's own account (fix round 1, I2 and M2).
  const held = getEmailAttempt(db, attempt.id)!;
  expect(held.dispatchedAt).not.toBeNull();
  expect(confirmed).toHaveBeenCalledWith('gmail:parent', held.dispatchedAt, snapshot.binding.accountId);
  await expect(sender.checkOutcome(attempt.id)).rejects.toThrow('email-compose-no-uncertain-attempt');
  expect(confirmed).toHaveBeenCalledTimes(1);
});
// Value: protects=the reply hook runs exactly once when a dispatch result and a Check again both confirm (fix round 1,
// M1); fails_when=each outcome call acts on its own stale attempt state; seam=EmailSendCoordinator.outcome.
it('calls onReplyConfirmed once when the dispatch and a concurrent check both confirm', async () => {
  await sender.stop();
  const confirmed = vi.fn();
  sender = makeSender(undefined, confirmed);
  const sent = { kind: 'sent-confirmed' as const, evidence: { nativeMessageId: 'sent', observedAt: Date.now() } };
  let release: () => void = () => {};
  dispatch.mockImplementation(() => new Promise((resolve) => (release = () => resolve(sent))));
  checks.mockImplementation(async () => sent);
  const attempt = await sender.send(threadedDraft(thread('reply')), 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('dispatching');
  await sender.checkOutcome(attempt.id);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  expect(confirmed).toHaveBeenCalledTimes(1);
});
it('a reply confirmed at dispatch calls onReplyConfirmed; a forward or a new message does not', async () => {
  await sender.stop();
  const confirmed = vi.fn();
  sender = makeSender(undefined, confirmed);
  dispatch.mockImplementation(async () => ({
    kind: 'sent-confirmed' as const,
    evidence: { nativeMessageId: 'sent', observedAt: Date.now() },
  }));
  for (const value of [thread('forward'), null]) {
    const attempt = await sender.send(threadedDraft(value), 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  }
  expect(confirmed).not.toHaveBeenCalled();
  await sender.send(threadedDraft(thread('reply')), 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(confirmed).toHaveBeenCalledTimes(1);
});
it.each([
  ['accepted', { kind: 'accepted' as const, evidence: null }],
  ['not-sent', { kind: 'not-sent' as const, code: 'provider-refused' }],
  ['unknown', { kind: 'unknown' as const }],
])('a reply whose send is %s does not call onReplyConfirmed', async (state, result) => {
  await sender.stop();
  const confirmed = vi.fn();
  sender = makeSender(undefined, confirmed);
  dispatch.mockImplementation(async () => result);
  const attempt = await sender.send(threadedDraft(thread('reply')), 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe(state);
  expect(confirmed).not.toHaveBeenCalled();
});
// Value: protects=the reply mark uses the dispatch time only, never the attempt's last update, so a late update never
// covers a message that arrived after the send; fails_when=the hook runs with updatedAt when dispatchedAt is null;
// why_new=final branch review M5 (prioritized-attention-by-turn D7); seam=EmailSendCoordinator.outcome.
it('a confirmed reply with no dispatch time does not call onReplyConfirmed and still reports sent', async () => {
  await sender.stop();
  const confirmed = vi.fn();
  const emitted: ComposeState[] = [];
  sender = makeSender((_id, state) => emitted.push(state), confirmed);
  const id = threadedDraft(thread('reply'));
  dispatch.mockImplementation(async () => {
    db.prepare('UPDATE email_compose_attempts SET dispatched_at=NULL WHERE draft_id=?').run(id);
    return { kind: 'sent-confirmed' as const, evidence: { nativeMessageId: 'sent', observedAt: Date.now() } };
  });
  const attempt = await sender.send(id, 1);
  await vi.advanceTimersByTimeAsync(0);
  const held = getEmailAttempt(db, attempt.id)!;
  expect(held.state).toBe('sent-confirmed');
  expect(held.dispatchedAt).toBeNull();
  expect(confirmed).not.toHaveBeenCalled();
  expect(emitted.at(-1)).toEqual({ state: 'sent' });
});
it('a stopped reply does not call onReplyConfirmed', async () => {
  await sender.stop();
  const confirmed = vi.fn();
  sender = makeSender(undefined, confirmed);
  const id = threadedDraft(thread('reply'));
  const attempt = await sender.send(id, 1);
  await sender.stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('cancelled');
  expect(dispatch).not.toHaveBeenCalled();
  expect(confirmed).not.toHaveBeenCalled();
});
afterEach(async () => {
  await sender.stop();
  db.close();
  vi.useRealTimers();
});
it('retains acceptance when a later outcome check has no new evidence', async () => {
  const states: string[] = [];
  await sender.stop();
  sender = makeSender((_id, state) => states.push(state.state));
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  await sender.checkOutcome(attempt.id);
  expect(states).toEqual(['sending', 'accepted']);
  expect(states.at(-1)).toBe('accepted');
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
});
it('aborts and awaits owned read-only outcome checks before shutdown', async () => {
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  let aborted = false;
  provider.checkOutcome = async (_ref, signal) =>
    new Promise((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          resolve({ kind: 'unknown' });
        },
        { once: true },
      );
    });
  const checking = sender.checkOutcome(attempt.id);
  await sender.stop();
  expect(aborted).toBe(true);
  await checking;
});
it('consumes authorization and dispatches once without advancing time', async () => {
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
  await expect(sender.send(draftId, 1)).rejects.toThrow('attempt-held');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('editing invalidates an unconsumed attempt', async () => {
  await sender.send(draftId, 1);
  saveEmailDraft(db, draftId, 1, { ...fields, markdown: 'Edited' }, Date.now());
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).not.toHaveBeenCalled();
});
it('detects an external edit before dispatch and never invokes Send', async () => {
  snapshot = { ...snapshot, revision: { ...snapshot.revision, token: 'external' } };
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).not.toHaveBeenCalled();
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('cancelled');
});
it('preserves lost dispatch results across restart and Check again is read-only', async () => {
  dispatch.mockImplementation(async () => {
    throw new Error('lost-response');
  });
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  await sender.stop();
  sender = makeSender();
  await sender.checkOutcome(attempt.id);
  await sender.checkOutcome(attempt.id);
  expect(checks).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(1);
  await expect(sender.send(draftId, 1)).rejects.toThrow('attempt-held');
});
it('fences a disabled account before consuming authorization', async () => {
  const attempt = await sender.send(draftId, 1);
  setSourceEnabled(db, attempt.accountId, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).not.toHaveBeenCalled();
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('cancelled');
});
it('does not dispatch a pending authorization during shutdown or a new coordinator launch', async () => {
  const attempt = await sender.send(draftId, 1);
  await sender.stop();
  sender = makeSender();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('cancelled');
  expect(dispatch).not.toHaveBeenCalled();
});

// complete-uat-ws08-compose-sending 1.2: characterization of the shipped send rules (REV-07, D1). Each test
// counts provider dispatches; Check again only ever calls the provider's read-only checkOutcome.
it('a send whose response is lost stays unknown and Check again reads only', async () => {
  const states: string[] = [];
  await sender.stop();
  sender = makeSender((_id, state) => states.push(state.state));
  dispatch.mockImplementation(async () => ({ kind: 'unknown' as const }));
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  expect(states).toEqual(['sending', 'unknown']);
  expect(await sender.checkOutcome(attempt.id)).toEqual({ kind: 'unknown' });
  expect(await sender.checkOutcome(attempt.id)).toEqual({ kind: 'unknown' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(checks).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  await expect(sender.send(draftId, 1)).rejects.toThrow('attempt-held');
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('a gone draft at Check again without Sent evidence stays unknown', async () => {
  dispatch.mockImplementation(async () => {
    throw new Error('lost-response');
  });
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  const reads = vi.fn(async () => ({ kind: 'gone' as const }));
  provider.readDraft = reads;
  await sender.stop();
  sender = makeSender();
  expect(await sender.checkOutcome(attempt.id)).toEqual({ kind: 'unknown' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  expect(checks).toHaveBeenCalledTimes(1);
  expect(reads).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('matching Sent evidence confirms the attempt', async () => {
  const states: string[] = [];
  await sender.stop();
  sender = makeSender((_id, state) => states.push(state.state));
  dispatch.mockImplementation(async () => ({ kind: 'unknown' as const }));
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  expect(await sender.checkOutcome(attempt.id)).toEqual({ kind: 'unknown' });
  const evidence = { nativeMessageId: 'exact-sent-id', observedAt: Date.now() };
  checks.mockImplementation(async () => ({ kind: 'sent-confirmed' as const, evidence }));
  expect(await sender.checkOutcome(attempt.id)).toEqual({ kind: 'sent-confirmed', evidence });
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  expect(states.at(-1)).toBe('sent');
  expect(checks).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('stop(accountId) still cancels without dispatch', async () => {
  const attempt = await sender.send(draftId, 1);
  await sender.stop(attempt.accountId);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(dispatch).toHaveBeenCalledTimes(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('cancelled');
  // An account stop is scoped: the coordinator still sends a new explicit Send, once.
  const next = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, next.id)?.state).toBe('accepted');
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
/** A provider call that answers only after abort, and only once released, like gog between SIGTERM and close. */
function settlesAfterAbort() {
  const state = { aborted: false, release: () => {} };
  const released = new Promise<void>((resolve) => (state.release = resolve));
  const call = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          state.aborted = true;
          void released.then(() => reject(new Error('aborted')));
        },
        { once: true },
      );
    });
  return { state, call };
}
function settledFlag(promise: Promise<unknown>) {
  const flag = { settled: false };
  void promise.then(() => (flag.settled = true));
  return flag;
}
it('quit waits for the one dispatch already in flight and rejects late sends', async () => {
  const response = deferred<{ kind: 'accepted'; evidence: null }>();
  dispatch.mockImplementation(() => response.promise);
  const attempt = await sender.send(draftId, 1);
  const draining = sender.drainForQuit();
  const drained = settledFlag(draining);
  await vi.advanceTimersByTimeAsync(0);
  await expect(sender.send(draftId, 1)).rejects.toThrow('email-compose-stopped');
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(drained.settled).toBe(false);
  response.resolve({ kind: 'accepted', evidence: null });
  await draining;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
});
it('a dispatch past the bound is recorded unknown and drain resolves', async () => {
  const states: string[] = [];
  await sender.stop();
  sender = makeSender((_id, state) => states.push(state.state));
  // A provider that never answers on its own and settles only once aborted.
  dispatch.mockImplementation(
    (_request: unknown, signal: AbortSignal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  );
  const attempt = await sender.send(draftId, 1);
  const draining = sender.drainForQuit();
  const drained = settledFlag(draining);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(QUIT_SEND_SETTLE_MS - 1);
  expect(drained.settled).toBe(false);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('dispatching');
  await vi.advanceTimersByTimeAsync(1);
  await draining;
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  expect(states.at(-1)).toBe('unknown');
  await sender.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("drains every account's pending send independently", async () => {
  const second = activateAccount(db, 'gmail', 'two@example.test', null, 'unavailable');
  const fence = { provider: 'gmail' as const, accountId: second.account.id, generation: second.connection.generation };
  const other = createEmailDraft(db, { ...fence, kind: 'new', fields, now: Date.now() });
  const otherSnapshot: ProviderDraftSnapshot = {
    ...snapshot,
    binding: { ...fence, draftId: 'native-two', messageId: 'message-two' },
    message: { ...snapshot.message, from: 'two@example.test' },
  };
  recordProviderRevision(db, {
    draftId: other.id,
    operationId: 'save-two',
    localRevision: 1,
    snapshot: otherSnapshot,
    stage: 'committed',
    now: Date.now(),
  });
  const hung = vi.fn(
    (_request: unknown, signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  );
  const otherProvider: EmailComposeProvider = {
    ...provider,
    readDraft: async () => ({ kind: 'found', snapshot: otherSnapshot }),
    dispatch: hung,
  };
  await sender.stop();
  sender = new EmailSendCoordinator({
    db: () => db,
    now: Date.now,
    provider: (account) => (account.accountId === second.account.id ? otherProvider : provider),
    materialize: async (attempt) => ({ ...attempt.snapshot.message, files: [] }),
    emit: () => {},
    onReplyConfirmed: () => {},
  });
  const stuck = await sender.send(other.id, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  const sent = await sender.send(draftId, 1);
  const draining = sender.drainForQuit();
  const drained = settledFlag(draining);
  await vi.advanceTimersByTimeAsync(0);
  expect(hung).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, sent.id)?.state).toBe('accepted');
  expect(getEmailAttempt(db, stuck.id)?.state).toBe('dispatching');
  expect(drained.settled).toBe(false);
  await vi.advanceTimersByTimeAsync(QUIT_SEND_SETTLE_MS);
  await draining;
  expect(getEmailAttempt(db, stuck.id)?.state).toBe('unknown');
  expect(getEmailAttempt(db, sent.id)?.state).toBe('accepted');
  expect(hung).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('stop(accountId) during a dispatch waits for the provider to settle', async () => {
  const slow = settlesAfterAbort();
  dispatch.mockImplementation((_request: unknown, signal: AbortSignal) => slow.call(signal));
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  const stopping = sender.stop(attempt.accountId);
  const stopped = settledFlag(stopping);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(slow.state.aborted).toBe(true);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  expect(stopped.settled).toBe(false);
  slow.state.release();
  await stopping;
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it('drain at the bound records unknown and still waits for the provider to settle', async () => {
  const slow = settlesAfterAbort();
  dispatch.mockImplementation((_request: unknown, signal: AbortSignal) => slow.call(signal));
  const attempt = await sender.send(draftId, 1);
  const draining = sender.drainForQuit();
  expect(sender.drainForQuit()).toBe(draining);
  const drained = settledFlag(draining);
  await vi.advanceTimersByTimeAsync(QUIT_SEND_SETTLE_MS);
  expect(slow.state.aborted).toBe(true);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(drained.settled).toBe(false);
  slow.state.release();
  await draining;
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('unknown');
});

// confirm-sends-soon-after-send 2.1 (D1-D4, spec "Accepted sends are checked soon after the send"): after a provider
// accepts a send, the coordinator runs the existing read-only outcome check at about 1, 3, 8, 20 and 60 s.
function recordingTimers() {
  const delays: number[] = [];
  return {
    delays,
    timers: {
      setTimeout: (run: () => void, ms: number) => {
        delays.push(ms);
        return setTimeout(run, ms);
      },
      clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  };
}
function confirmingSender(
  options: {
    emit?: (id: string, state: ComposeState) => void;
    requestAcquisition?: (attempt: EmailAttempt) => void;
    timers?: ConfirmationTimers;
    providerFor?: (account: ComposeAccountFence) => EmailComposeProvider;
  } = {},
) {
  return new EmailSendCoordinator({
    db: () => db,
    now: Date.now,
    provider: options.providerFor ?? (() => provider),
    materialize: async (attempt) => ({ ...attempt.snapshot.message, files: [] }),
    emit: options.emit ?? (() => {}),
    onReplyConfirmed: () => {},
    ...(options.requestAcquisition ? { requestAcquisition: options.requestAcquisition } : {}),
    ...(options.timers ? { confirmationTimers: options.timers } : {}),
  });
}
/** A sendable draft on a second account of `provider`, with its own committed snapshot. */
function otherAccountDraft(source: 'gmail' | 'outlook-mail') {
  const active = activateAccount(db, source, `${source}-two@example.test`, null, 'unavailable');
  const fence = { provider: source, accountId: active.account.id, generation: active.connection.generation };
  const draft = createEmailDraft(db, { ...fence, kind: 'new', fields, now: Date.now() });
  const otherSnapshot = {
    ...snapshot,
    binding: { ...fence, draftId: 'native-two', messageId: 'message-two' },
    revision: { ...snapshot.revision, provider: source },
  } as ProviderDraftSnapshot;
  recordProviderRevision(db, {
    draftId: draft.id,
    operationId: 'save-two',
    localRevision: 1,
    snapshot: otherSnapshot,
    stage: 'committed',
    now: Date.now(),
  });
  const otherProvider: EmailComposeProvider = {
    ...provider,
    readDraft: async () => ({ kind: 'found', snapshot: otherSnapshot }),
  };
  return { draftId: draft.id, accountId: active.account.id, provider: otherProvider };
}
const checksFor = (accountId: string) =>
  checks.mock.calls.filter(([ref]) => (ref as { accountId: string }).accountId === accountId).length;

// Value: protects=an accepted send is checked without a user action at 1, 3, 8, 20 and 60 s and then the schedule
// ends; fails_when=no check runs after acceptance, a check runs off the schedule or after 60 s, or a check sends;
// why_new=confirm-sends-soon-after-send 2.1 (Outlook confirmed only on Check again); seam=EmailSendDeps.confirmationTimers
it('checks an accepted send at 1, 3, 8, 20 and 60 seconds after the acceptance, then stops', async () => {
  await sender.stop();
  const states: string[] = [];
  const recorded = recordingTimers();
  sender = confirmingSender({ emit: (_id, state) => states.push(state.state), timers: recorded.timers });
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
  expect(checks).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(999);
  expect(checks).toHaveBeenCalledTimes(0);
  for (const [step, total] of [
    [1, 1],
    [2_000, 2],
    [5_000, 3],
    [12_000, 4],
    [40_000, 5],
  ] as const) {
    await vi.advanceTimersByTimeAsync(step);
    expect(checks).toHaveBeenCalledTimes(total);
  }
  await vi.advanceTimersByTimeAsync(120_000);
  expect(checks).toHaveBeenCalledTimes(5);
  expect(recorded.delays).toEqual([1_000, 2_000, 5_000, 12_000, 40_000]);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
  expect(states).toEqual(['sending', 'accepted']);
});
// Value: protects=a dispatched mail send imports at once through the account's ordinary check (messaging-polish D6);
// fails_when=the send owner never asks, asks before the provider accepts, or names another account or generation;
// why_new=task 4.4; seam=requestConversationImport
it('asks for an import of the account once the provider accepts the send', async () => {
  vi.mocked(requestConversationImport).mockClear();
  await sender.stop();
  sender = confirmingSender({ timers: recordingTimers().timers });
  const attempt = await sender.send(draftId, 1);
  expect(requestConversationImport).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
  expect(requestConversationImport).toHaveBeenCalledTimes(1);
  expect(requestConversationImport).toHaveBeenCalledWith({
    accountId: attempt.snapshot.binding.accountId,
    generation: attempt.snapshot.binding.generation,
    source: attempt.snapshot.binding.provider,
    nativeConversationId: attempt.draftId,
  });
});
// Value: protects=the first check that confirms the send ends the schedule and the composer gets "sent" once;
// fails_when=checks continue after sent-confirmed or "sent" is emitted twice; why_new=confirm-sends-soon-after-send 2.1;
// seam=EmailSendDeps.confirmationTimers
it('stops the schedule at the first confirmed check and emits sent once', async () => {
  await sender.stop();
  const states: string[] = [];
  sender = confirmingSender({ emit: (_id, state) => states.push(state.state), timers: recordingTimers().timers });
  const attempt = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(checks).toHaveBeenCalledTimes(1);
  checks.mockImplementation(async () => ({
    kind: 'sent-confirmed' as const,
    evidence: { nativeMessageId: 'exact-sent-id', observedAt: Date.now() },
  }));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(checks).toHaveBeenCalledTimes(2);
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(checks).toHaveBeenCalledTimes(2);
  expect(states.filter((state) => state === 'sent')).toHaveLength(1);
  expect(states.at(-1)).toBe('sent');
  expect(dispatch).toHaveBeenCalledTimes(1);
});
// Value: protects=quit ends the schedule; fails_when=a scheduled check runs after stop(); why_new=confirm-sends-soon-
// after-send 2.1 (spec: stop at quit); seam=EmailSendDeps.confirmationTimers
it('makes no scheduled check after stop', async () => {
  await sender.stop();
  sender = confirmingSender({ timers: recordingTimers().timers });
  await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(checks).toHaveBeenCalledTimes(1);
  await sender.stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(checks).toHaveBeenCalledTimes(1);
});
// Value: protects=disabling or disconnecting one account ends only that account's schedule; fails_when=a check runs
// for the quiesced account, or the other account's schedule also stops; why_new=confirm-sends-soon-after-send 2.1
// (spec scenario "Account disconnected during the schedule"); seam=EmailSendCoordinator.stop(accountId), which
// emailComposeRuntime.quiesceAccount calls
it("stop(accountId) ends that account's schedule while another account's schedule continues", async () => {
  const other = otherAccountDraft('gmail');
  await sender.stop();
  sender = confirmingSender({
    timers: recordingTimers().timers,
    providerFor: (account) => (account.accountId === other.accountId ? other.provider : provider),
  });
  const first = await sender.send(draftId, 1);
  await sender.send(other.draftId, 1);
  await vi.advanceTimersByTimeAsync(0);
  await sender.stop(first.accountId);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(checksFor(first.accountId)).toBe(0);
  expect(checksFor(other.accountId)).toBe(5);
  expect(dispatch).toHaveBeenCalledTimes(2);
});
// Value: protects=Gmail's proof stays the acquired exact Sent message (D11): each scheduled Gmail check first asks for
// acquisition of that account, then runs the local outcome check; Outlook reads its one message and asks for none;
// fails_when=a Gmail check runs without an acquisition request first, or an Outlook check requests one;
// why_new=confirm-sends-soon-after-send 2.1 (D2); seam=EmailSendDeps.requestAcquisition
it('asks for Gmail acquisition before each scheduled Gmail check, and not for Outlook', async () => {
  const outlook = otherAccountDraft('outlook-mail');
  await sender.stop();
  const order: string[] = [];
  const requestAcquisition = vi.fn((attempt: EmailAttempt) => order.push(`acquire:${attempt.accountId}`));
  checks.mockImplementation(async (ref: { accountId: string }) => {
    order.push(`check:${ref.accountId}`);
    return { kind: 'unknown' as const };
  });
  sender = confirmingSender({
    requestAcquisition,
    timers: recordingTimers().timers,
    providerFor: (account) => (account.accountId === outlook.accountId ? outlook.provider : provider),
  });
  const gmail = await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(order).toEqual([`acquire:${gmail.accountId}`, `check:${gmail.accountId}`]);
  expect(requestAcquisition).toHaveBeenCalledWith(expect.objectContaining({ id: gmail.id }));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(requestAcquisition).toHaveBeenCalledTimes(5);
  order.length = 0;
  await sender.send(outlook.draftId, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(order).toEqual([`check:${outlook.accountId}`]);
  expect(requestAcquisition).toHaveBeenCalledTimes(5);
});
// Value: protects=a failed check never ends the schedule and is logged by code only, never with provider text;
// fails_when=the schedule stops after a throw, or the log carries the error message; why_new=confirm-sends-soon-after-
// send 2.1; seam=EmailSendDeps.confirmationTimers and describeSyncError
it('keeps the schedule after a check throws and logs it without provider text', async () => {
  await sender.stop();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failure = new Error('provider text: ana@example.test');
  checks.mockImplementationOnce(async () => {
    throw failure;
  });
  sender = confirmingSender({ timers: recordingTimers().timers });
  await sender.send(draftId, 1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(checks).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith('[email-compose] scheduled send check failed:', describeSyncError(failure));
  expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@example.test');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(checks).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});

// Value: protects=the live test send guard (add-personal-test-profiles D12) in front of every mail send; fails_when=a
// refused send stages a draft or dispatches at the provider, or the guard ignores a copy recipient; why_new=task 7.3;
// seam=EmailSendCoordinator with a provider double and an installed guard
it('stages and dispatches nothing when the live test guard refuses a copy recipient', async () => {
  const remove = installTestLiveGuard([{ role: 'email', sourceKind: 'gmail', value: 'ana@example.test' }]);
  try {
    db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(draftId);
    const save = vi.fn(async () => ({ kind: 'saved' as const, snapshot }));
    provider.saveDraft = save;
    const states: ComposeState[] = [];
    sender = makeSender((_id, state) => states.push(state));
    const message = { ...snapshot.message, cc: ['stranger@example.test'] };
    const attempt = await sender.request(draftId, 1, async () => message);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ state: 'not-sent', code: 'live-test-recipient-refused' });
    expect(getEmailAttempt(db, attempt.id)?.state).not.toBe('dispatching');
  } finally {
    remove();
  }
});

it('refuses and then dispatches by the allowlist of a guard that the live profile path alone turns on', async () => {
  let remove = installLiveProfileGuard([{ role: 'email', sourceKind: 'gmail', value: 'other@example.test' }]).remove;
  try {
    const states: ComposeState[] = [];
    sender = makeSender((_id, state) => states.push(state));
    await sender.send(draftId, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ state: 'not-sent', code: 'live-test-recipient-refused' });
    remove();
    remove = installLiveProfileGuard([{ role: 'email', sourceKind: 'gmail', value: 'ana@example.test' }]).remove;
    await sender.send(draftId, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).toHaveBeenCalledOnce();
  } finally {
    remove();
  }
});

it('dispatches as before under the guard of an ordinary profile', async () => {
  const ordinary = installOrdinaryLiveGuard();
  try {
    await sender.send(draftId, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(ordinary.lines).toEqual([]);
  } finally {
    ordinary.remove();
  }
});

it('dispatches the same draft revision once the live test guard allows it after a refusal', async () => {
  let remove = installTestLiveGuard([{ role: 'email', sourceKind: 'gmail', value: 'other@example.test' }]);
  try {
    await sender.send(draftId, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).not.toHaveBeenCalled();
    remove();
    remove = installTestLiveGuard([{ role: 'email', sourceKind: 'gmail', value: 'ana@example.test' }]);
    await sender.send(draftId, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).toHaveBeenCalledOnce();
  } finally {
    remove();
  }
});
