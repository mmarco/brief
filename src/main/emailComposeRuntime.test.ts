import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { activateAccount } from '../db/source/sourceRepositoryHelpers';
import { seedRecord } from '../db/rag/testing';
import type { EmailComposeProvider, ProviderDraftSnapshot } from '../shared/node/emailComposeProvider';
import { renderEmailMarkdown } from '../shared/node/emailMarkup';
import { latestEmailAttemptForDraft } from '../db/email-compose/attempts';
import { createComposeQuitGate } from './composeQuit';
import { createEmailComposeRuntime } from './emailComposeRuntime';
import type { ComposeAccountContext } from './emailCompose/service';

let db: Db, directory: string, account: ComposeAccountContext;
let runtime: ReturnType<typeof createEmailComposeRuntime>, current: ProviderDraftSnapshot | null;
let saves: number, sends: number, disposed: number;
let provider: EmailComposeProvider;
let options: Parameters<typeof createEmailComposeRuntime>[0];
beforeEach(async () => {
  vi.useFakeTimers();
  db = open(':memory:');
  directory = await realpath(await mkdtemp(join(tmpdir(), 'brief-email-runtime-')));
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  account = {
    provider: 'gmail',
    accountId: active.account.id,
    generation: active.connection.generation,
    address: 'me@example.test',
    ownAddresses: ['me@example.test'],
  };
  current = null;
  saves = 0;
  sends = 0;
  disposed = 0;
  provider = {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    readDraft: async () => (current ? { kind: 'found', snapshot: current } : { kind: 'gone' }),
    saveDraft: async (input) => {
      saves++;
      current = {
        binding: {
          provider: 'gmail',
          accountId: account.accountId,
          generation: account.generation,
          draftId: 'native',
          messageId: `native-${saves}`,
        },
        revision: {
          provider: 'gmail',
          token: `native-${saves}`,
          semanticFingerprint: input.message.semanticFingerprint,
        },
        message: input.message,
      };
      return { kind: 'saved', snapshot: current };
    },
    discardDraft: async () => {
      current = null;
      return { kind: 'discarded' };
    },
    dispatch: async () => {
      sends++;
      return { kind: 'accepted', evidence: null };
    },
    checkOutcome: async () => ({ kind: 'unknown' }),
  };
  options = {
    db: () => db,
    filesRoot: directory,
    now: Date.now,
    account: async () => account,
    resolveTarget: async () => ({
      account,
      kind: 'new',
      fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    }),
    providerFor: async () => provider,
    capabilities: () => provider.capabilities(),
    markup: {
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
      import: async () => ({ markdown: '', lossyFeatures: [] }),
      shape: async (html) => html,
      dispose: async () => {
        disposed++;
      },
    },
    accounts: async () => [{ accountId: account.accountId, provider: account.provider, address: account.address }],
    pickFiles: async () => [],
    emit: () => {},
    quitAnswer: () => {},
  };
  runtime = createEmailComposeRuntime(options);
});
afterEach(async () => {
  await runtime.stop();
  db.close();
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});
const sendable = async () => {
  const opened = await runtime.operations.open({ kind: 'new', accountId: account.accountId });
  const edited = await runtime.operations.save(opened.composeId, opened.revision, {
    to: 'ana@example.test',
    cc: '',
    bcc: '',
    subject: 'Hi',
    markdown: 'Body',
  });
  await runtime.operations.flush(edited.composeId);
  return edited;
};
it('routes neutral operations through formatted private state and one explicit Send', async () => {
  const opened = await runtime.operations.open({ kind: 'new', accountId: account.accountId });
  const edited = await runtime.operations.save(opened.composeId, opened.revision, {
    to: 'ana@example.test',
    cc: '',
    bcc: '',
    subject: 'Hi',
    markdown: '**Formatted**',
  });
  await runtime.operations.flush(edited.composeId);
  expect(current).toBeNull();
  expect(sends).toBe(0);
  const pending = await runtime.operations.send(edited.composeId, edited.revision);
  expect(pending.status.state).toBe('sending');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(current?.message.html).toContain('<strong>Formatted</strong>');
  expect(current?.message.text).toContain('Formatted');
  expect(runtime.service.session(edited.composeId)?.status.state).toBe('accepted');
  expect(sends).toBe(1);
  await runtime.operations.checkSent(edited.composeId);
  expect(sends).toBe(1);
});

it('stages a new message only on explicit Send without a timed delay', async () => {
  const draft = await sendable();
  expect(saves).toBe(0);
  expect(current).toBeNull();
  const pending = await runtime.operations.send(draft.composeId, draft.revision);
  expect(pending.status.state).toBe('sending');
  expect(pending.sendAttemptId).toBe(latestEmailAttemptForDraft(db, draft.composeId)?.id);
  await vi.advanceTimersByTimeAsync(0);
  expect(saves).toBe(1);
  expect(sends).toBe(1);
});
it('keeps a local draft without staging until explicit Send', async () => {
  const draft = await sendable();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(saves).toBe(0);
  expect(sends).toBe(0);
  expect(await runtime.operations.close(draft.composeId)).toMatchObject({ kind: 'closed' });
  const reopened = await runtime.operations.open({ kind: 'resume', composeId: draft.composeId });
  expect(reopened.fields.markdown).toBe('Body');
});
it('promotes a bounded account-scoped acquired Sent receipt without another Send', async () => {
  provider.dispatch = async () => {
    sends++;
    return { kind: 'accepted', evidence: { nativeMessageId: 'exact-acquired-id', observedAt: Date.now() } };
  };
  const opened = await runtime.operations.open({ kind: 'new', accountId: account.accountId });
  const edited = await runtime.operations.save(opened.composeId, opened.revision, {
    to: 'ana@example.test',
    cc: '',
    bcc: '',
    subject: 'Hi',
    markdown: 'Body',
  });
  await runtime.operations.flush(edited.composeId);
  await runtime.operations.send(edited.composeId, edited.revision);
  await vi.advanceTimersByTimeAsync(5_000);
  seedRecord(db, 'gmail', 'exact-acquired-id', {
    accountId: account.accountId,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  let checks = 0;
  provider.checkOutcome = async () => {
    checks++;
    return { kind: 'sent-confirmed', evidence: { nativeMessageId: 'exact-acquired-id', observedAt: Date.now() } };
  };
  await runtime.checkAcquiredSent('other-account');
  expect(checks).toBe(0);
  await runtime.checkAcquiredSent(account.accountId);
  expect(checks).toBe(1);
  expect(sends).toBe(1);
  expect(runtime.service.session(edited.composeId)?.status.state).toBe('sent');
});
it('routes uncertain save checks to exact read-only recovery without a Send attempt', async () => {
  await runtime.stop();
  runtime = createEmailComposeRuntime({
    ...options,
    resolveTarget: async () => ({
      account,
      kind: 'new',
      savePolicy: 'provider',
      fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    }),
  });
  const save = provider.saveDraft;
  provider.saveDraft = async (input, signal) => {
    const result = await save(input, signal);
    return {
      kind: 'unknown',
      operationId: input.operationId,
      candidate: result.kind === 'saved' ? result.snapshot.binding : null,
    };
  };
  const opened = await runtime.operations.open({ kind: 'new', accountId: account.accountId });
  const edited = await runtime.operations.save(opened.composeId, opened.revision, {
    to: '',
    cc: '',
    bcc: '',
    subject: 'Hi',
    markdown: '**Body**',
  });
  await runtime.operations.flush(edited.composeId);
  expect(runtime.service.session(edited.composeId)?.status.state).toBe('unknown');
  const checked = await runtime.operations.checkSent(edited.composeId);
  expect(checked.status.state).toBe('saved');
  expect(saves).toBe(1);
  expect(sends).toBe(0);
});
it('owns worker disposal, and a Disconnect still cancels a pending authorization', async () => {
  const edited = await sendable();
  await runtime.operations.send(edited.composeId, edited.revision);
  await runtime.quiesceAccount(account.accountId);
  await runtime.stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sends).toBe(0);
  expect(disposed).toBe(1);
});
// Value: protects=each scheduled Gmail check asks main for acquisition of the draft's account (the existing request-check
// path, D11) and a Disconnect ends the schedule; fails_when=the runtime does not pass requestAcquisition to the sender,
// or a check runs after quiesceAccount; why_new=confirm-sends-soon-after-send 2.2; seam=EmailComposeRuntimeDeps.requestAcquisition
it('asks for acquisition before each scheduled Gmail check until the account is quiesced', async () => {
  await runtime.stop();
  const requested: string[] = [];
  let checks = 0;
  provider.checkOutcome = async () => {
    checks++;
    return { kind: 'unknown' };
  };
  runtime = createEmailComposeRuntime({ ...options, requestAcquisition: (composeId) => requested.push(composeId) });
  const edited = await sendable();
  await runtime.operations.send(edited.composeId, edited.revision);
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.service.session(edited.composeId)?.status.state).toBe('accepted');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(requested).toEqual([edited.composeId, edited.composeId]);
  expect(checks).toBe(2);
  await runtime.quiesceAccount(account.accountId);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(requested).toHaveLength(2);
  expect(checks).toBe(2);
  expect(sends).toBe(1);
});
it('stop drains pending sends before stopping', async () => {
  const edited = await sendable();
  const order: string[] = [];
  const drain = runtime.sender.drainForQuit.bind(runtime.sender);
  const stopSender = runtime.sender.stop.bind(runtime.sender);
  vi.spyOn(runtime.sender, 'drainForQuit').mockImplementation(async (bound) => {
    order.push('drain');
    await drain(bound);
    order.push('drained');
  });
  vi.spyOn(runtime.sender, 'stop').mockImplementation(async (accountId) => {
    order.push('stop');
    await stopSender(accountId);
  });
  await runtime.operations.send(edited.composeId, edited.revision);
  await runtime.stop();
  expect(sends).toBe(1);
  expect(order).toEqual(['drain', 'drained', 'stop']);
  expect(latestEmailAttemptForDraft(db, edited.composeId)?.state).toBe('accepted');
  expect(disposed).toBe(1);
});
it('quit without a window still drains a pending send', async () => {
  const edited = await sendable();
  await runtime.operations.send(edited.composeId, edited.revision);
  let stopping: Promise<void> | null = null;
  const gate = createComposeQuitGate({
    ask: () => false,
    quit: () => {},
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  gate.beforeQuit(() => {
    stopping = runtime.stop();
  });
  expect(stopping).not.toBeNull();
  await vi.advanceTimersByTimeAsync(5_000);
  await stopping;
  expect(sends).toBe(1);
  expect(latestEmailAttemptForDraft(db, edited.composeId)?.state).toBe('accepted');
});
// Value: protects=REV-32/D4 for a Send clicked just before Quit (WS-08 final review I3): a Send request that reached
// main before the drain began counts as pending while its provider flush runs, so the drain admits it, keeps
// the quit waiting, and it reaches sending (with the quitting note) and dispatches exactly once;
// fails_when=the drain refuses or cancels the in-flight request (the old silent cancel), quits before it dispatches, or
// dispatches it twice; why_new=WS-08 final I3 (replaces the refused-and-cancelled pin); seam=operations.send → sender
it('a Send clicked while quit begins is admitted and dispatches once', async () => {
  const edited = await sendable();
  const prepare = runtime.service.prepareSend.bind(runtime.service);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let entered: () => void = () => {};
  const inPrepare = new Promise<void>((resolve) => (entered = resolve));
  vi.spyOn(runtime.service, 'prepareSend').mockImplementation(async (id, revision) => {
    entered();
    await held;
    return prepare(id, revision);
  });
  const sending = runtime.operations.send(edited.composeId, edited.revision);
  await inPrepare;
  let stopped = false;
  const stopping = runtime.stop().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(stopped).toBe(false);
  release();
  const pending = await sending;
  expect(pending.status).toMatchObject({ state: 'sending', quitting: true });
  await stopping;
  expect(stopped).toBe(true);
  expect(sends).toBe(1);
  expect(latestEmailAttemptForDraft(db, edited.composeId)?.state).toBe('accepted');
});
// Value: protects=a Send request that reaches main after the quit drain began is refused, never silently: it is
// recorded Not sent (email-compose-quitting) on that draft, shown now and again when the draft reopens after relaunch,
// and nothing dispatches for it; fails_when=the request is admitted after the drain began, dropped without a trace,
// or its Not sent is lost at relaunch; why_new=WS-08 final I3; seam=operations.send during runtime.stop()
it('a Send arriving after the drain began is recorded Not sent', async () => {
  // Two provider drafts, each read back as its own (the shared fake keeps one).
  const drafts = new Map<string, ProviderDraftSnapshot>();
  const save = provider.saveDraft;
  provider.saveDraft = async (input, signal) => {
    const result = await save(input, signal);
    if (result.kind !== 'saved' || result.snapshot.binding.provider !== 'gmail') return result;
    const snapshot = { ...result.snapshot, binding: { ...result.snapshot.binding, draftId: input.logicalDraftId } };
    drafts.set(input.logicalDraftId, snapshot);
    return { kind: 'saved', snapshot };
  };
  provider.readDraft = async (binding) => {
    const held = binding.provider === 'gmail' ? drafts.get(binding.draftId) : undefined;
    return held ? { kind: 'found', snapshot: held } : { kind: 'gone' };
  };
  const first = await sendable();
  await runtime.operations.send(first.composeId, first.revision);
  const second = await sendable();
  expect(second.composeId).not.toBe(first.composeId);
  const stopping = runtime.stop();
  await expect(runtime.operations.send(second.composeId, second.revision)).rejects.toThrow('email-compose-quitting');
  expect(runtime.service.session(second.composeId)?.status).toMatchObject({
    state: 'not-sent',
    code: 'email-compose-quitting',
  });
  await vi.advanceTimersByTimeAsync(5_000);
  await stopping;
  expect(sends).toBe(1);
  expect(latestEmailAttemptForDraft(db, first.composeId)?.state).toBe('accepted');
  expect(latestEmailAttemptForDraft(db, second.composeId)?.state).toBe('not-sent');
  runtime = createEmailComposeRuntime(options);
  const reopened = await runtime.operations.open({ kind: 'resume', composeId: second.composeId });
  expect(reopened.status).toMatchObject({ state: 'not-sent', code: 'email-compose-quitting' });
  expect(sends).toBe(1);
});
// Value: protects=the owner decision of 2026-12-08 (TODOS.md P2, removal review 17.13): a Send of a provider-saved
// draft can enter sending while the provider is busy. Only dispatch needs the page.
it('a Send starts preparation at once while the account page is busy and waits for the page only at dispatch', async () => {
  await runtime.stop();
  // The account's page: another write (the check after an unconfirmed send) holds it until free() runs.
  let busy: Promise<void> | null = null;
  runtime = createEmailComposeRuntime({
    ...options,
    providerFor: async () => {
      if (busy) await busy;
      return provider;
    },
  });
  const edited = await sendable();
  let free: () => void = () => {};
  busy = new Promise<void>((resolve) => (free = resolve));
  let reads = 0;
  const read = provider.readDraft;
  provider.readDraft = async (binding, signal) => {
    reads++;
    return read(binding, signal);
  };
  const sending = runtime.operations.send(edited.composeId, edited.revision);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const pending = await Promise.race([sending, Promise.resolve(null)]);
    expect(pending?.status.state).toBe('sending');
    expect(reads).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sends).toBe(0);
    expect(latestEmailAttemptForDraft(db, edited.composeId)?.state).toBe('dispatching');
  } finally {
    busy = null;
    free();
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toBe(1);
  expect(sends).toBe(1);
  expect(runtime.service.session(edited.composeId)?.status.state).toBe('accepted');
});
