import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { open, type Db } from '../../db/index';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { insertRetentionOperation } from '../../db/source/sourceRetentionOperations';
import { createEmailDraft, readEmailDraft } from '../../db/email-compose/drafts';
import { beginEmailOperation, heldEmailOperation } from '../../db/email-compose/operations';
import { readEmailImportIssues } from '../../db/email-compose/importIssues';
import {
  authorizeEmailAttempt,
  cancelEmailAuthorization,
  consumeEmailAuthorization,
  getEmailAttempt,
  recordEmailOutcome,
} from '../../db/email-compose/attempts';
import { readEmailHistory } from '../../db/email-compose/history';
import type {
  EmailComposeProvider,
  ProviderDraftSnapshot,
  ProviderSaveInput,
  ProviderSaveResult,
  RenderedEmail,
} from '../../shared/node/emailComposeProvider';
import type { ComposeFields } from '../../shared/web/emailCompose';
import {
  EmailComposeService,
  UnsupportedEmailMarkupError,
  type ComposeAccountContext,
  type EmailComposeDeps,
  type ResolvedComposeTarget,
} from './service';
import { createProviderTargetResolver } from './providerTargets';

let db: Db, service: EmailComposeService, account: ComposeAccountContext;
let current: ProviderDraftSnapshot | null,
  calls: ProviderSaveInput[],
  events: { state: string; revision: number; providerSavedRevision: number | null }[];
let saveResult: ((input: ProviderSaveInput) => Promise<ProviderSaveResult>) | null;
let provider: EmailComposeProvider;
let renderFailure: Error | null;
let renderFiles: RenderedEmail['files'];
const fields: ComposeFields = { to: 'ana@example.test', cc: '', bcc: '', subject: 'Subject', markdown: 'Hello' };
function saved(input: ProviderSaveInput): ProviderDraftSnapshot {
  return {
    binding: {
      provider: 'gmail',
      accountId: account.accountId,
      generation: account.generation,
      draftId: 'native-draft',
      messageId: `native-${input.localRevision}`,
    },
    revision: {
      provider: 'gmail',
      token: `native-${input.localRevision}`,
      semanticFingerprint: input.message.semanticFingerprint,
    },
    message: input.message,
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  db = open(':memory:');
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  account = {
    provider: 'gmail',
    accountId: active.account.id,
    generation: active.connection.generation,
    address: 'me@example.test',
    ownAddresses: ['me@example.test'],
  };
  current = null;
  calls = [];
  events = [];
  saveResult = null;
  renderFailure = null;
  renderFiles = [];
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
      calls.push(input);
      const result = saveResult ? await saveResult(input) : { kind: 'saved' as const, snapshot: saved(input) };
      if (result.kind === 'saved') current = result.snapshot;
      return result;
    },
    discardDraft: async () => ({ kind: 'discarded' }),
    dispatch: async () => ({ kind: 'unknown' }),
    checkOutcome: async () => ({ kind: 'unknown' }),
  };
  service = makeService();
});
function makeService(
  initializeDraft?: EmailComposeDeps['initializeDraft'],
  accountFor?: EmailComposeDeps['account'],
  thread: RenderedEmail['thread'] = null,
  cleanupDraft?: EmailComposeDeps['cleanupDraft'],
  resolveTarget?: EmailComposeDeps['resolveTarget'],
  resolveDraftOriginBinding?: EmailComposeDeps['resolveDraftOriginBinding'],
) {
  return new EmailComposeService({
    db: () => db,
    account: accountFor ?? (async () => account),
    resolveTarget:
      resolveTarget ??
      (async () => ({ account, kind: 'new', savePolicy: 'provider', fields: { ...fields, markdown: '' } })),
    ...(resolveDraftOriginBinding ? { resolveDraftOriginBinding } : {}),
    provider: () => provider,
    now: Date.now,
    emit: (event) => events.push(event),
    ...(initializeDraft ? { initializeDraft } : {}),
    ...(cleanupDraft ? { cleanupDraft } : {}),
    render: async (draft): Promise<RenderedEmail> => {
      if (renderFailure) throw renderFailure;
      return {
        from: account.address,
        to: [draft.fields.to],
        cc: [],
        bcc: [],
        subject: draft.fields.subject,
        html: `<p>${draft.fields.markdown}</p>`,
        text: draft.fields.markdown,
        semanticFingerprint: createHash('sha256').update(draft.fields.markdown).digest('hex'),
        files: renderFiles,
        thread,
      };
    },
    importDraft: async (snapshot) => ({ fields: { ...fields, markdown: snapshot.message.text }, lossyFeatures: [] }),
  });
}
it('starts a fresh Reply after exact Sent confirmation while retaining the prior attempt', async () => {
  await service.stop();
  service = makeService(undefined, undefined, null, undefined, async () => ({
    account,
    kind: 'reply',
    parentRecordId: 'gmail:parent-1',
    fields: { ...fields, markdown: '' },
  }));
  const target = { kind: 'reply' as const, recordId: 'gmail:parent-1' };
  const first = await service.open(target);
  const edited = await service.save(first.composeId, first.revision, fields);
  await service.flush(edited.composeId);
  const attempt = authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now() - 6_000);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, Date.now())).toBe(true);
  recordEmailOutcome(db, attempt.id, { kind: 'accepted', evidence: null }, Date.now());
  service.setSendState(edited.composeId, edited.revision, { state: 'accepted' });
  expect((await service.open(target)).composeId).toBe(first.composeId);
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent-reply-1', observedAt: Date.now() } },
    Date.now(),
  );
  service.setSendState(edited.composeId, edited.revision, { state: 'sent' });
  const second = await service.open(target);
  expect(second.composeId).not.toBe(first.composeId);
  expect(second.status.state).toBe('local');
  expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
  expect(readEmailDraft(db, first.composeId)?.state).toBe('active');
});
it('imports one active local copy and leaves its provider origin untouched on edit and discard', async () => {
  await service.stop();
  const origin = 'gmail:source-draft';
  const initial = saved({
    provider: 'gmail',
    accountId: account.accountId,
    generation: account.generation,
    logicalDraftId: 'unused',
    operationId: 'unused',
    localRevision: 1,
    binding: null,
    expectedRevision: null,
    message: {
      from: account.address,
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
  });
  current = initial;
  const reads = vi.fn(async () => ({ kind: 'found' as const, snapshot: initial }));
  provider.readDraft = reads;
  const discards = vi.fn(async () => ({ kind: 'discarded' as const }));
  provider.discardDraft = discards;
  service = makeService(
    async () => ({ snapshot: initial, fields }),
    undefined,
    null,
    undefined,
    async () => ({
      account,
      kind: 'draft',
      parentRecordId: origin,
      fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    }),
  );
  const first = await service.open({ kind: 'draft', recordId: origin });
  expect(readEmailDraft(db, first.composeId)).toMatchObject({
    savePolicy: 'local',
    originRecordId: origin,
    originBinding: initial.binding,
    providerSavedRevision: null,
  });
  const edited = await service.save(first.composeId, first.revision, { ...fields, markdown: 'Local edit' });
  await service.flush(edited.composeId);
  expect(calls).toHaveLength(0);
  await service.close(edited.composeId);
  const reopened = await service.open({ kind: 'draft', recordId: origin });
  expect(reopened.composeId).toBe(first.composeId);
  expect(reopened.fields.markdown).toBe('Local edit');
  expect(reads).not.toHaveBeenCalled();
  expect(await service.discard(reopened.composeId)).toEqual({ kind: 'discarded' });
  expect(discards).not.toHaveBeenCalled();
});
it('reuses a local Gmail import after its provider message ID rotates without replacing private edits', async () => {
  await service.stop();
  const source = saved({
    ...account,
    logicalDraftId: 'unused',
    operationId: 'unused',
    localRevision: 1,
    binding: null,
    expectedRevision: null,
    message: {
      from: account.address,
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
  });
  current = source;
  const initialize = vi.fn(async () => ({ snapshot: source, fields }));
  const originBinding = vi.fn(async () => current!.binding);
  service = makeService(
    initialize,
    undefined,
    null,
    undefined,
    async (target) => ({
      account,
      kind: 'draft',
      parentRecordId: target.kind === 'new' ? '' : target.recordId,
      fields,
    }),
    originBinding,
  );
  const old = await service.open({ kind: 'draft', recordId: 'gmail:old-record' });
  const edited = await service.save(old.composeId, old.revision, { ...fields, markdown: 'Only in Brief' });
  await service.close(edited.composeId);
  const bindingReads = originBinding.mock.calls.length;
  const offline = await service.open({ kind: 'draft', recordId: 'gmail:old-record' });
  expect(offline.composeId).toBe(old.composeId);
  expect(originBinding).toHaveBeenCalledTimes(bindingReads);
  await service.close(offline.composeId);
  current = {
    ...source,
    binding: { ...source.binding, messageId: 'rotated-message' },
    revision: { ...source.revision, token: 'rotated-message' },
  };
  const next = await service.open({ kind: 'draft', recordId: 'gmail:new-record' });
  expect(next.composeId).toBe(old.composeId);
  expect(next.fields.markdown).toBe('Only in Brief');
  expect(next.draftRecordId).toBe('gmail:new-record');
  expect(readEmailDraft(db, old.composeId)?.originSnapshot?.binding).toEqual(source.binding);
  expect(readEmailDraft(db, old.composeId)?.originBinding).toEqual(current.binding);
  const duplicate = await service.open({ kind: 'draft', recordId: 'gmail:duplicate-record' });
  expect(duplicate.composeId).toBe(old.composeId);
  expect(duplicate.draftRecordId).toBe('gmail:new-record');
  expect(initialize).toHaveBeenCalledOnce();
  expect(calls).toHaveLength(0);
});
it('keeps a lossy imported copy local after explicit conversion', async () => {
  await service.stop();
  const origin = 'gmail:lossy-source';
  const source = saved({
    provider: 'gmail',
    accountId: account.accountId,
    generation: account.generation,
    logicalDraftId: 'unused',
    operationId: 'unused',
    localRevision: 1,
    binding: null,
    expectedRevision: null,
    message: {
      from: account.address,
      to: [fields.to],
      cc: [],
      bcc: [],
      subject: fields.subject,
      html: '<table><tr><td>Hello</td></tr></table>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  });
  service = makeService(
    async () => ({ snapshot: source, fields, lossyFeatures: ['layout-table'] }),
    undefined,
    null,
    undefined,
    async () => ({
      account,
      kind: 'draft',
      parentRecordId: origin,
      fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    }),
  );
  const opened = await service.open({ kind: 'draft', recordId: origin });
  expect(opened.status.state).toBe('unsupported');
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed.status.state).toBe('unsupported');
  const converted = await service.resolveImport(resumed.composeId, 'convert', resumed.revision);
  expect(converted.status.state).toBe('local');
  await service.flush(converted.composeId);
  expect(calls).toHaveLength(0);
  expect(readEmailDraft(db, converted.composeId)?.originBinding).toEqual(source.binding);
});
it('retries an incomplete local import after restart without reopening blank content', async () => {
  await service.stop();
  const origin = 'gmail:interrupted-import';
  const incomplete = createEmailDraft(db, {
    ...account,
    kind: 'draft',
    savePolicy: 'local',
    originRecordId: origin,
    fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    now: Date.now(),
  });
  const source = saved({
    provider: 'gmail',
    accountId: account.accountId,
    generation: account.generation,
    logicalDraftId: 'unused',
    operationId: 'unused',
    localRevision: 1,
    binding: null,
    expectedRevision: null,
    message: {
      from: account.address,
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
  });
  service = makeService(
    async () => ({ snapshot: source, fields }),
    undefined,
    null,
    undefined,
    async () => ({
      account,
      kind: 'draft',
      parentRecordId: origin,
      fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
    }),
  );
  const reopened = await service.open({ kind: 'draft', recordId: origin });
  expect(reopened.composeId).not.toBe(incomplete.id);
  expect(reopened.fields.markdown).toBe('Hello');
  expect(readEmailDraft(db, incomplete.id)?.state).toBe('discarded');
});
it('discards a migrated local draft without reading or deleting its historical provider draft', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  db.prepare("UPDATE email_compose_drafts SET save_policy='local' WHERE id=?").run(opened.composeId);
  await service.stop();
  const reads = vi.fn(async () => ({ kind: 'unavailable' as const, code: 'offline' }));
  provider.readDraft = reads;
  const discards = vi.fn(async () => ({ kind: 'discarded' as const }));
  provider.discardDraft = discards;
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed.savePolicy).toBe('local');
  expect(await service.discard(resumed.composeId)).toEqual({ kind: 'discarded' });
  expect(reads).not.toHaveBeenCalled();
  expect(discards).not.toHaveBeenCalled();
});
it('keeps a known saved reply candidate unacknowledged when actual threading is unproved', async () => {
  await service.stop();
  service = makeService(undefined, undefined, {
    kind: 'reply',
    parentRecordId: 'parent-1',
    nativeParentId: 'native-parent',
    inReplyTo: '<original@example.test>',
    references: ['<original@example.test>'],
  });
  saveResult = async (input) => ({
    kind: 'saved',
    snapshot: { ...saved(input), message: { ...input.message, thread: null } },
  });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect(service.session(edited.composeId)?.status.state).toBe('conflict');
  expect(readEmailDraft(db, edited.composeId)?.providerSavedRevision).toBeNull();
  expect(heldEmailOperation(db, edited.composeId)?.result?.message.thread).toBeNull();
});
it('acknowledges exact Gmail file bytes despite unproved gog MIME, but rejects a changed digest', async () => {
  renderFiles = [
    {
      id: 'file-1',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 3,
      sha256: 'a'.repeat(64),
      path: '/owned/one',
    },
    {
      id: 'file-2',
      name: 'report (2).pdf',
      mimeType: 'application/pdf',
      size: 4,
      sha256: 'b'.repeat(64),
      path: '/owned/two',
    },
  ];
  saveResult = async (input) => ({
    kind: 'saved',
    snapshot: {
      ...saved(input),
      message: {
        ...input.message,
        files: input.message.files.map((file) => ({ ...file, mimeType: 'application/octet-stream' })),
        thread: null,
      },
    },
  });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect(service.session(edited.composeId)?.status.state).toBe('saved');
  expect(readEmailDraft(db, edited.composeId)?.providerSavedRevision).toBe(edited.revision);
  saveResult = async (input) => ({
    kind: 'saved',
    snapshot: {
      ...saved(input),
      message: {
        ...input.message,
        files: input.message.files.map((file, index) => ({
          ...file,
          mimeType: 'application/octet-stream',
          sha256: index === 1 ? 'c'.repeat(64) : file.sha256,
        })),
        thread: null,
      },
    },
  });
  const changed = await service.save(edited.composeId, edited.revision, { ...fields, markdown: 'Changed' });
  await service.flush(changed.composeId);
  expect(service.session(changed.composeId)?.status.state).toBe('conflict');
  expect(readEmailDraft(db, changed.composeId)?.providerSavedRevision).toBe(edited.revision);
});
it('does not acknowledge a forwarded Gmail draft when its native parent lineage is unproved', async () => {
  await service.stop();
  service = makeService(undefined, undefined, {
    kind: 'forward',
    parentRecordId: 'parent-1',
    nativeParentId: 'native-parent',
    inReplyTo: null,
    references: [],
  });
  saveResult = async (input) => ({
    kind: 'saved',
    snapshot: { ...saved(input), message: { ...input.message, thread: null } },
  });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect(service.session(edited.composeId)?.status.state).toBe('conflict');
  expect(readEmailDraft(db, edited.composeId)?.providerSavedRevision).toBeNull();
});
it.each(['prepared', 'dispatching', 'accepted', 'unknown'] as const)(
  'preserves a %s send attempt when Discard races its outcome',
  async (state) => {
    const opened = await service.open({ kind: 'new', accountId: account.accountId });
    const edited = await service.save(opened.composeId, opened.revision, fields);
    await service.flush(edited.composeId);
    const attempt = authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now());
    if (state !== 'prepared') {
      expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, Date.now() + 5_000)).toBe(true);
      if (state === 'accepted')
        recordEmailOutcome(db, attempt.id, { kind: 'accepted', evidence: null }, Date.now() + 5_001);
      if (state === 'unknown') recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, Date.now() + 5_001);
    }
    const discardDraft = vi.fn(async () => ({ kind: 'discarded' as const }));
    provider.discardDraft = discardDraft;
    await expect(service.discard(edited.composeId)).rejects.toThrow('email-compose-send-held');
    expect(discardDraft).not.toHaveBeenCalled();
    expect(readEmailDraft(db, edited.composeId)?.state).toBe('active');
    expect(getEmailAttempt(db, attempt.id)?.state).toBe(state);
  },
);
it('allows Discard only after a prepared send authorization was explicitly cancelled', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  const attempt = authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now());
  expect(cancelEmailAuthorization(db, attempt.id, Date.now())).toBe(true);
  const discardDraft = vi.fn(async () => ({ kind: 'discarded' as const }));
  provider.discardDraft = discardDraft;
  await expect(service.discard(edited.composeId)).resolves.toEqual({ kind: 'discarded' });
  expect(discardDraft).toHaveBeenCalledOnce();
});
it('cannot authorize Send while a provider Discard is suspended', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  let release!: () => void;
  provider.discardDraft = () =>
    new Promise((resolve) => {
      release = () => resolve({ kind: 'discarded' });
    });
  const pending = service.discard(edited.composeId);
  await vi.advanceTimersByTimeAsync(0);
  expect(heldEmailOperation(db, edited.composeId)?.kind).toBe('discard');
  expect(() => authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now())).toThrow(
    'email-compose-operation-held',
  );
  release();
  await expect(pending).resolves.toEqual({ kind: 'discarded' });
});
afterEach(async () => {
  await service.stop();
  db.close();
  vi.useRealTimers();
});
it('pauses provider saves during file preparation and rejects a stale selection without committing it', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const commit = vi.fn();
  const pending = service.changeFiles(opened.composeId, opened.revision, async () => {
    await wait;
    return commit;
  });
  await vi.advanceTimersByTimeAsync(0);
  await service.save(opened.composeId, opened.revision, fields);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(calls).toHaveLength(0);
  const rejected = expect(pending).rejects.toThrow('email-compose-stale-draft');
  release();
  await rejected;
  expect(commit).not.toHaveBeenCalled();
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(1);
});
it('publishes initial status and holds lifecycle actions while files are preparing', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  expect(events.at(-1)).toMatchObject({ state: 'local', revision: 1 });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = service.changeFiles(opened.composeId, opened.revision, async () => {
    await wait;
    return null;
  });
  await vi.advanceTimersByTimeAsync(0);
  await expect(service.prepareSend(opened.composeId, opened.revision)).rejects.toThrow(
    'email-compose-preparation-held',
  );
  await expect(service.discard(opened.composeId)).rejects.toThrow('email-compose-preparation-held');
  await expect(service.close(opened.composeId)).rejects.toThrow('email-compose-preparation-held');
  await expect(service.cloneFrom(opened.composeId, opened.revision, 'other')).rejects.toThrow(
    'email-compose-preparation-held',
  );
  release();
  await pending;
});
it('waits for file preparation before stopping and never commits after shutdown', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const commit = vi.fn();
  const pending = service.changeFiles(opened.composeId, opened.revision, async () => {
    await wait;
    return commit;
  });
  await vi.advanceTimersByTimeAsync(0);
  let stopped = false;
  const stopping = service.stop().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toBe(false);
  const rejected = expect(pending).rejects.toThrow();
  release();
  await rejected;
  await stopping;
  expect(commit).not.toHaveBeenCalled();
});
it('removes an orphan draft when initialization fails', async () => {
  await service.stop();
  let orphanId = '';
  const cleanup = vi.fn(async () => {});
  service = new EmailComposeService({
    db: () => db,
    account: async () => account,
    resolveTarget: async () => ({ account, kind: 'new', fields }),
    initializeDraft: async (draft) => {
      orphanId = draft.id;
      throw new Error('import-failed');
    },
    cleanupDraft: cleanup,
    provider: () => provider,
    render: async () => {
      throw new Error('unused');
    },
    importDraft: async () => ({ fields, lossyFeatures: [] }),
    emit: () => {},
    now: Date.now,
  });
  await expect(service.open({ kind: 'new', accountId: account.accountId })).rejects.toThrow('import-failed');
  expect(readEmailDraft(db, orphanId)?.state).toBe('discarded');
  expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ id: orphanId }));
});
it('aborts and waits for an opening initializer before shutdown', async () => {
  await service.stop();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: (id: string) => void;
  const started = new Promise<string>((resolve) => {
    entered = resolve;
  });
  let signal: AbortSignal | undefined;
  service = makeService(async (draft, _target, ...rest) => {
    signal = rest[0] as AbortSignal | undefined;
    entered(draft.id);
    await wait;
  });
  const opening = service.open({ kind: 'new', accountId: account.accountId });
  const rejected = expect(opening).rejects.toThrow('email-compose-account-changed');
  const draftId = await started;
  let stopped = false;
  const stopping = service.stop().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(true);
  expect(stopped).toBe(false);
  release();
  await rejected;
  await stopping;
  expect(readEmailDraft(db, draftId)?.state).toBe('discarded');
});
it('aborts and waits for a matching account opening during quiesce', async () => {
  await service.stop();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: (id: string) => void;
  const started = new Promise<string>((resolve) => {
    entered = resolve;
  });
  let signal: AbortSignal | undefined;
  service = makeService(async (draft, _target, ...rest) => {
    signal = rest[0] as AbortSignal | undefined;
    entered(draft.id);
    await wait;
  });
  const opening = service.open({ kind: 'new', accountId: account.accountId });
  const rejected = expect(opening).rejects.toThrow('email-compose-account-changed');
  const draftId = await started;
  let quiesced = false;
  const quiescing = service.quiesceAccount(account.accountId).then(() => {
    quiesced = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(true);
  expect(quiesced).toBe(false);
  release();
  await rejected;
  await quiescing;
  expect(service.session(draftId)).toBeNull();
});
it('preserves an uninitialized private draft and its files if retention forbids orphan discard', async () => {
  await service.stop();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: (id: string) => void;
  const started = new Promise<string>((resolve) => {
    entered = resolve;
  });
  const cleanup = vi.fn(async () => {});
  service = makeService(
    async (draft) => {
      entered(draft.id);
      await wait;
    },
    undefined,
    null,
    cleanup,
  );
  const opening = service.open({ kind: 'new', accountId: account.accountId });
  const rejected = expect(opening).rejects.toThrow('email-compose-account-changed');
  const draftId = await started;
  insertRetentionOperation(db, {
    operationId: 'keep-opening',
    source: 'gmail',
    mode: 'keep',
    accountIds: [account.accountId],
    allAccounts: false,
    stage: 'release',
    errorCode: null,
  });
  setSourceEnabled(db, account.accountId, false);
  const quiescing = service.quiesceAccount(account.accountId);
  release();
  await rejected;
  await quiescing;
  expect(readEmailDraft(db, draftId)?.state).toBe('active');
  expect(cleanup).not.toHaveBeenCalled();
});
it('restores durable accepted and sent status and releases the Gmail read hold', async () => {
  const holds: number[] = [];
  await service.stop();
  service = new EmailComposeService({
    db: () => db,
    account: async () => account,
    resolveTarget: async () => ({ account, kind: 'new', savePolicy: 'provider', fields: { ...fields, markdown: '' } }),
    provider: () => provider,
    now: Date.now,
    emit: (event) => events.push(event),
    holdReads: (_id, until) => holds.push(until),
    render: async (draft) => ({
      from: account.address,
      to: [draft.fields.to],
      cc: [],
      bcc: [],
      subject: draft.fields.subject,
      html: `<p>${draft.fields.markdown}</p>`,
      text: draft.fields.markdown,
      semanticFingerprint: createHash('sha256').update(draft.fields.markdown).digest('hex'),
      files: [],
      thread: null,
    }),
    importDraft: async () => ({ fields, lossyFeatures: [] }),
  });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  const attempt = authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now() - 6_000);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, Date.now())).toBe(true);
  recordEmailOutcome(db, attempt.id, { kind: 'accepted', evidence: null }, Date.now());
  service.setSendState(edited.composeId, edited.revision, { state: 'accepted' });
  expect(holds.at(-1)).toBe(0);
  await service.stop();
  service = makeService();
  expect((await service.open({ kind: 'resume', composeId: edited.composeId })).status.state).toBe('accepted');
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent-1', observedAt: Date.now() } },
    Date.now(),
  );
  await service.stop();
  service = makeService();
  expect((await service.open({ kind: 'resume', composeId: edited.composeId })).status.state).toBe('sent');
});
it('a frozen unknown session releases the Gmail read hold while the composer stays open', async () => {
  const holds: number[] = [];
  await service.stop();
  const holding = (): EmailComposeService =>
    new EmailComposeService({
      db: () => db,
      account: async () => account,
      resolveTarget: async () => ({
        account,
        kind: 'new',
        savePolicy: 'provider',
        fields: { ...fields, markdown: '' },
      }),
      provider: () => provider,
      now: Date.now,
      emit: (event) => events.push(event),
      holdReads: (_id, until) => holds.push(until),
      render: async (draft) => ({
        from: account.address,
        to: [draft.fields.to],
        cc: [],
        bcc: [],
        subject: draft.fields.subject,
        html: `<p>${draft.fields.markdown}</p>`,
        text: draft.fields.markdown,
        semanticFingerprint: createHash('sha256').update(draft.fields.markdown).digest('hex'),
        files: [],
        thread: null,
      }),
      importDraft: async () => ({ fields, lossyFeatures: [] }),
    });
  service = holding();
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  // An unknown save may still owe a provider write (its recheck): it keeps holding acquisition.
  service.setSendState(edited.composeId, edited.revision, { state: 'unknown', operation: 'save' });
  expect(holds.at(-1)).toBeGreaterThan(0);
  const attempt = authorizeEmailAttempt(db, edited.composeId, edited.revision, Date.now() - 6_000);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, Date.now())).toBe(true);
  recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, Date.now());
  // A lost send writes nothing more to Gmail: acquisition, which Check again needs, runs with the composer open.
  service.setSendState(edited.composeId, edited.revision, { state: 'unknown', operation: 'send' });
  expect(holds.at(-1)).toBe(0);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(holds.at(-1)).toBe(0);
  // The session is still open (BUG-016: no Close is needed).
  expect((await service.flush(edited.composeId)).status.state).toBe('unknown');
  // Resumed after a restart, the frozen unknown send holds nothing either.
  await service.stop();
  holds.length = 0;
  service = holding();
  const resumed = await service.open({ kind: 'resume', composeId: edited.composeId });
  expect(resumed.status).toMatchObject({ state: 'unknown', operation: 'send' });
  expect(holds.filter((until) => until > 0)).toEqual([]);
});
it('quiesces one account and suppresses late status after a pending preparation', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = service.changeFiles(opened.composeId, opened.revision, async () => {
    await wait;
    return null;
  });
  await vi.advanceTimersByTimeAsync(0);
  let finished = false;
  const quiesced = service.quiesceAccount(account.accountId).then(() => {
    finished = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(false);
  const rejected = expect(pending).rejects.toThrow('email-compose-account-changed');
  release();
  await rejected;
  await quiesced;
  const count = events.length;
  service.setSendState(opened.composeId, opened.revision, { state: 'sent' });
  expect(events).toHaveLength(count);
  expect(service.session(opened.composeId)).toBeNull();
});
it('persists pending local text after the exact account enters a journaled Keep fence', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, {
    ...fields,
    markdown: 'Keep this private text',
  });
  insertRetentionOperation(db, {
    operationId: 'keep-mail-service',
    source: 'gmail',
    mode: 'keep',
    accountIds: [account.accountId],
    allAccounts: false,
    stage: 'release',
    errorCode: null,
  });
  setSourceEnabled(db, account.accountId, false);
  await service.quiesceAccount(account.accountId);
  expect(readEmailDraft(db, opened.composeId)).toMatchObject({
    revision: edited.revision,
    fields: { markdown: 'Keep this private text' },
  });
  expect(calls).toHaveLength(0);
});
it('refuses file preparation while a provider save has an unknown outcome', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  saveResult = async (input) => ({ kind: 'unknown', operationId: input.operationId, candidate: null });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  const prepare = vi.fn();
  await expect(service.changeFiles(edited.composeId, edited.revision, prepare)).rejects.toThrow(
    'email-compose-preparation-held',
  );
  expect(prepare).not.toHaveBeenCalled();
});
it('can adopt an externally edited uncertain candidate and save a later private edit', async () => {
  saveResult = async (input) => {
    current = saved(input);
    current = {
      ...current,
      message: {
        ...current.message,
        text: 'External body',
        html: '<p>External body</p>',
        semanticFingerprint: 'external',
      },
    };
    return { kind: 'unknown', operationId: input.operationId, candidate: current.binding };
  };
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect((await service.recheckOperation(edited.composeId)).status.state).toBe('conflict');
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: edited.composeId });
  const adopted = await service.resolveConflict(resumed.composeId, 'load-provider', resumed.revision);
  expect(adopted.fields.markdown).toBe('External body');
  saveResult = null;
  const next = await service.save(adopted.composeId, adopted.revision, {
    ...adopted.fields,
    markdown: 'Later private edit',
  });
  const flushed = await service.flush(next.composeId);
  expect(flushed.status.state).toBe('saved');
  expect(current?.message.text).toBe('Later private edit');
});
/** A provider draft whose formatting cannot round-trip, as the initializer inspected it. */
function lossyImport(): ProviderDraftSnapshot {
  return {
    binding: {
      provider: 'gmail',
      accountId: account.accountId,
      generation: account.generation,
      draftId: 'native-lossy',
      messageId: 'native-lossy-1',
    },
    revision: { provider: 'gmail', token: 'lossy-1', semanticFingerprint: 'lossy-fingerprint' },
    message: {
      from: account.address,
      to: [fields.to],
      cc: [],
      bcc: [],
      subject: fields.subject,
      html: '<table><tr><td><img src="https://example.test/a.png">Hello</td></tr></table>',
      text: 'Hello',
      semanticFingerprint: 'lossy-fingerprint',
      files: [],
      thread: null,
    },
  };
}
function lossyService(
  target: Pick<ResolvedComposeTarget, 'kind' | 'parentRecordId'> = { kind: 'draft', parentRecordId: 'gmail:draft-1' },
  thread: RenderedEmail['thread'] = null,
) {
  const inspected = lossyImport();
  current = inspected;
  return makeService(
    async () => ({ fields, snapshot: inspected, lossyFeatures: ['remote-image', 'layout-table'] }),
    undefined,
    thread,
    undefined,
    async () => ({ account, ...target, savePolicy: 'provider', fields: { ...fields, markdown: '' } }),
  );
}
const lossyTarget = { kind: 'draft' as const, recordId: 'gmail:draft-1' };
it('keeps a lossy provider import blocked after the composer restarts', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed.status).toMatchObject({ state: 'unsupported', reasons: ['remote-image', 'layout-table'] });
  await service.save(resumed.composeId, resumed.revision, { ...fields, markdown: 'Private correction' });
  await service.flush(resumed.composeId);
  expect(calls).toHaveLength(0);
});
it('the waiting choice survives a service restart', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  const edited = await service.save(resumed.composeId, resumed.revision, { ...fields, markdown: 'Private correction' });
  await service.flush(edited.composeId);
  expect(calls).toHaveLength(0);
  const converted = await service.resolveImport(edited.composeId, 'convert', edited.revision);
  expect(converted.status.state).toBe('local');
  await service.flush(edited.composeId);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.binding).toEqual(lossyImport().binding);
  expect(calls[0]!.message.text).toBe('Private correction');
});
it('convert replaces the same provider draft once after a matching recheck', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  expect(opened.status).toMatchObject({ state: 'unsupported' });
  const converted = await service.resolveImport(opened.composeId, 'convert', opened.revision);
  expect(converted.composeId).toBe(opened.composeId);
  expect(readEmailImportIssues(db, opened.composeId)).toEqual([]);
  const flushed = await service.flush(opened.composeId);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    logicalDraftId: opened.composeId,
    binding: lossyImport().binding,
    expectedRevision: lossyImport().revision,
  });
  expect(flushed.status.state).toBe('saved');
  expect(calls[0]!.message.html).toBe('<p>Hello</p>');
  await expect(service.prepareSend(opened.composeId, flushed.revision)).resolves.toBeUndefined();
});
it('convert twice saves the provider draft once', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  await Promise.all([
    service.resolveImport(opened.composeId, 'convert', opened.revision),
    service.resolveImport(opened.composeId, 'convert', opened.revision),
  ]);
  await service.resolveImport(opened.composeId, 'convert', opened.revision);
  await service.flush(opened.composeId);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(1);
});
it('convert after a provider revision change becomes a conflict and writes nothing', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  current = {
    ...current!,
    revision: { ...current!.revision, token: 'lossy-2' },
    message: { ...current!.message, text: 'Edited in Gmail' },
  };
  const result = await service.resolveImport(opened.composeId, 'convert', opened.revision);
  expect(result.status.state).toBe('conflict');
  await service.flush(opened.composeId);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(0);
  expect(current.message.text).toBe('Edited in Gmail');
  expect(readEmailImportIssues(db, opened.composeId)).toEqual(['remote-image', 'layout-table']);
  await expect(service.prepareSend(opened.composeId, opened.revision)).rejects.toThrow('not-provider-saved');
});
it('separate copy of a lossy reply keeps its reply target and thread', async () => {
  const thread: RenderedEmail['thread'] = {
    kind: 'reply',
    parentRecordId: 'gmail:parent-1',
    nativeParentId: 'native-parent',
    inReplyTo: '<original@example.test>',
    references: ['<original@example.test>'],
  };
  await service.stop();
  service = lossyService({ kind: 'reply', parentRecordId: 'gmail:parent-1' }, thread);
  const opened = await service.open({ kind: 'reply', recordId: 'gmail:parent-1' });
  expect(opened.status).toMatchObject({ state: 'unsupported' });
  const copy = await service.resolveImport(opened.composeId, 'separate', opened.revision);
  expect(copy.composeId).not.toBe(opened.composeId);
  expect(copy.fields).toEqual(fields);
  expect(readEmailDraft(db, copy.composeId)).toMatchObject({
    accountId: account.accountId,
    kind: 'reply',
    parentRecordId: 'gmail:parent-1',
  });
  await service.flush(copy.composeId);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ logicalDraftId: copy.composeId, binding: null });
  expect(copy.unthreadedCopy).toBeUndefined();
  expect(readEmailDraft(db, opened.composeId)?.state).toBe('active');
  expect(readEmailImportIssues(db, opened.composeId)).toEqual(['remote-image', 'layout-table']);
});
it('restart between Convert and the first provider save keeps Send blocked until the converted save lands', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  const edited = await service.save(opened.composeId, opened.revision, { ...fields, markdown: 'Converted text' });
  const converted = await service.resolveImport(edited.composeId, 'convert', edited.revision);
  await service.stop();
  expect(calls).toHaveLength(0);
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed).toMatchObject({ revision: converted.revision, status: { state: 'local' } });
  expect(resumed.providerSavedRevision).not.toBe(resumed.revision);
  expect(current).toEqual(lossyImport());
  await service.prepareSend(resumed.composeId, resumed.revision);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ binding: lossyImport().binding, expectedRevision: lossyImport().revision });
  expect(calls[0]!.message.text).toBe('Converted text');
  expect(service.session(resumed.composeId)?.status.state).toBe('saved');
});
it('a different import choice while one is in flight is refused', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  const convert = service.resolveImport(opened.composeId, 'convert', opened.revision);
  await expect(service.resolveImport(opened.composeId, 'separate', opened.revision)).rejects.toThrow(
    'email-compose-import-choice-held',
  );
  expect((await convert).composeId).toBe(opened.composeId);
});
it('convert is refused while an uncertain provider operation is held', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  beginEmailOperation(db, opened.composeId, opened.revision, 'save', Date.now());
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed.status.state).toBe('unknown');
  await expect(service.resolveImport(resumed.composeId, 'convert', resumed.revision)).rejects.toThrow(
    'email-compose-operation-held',
  );
  expect(calls).toHaveLength(0);
});
it('edits while waiting stay private past the autosave delay', async () => {
  await service.stop();
  service = lossyService();
  const opened = await service.open(lossyTarget);
  const edited = await service.save(opened.composeId, opened.revision, { ...fields, markdown: 'Waiting edit' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(0);
  expect(readEmailDraft(db, opened.composeId)?.fields.markdown).toBe('Waiting edit');
  expect(service.session(opened.composeId)?.status).toMatchObject({ state: 'unsupported' });
  await expect(service.prepareSend(opened.composeId, edited.revision)).rejects.toThrow('not-provider-saved');
  expect(calls).toHaveLength(0);
  await service.resolveImport(opened.composeId, 'convert', edited.revision);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.message.text).toBe('Waiting edit');
});
it('abandons an uncertain session without retrying its provider mutation', async () => {
  saveResult = async (input) => ({ kind: 'unknown', operationId: input.operationId, candidate: null });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect(calls).toHaveLength(1);
  await service.abandon(edited.composeId);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls).toHaveLength(1);
  expect(service.session(edited.composeId)).toBeNull();
  expect((await service.open({ kind: 'resume', composeId: edited.composeId })).status).toMatchObject({
    state: 'unknown',
    operation: 'save',
  });
});
it('creates separate preparation when a new message changes From and retains the former provider draft', async () => {
  const other = activateAccount(db, 'outlook-mail', 'other@example.test', null, 'unavailable');
  const otherAccount: ComposeAccountContext = {
    provider: 'outlook-mail',
    accountId: other.account.id,
    generation: other.connection.generation,
    address: 'other@example.test',
    ownAddresses: ['other@example.test'],
  };
  await service.stop();
  service = makeService(undefined, async (id) => (id === account.accountId ? account : otherAccount));
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  const changed = await service.cloneFrom(opened.composeId, 2, otherAccount.accountId);
  expect(changed).toMatchObject({
    accountId: otherAccount.accountId,
    provider: 'outlook-mail',
    fields,
    providerSavedRevision: null,
  });
  expect(changed.composeId).not.toBe(opened.composeId);
  expect(readEmailDraft(db, opened.composeId)?.state).toBe('active');
  expect(current?.binding.accountId).toBe(account.accountId);
  expect(calls).toHaveLength(1);
});
it('advances the private revision for file changes without losing the current fields', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  const updated = await service.filesChanged(opened.composeId, 2);
  expect(updated).toMatchObject({ revision: 3, fields, status: { state: 'local' } });
  await service.flush(opened.composeId);
  expect(calls.map((call) => call.localRevision)).toEqual([2, 3]);
});

it('keeps local attachment edits private before an explicit Send', async () => {
  await service.stop();
  service = makeService(undefined, undefined, null, undefined, async () => ({
    account,
    kind: 'new',
    savePolicy: 'local',
    fields,
  }));
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const commit = vi.fn();
  const updated = await service.changeFiles(opened.composeId, opened.revision, async () => commit);
  expect(commit).toHaveBeenCalledOnce();
  expect(updated.revision).toBeGreaterThan(opened.revision);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(calls).toHaveLength(0);
  expect(service.session(opened.composeId)?.status.state).toBe('local');
});
it('rechecks a known uncertain candidate read-only and retains newer private edits', async () => {
  saveResult = async (input) => {
    current = saved(input);
    return { kind: 'unknown', operationId: input.operationId, candidate: current.binding };
  };
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  await service.save(opened.composeId, 2, { ...fields, markdown: 'Newer private edit' });
  await service.recheckOperation(opened.composeId);
  expect(calls).toHaveLength(1);
  expect(service.session(opened.composeId)).toMatchObject({
    revision: 3,
    providerSavedRevision: 2,
    status: { state: 'local' },
  });
  expect(readEmailDraft(db, opened.composeId)?.fields.markdown).toBe('Newer private edit');
});
it('establishes private ownership before importing provider files and content', async () => {
  await service.stop();
  let ownedId = '';
  service = makeService(async (draft) => {
    ownedId = draft.id;
    expect(readEmailDraft(db, draft.id)?.accountId).toBe(account.accountId);
    return { fields, lossyFeatures: ['remote-image'] };
  });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  expect(opened.composeId).toBe(ownedId);
  expect(opened.fields).toEqual(fields);
  expect(opened.localSavedRevision).toBe(opened.revision);
  expect(opened.status).toMatchObject({ state: 'unsupported', reasons: ['remote-image'] });
  await service.save(opened.composeId, opened.revision, { ...fields, markdown: 'Private correction' });
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(0);
});
it('freezes the prepared revision while sending', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.prepareSend(opened.composeId, 2);
  expect(calls).toHaveLength(1);
  service.setSendState(opened.composeId, 2, { state: 'sending' });
  await expect(service.save(opened.composeId, 2, { ...fields, markdown: 'Edited' })).rejects.toThrow(
    'email-compose-send-held',
  );
  expect(service.session(opened.composeId)?.status.state).toBe('sending');
});
it('rejects editing once dispatch starts, and leaves the provider check of a Send to its dispatch', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.prepareSend(opened.composeId, 2);
  service.setSendState(opened.composeId, 2, { state: 'sending' });
  await expect(service.save(opened.composeId, 2, { ...fields, markdown: 'Too late' })).rejects.toThrow('send-held');
  service.setSendState(opened.composeId, 2, { state: 'saved' });
  // Preparation does not need the provider page. Dispatch revalidates the revision before sending.
  current = { ...current!, revision: { ...current!.revision, token: 'external' } };
  const read = vi.spyOn(provider, 'readDraft');
  await expect(service.prepareSend(opened.composeId, 2)).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(service.session(opened.composeId)?.status.state).toBe('saved');
});
it('lets an authored unsupported document recover after a source correction', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  renderFailure = new UnsupportedEmailMarkupError(['mdx-expression']);
  await service.save(opened.composeId, 1, { ...fields, markdown: '{unsafe}' });
  await service.flush(opened.composeId);
  expect(service.session(opened.composeId)?.status).toMatchObject({
    state: 'unsupported',
    reasons: ['mdx-expression'],
  });
  renderFailure = null;
  await service.save(opened.composeId, 2, fields);
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(1);
  expect(service.session(opened.composeId)?.status.state).toBe('saved');
});
it('reports conversion worker failure separately from unsupported Markdown', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  renderFailure = new Error('worker-exited');
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  expect(service.session(opened.composeId)?.status).toMatchObject({
    state: 'save-failed',
    code: 'email-compose-formatting-unavailable',
  });
  expect(calls).toHaveLength(0);
  expect(readEmailDraft(db, opened.composeId)?.fields).toEqual(fields);
});
it('rejects a different-account read before any provider mutation', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  current = { ...current!, binding: { ...current!.binding, accountId: 'other-account' } };
  await service.save(opened.composeId, 2, { ...fields, markdown: 'Private second' });
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(1);
  expect(service.session(opened.composeId)?.status.state).toBe('save-failed');
});
it('commits local preparation within 300ms and saves the provider after two seconds', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, 1, fields);
  expect(edited.revision).toBe(2);
  expect(readEmailDraft(db, opened.composeId)?.fields.markdown).toBe('');
  await vi.advanceTimersByTimeAsync(300);
  expect(readEmailDraft(db, opened.composeId)?.fields.markdown).toBe('Hello');
  expect(calls).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1_700);
  expect(calls.map((call) => call.localRevision)).toEqual([2]);
  expect(service.session(opened.composeId)).toMatchObject({
    revision: 2,
    localSavedRevision: 2,
    providerSavedRevision: 2,
    status: { state: 'saved' },
  });
  expect(readEmailHistory(db, opened.composeId).items.map((row) => row.revision)).toEqual([2, 1]);
});
it('keeps one provider flight, newest pending revision and truthful late acknowledgements', async () => {
  let resolve: ((result: ProviderSaveResult) => void) | undefined;
  saveResult = async (input) =>
    input.localRevision === 2
      ? new Promise((done) => {
          resolve = done;
        })
      : { kind: 'saved', snapshot: saved(input) };
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await vi.advanceTimersByTimeAsync(2_000);
  await service.save(opened.composeId, 2, { ...fields, markdown: 'Third' });
  await service.save(opened.composeId, 3, { ...fields, markdown: 'Fourth' });
  await vi.advanceTimersByTimeAsync(300);
  expect(calls).toHaveLength(1);
  resolve!({ kind: 'saved', snapshot: saved(calls[0]!) });
  await service.flush(opened.composeId);
  expect(calls.map((call) => call.localRevision)).toEqual([2, 4]);
  expect(
    events.some((event) => event.revision === 4 && event.providerSavedRevision === 2 && event.state === 'saved'),
  ).toBe(false);
});
it('freezes detected external edits and conflicting discard without overwriting either version', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  current = {
    ...current!,
    revision: { ...current!.revision, token: 'external' },
    message: { ...current!.message, text: 'External edit' },
  };
  await service.save(opened.composeId, 2, { ...fields, markdown: 'Private edit' });
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(1);
  expect(service.session(opened.composeId)?.status.state).toBe('conflict');
  expect(readEmailDraft(db, opened.composeId)?.fields.markdown).toBe('Private edit');
  expect((await service.discard(opened.composeId)).kind).toBe('conflict');
  const separate = await service.resolveConflict(opened.composeId, 'keep-separate', 3);
  expect(separate.composeId).not.toBe(opened.composeId);
  expect(current.message.text).toBe('External edit');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(calls).toHaveLength(2);
  expect(service.session(separate.composeId)?.status.state).toBe('saved');
});
it('preserves unknown create across service restart and never recreates automatically', async () => {
  saveResult = async (input) => ({ kind: 'unknown', operationId: input.operationId, candidate: null });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  expect(service.session(opened.composeId)?.status.state).toBe('unknown');
  await service.stop();
  service = makeService();
  const resumed = await service.open({ kind: 'resume', composeId: opened.composeId });
  expect(resumed.status.state).toBe('unknown');
  await service.save(resumed.composeId, 2, { ...fields, markdown: 'New private version' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toHaveLength(1);
  expect(readEmailDraft(db, resumed.composeId)?.fields.markdown).toBe('New private version');
});
it('fences stale local and account revisions and closes locally saved empty preparation', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await expect(service.save(opened.composeId, 1, { ...fields, markdown: 'Stale' })).rejects.toThrow(
    'email-compose-stale-draft',
  );
  await service.flush(opened.composeId);
  setSourceEnabled(db, account.accountId, false);
  await expect(service.save(opened.composeId, 2, fields)).rejects.toThrow('email-compose-account-changed');
});

it('treats a failed preflight read as a save failure, not an uncertain mutation', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  provider.readDraft = async () => {
    throw new Error('offline');
  };
  await service.save(opened.composeId, 2, { ...fields, markdown: 'New private text' });
  await service.flush(opened.composeId);
  expect(service.session(opened.composeId)?.status.state).toBe('save-failed');
  expect(calls).toHaveLength(1);
});
it('can edit and save again after a conflicting discard is resolved by loading the provider', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  await service.save(opened.composeId, 1, fields);
  await service.flush(opened.composeId);
  current = {
    ...current!,
    revision: { ...current!.revision, token: 'external' },
    message: { ...current!.message, text: 'External text' },
  };
  expect((await service.discard(opened.composeId)).kind).toBe('conflict');
  const loaded = await service.resolveConflict(opened.composeId, 'load-provider', 2);
  expect(loaded.fields.markdown).toBe('External text');
  await service.save(opened.composeId, loaded.revision, { ...fields, markdown: 'After resolving' });
  await service.flush(opened.composeId);
  expect(calls).toHaveLength(2);
  expect(service.session(opened.composeId)?.status.state).toBe('saved');
});
it('closes and recovers empty private preparation without creating a provider draft', async () => {
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  expect(await service.close(opened.composeId)).toMatchObject({ kind: 'closed', providerSavedRevision: null });
  expect((await service.open({ kind: 'resume', composeId: opened.composeId })).fields.markdown).toBe('');
  expect(calls).toHaveLength(0);
});

// add-contact-ask-and-reply D148: a Contact's reply box opens a new message already addressed to the Contact.
const resolvingTargets = () =>
  createProviderTargetResolver({
    db: () => db,
    account: async () => account,
    readBody: async () => ({ markdown: '', complete: true }),
    prepareReplyQuote: async (markdown) => ({ kind: 'ok', markdown }),
  });

// Value: protects=1 visit to New message does not leave a draft behind; fails_when=each open of an empty new message
// creates another draft row; why_new=opening and closing the composer left empty drafts; seam=service.open and close
it('opens the untouched new draft of the account again, and a new one after the user writes', async () => {
  await service.stop();
  service = makeService(undefined, undefined, null, undefined, resolvingTargets());
  const first = await service.open({ kind: 'new', accountId: account.accountId });
  await service.close(first.composeId);
  const second = await service.open({ kind: 'new', accountId: account.accountId });
  expect(second.composeId).toBe(first.composeId);
  await service.save(second.composeId, second.revision, fields);
  await service.close(second.composeId);
  const third = await service.open({ kind: 'new', accountId: account.accountId });
  expect(third.composeId).not.toBe(first.composeId);
  expect(third.fields.markdown).toBe('');
});

// Value: protects=the reply box's mail opens addressed to the Contact, saved as the draft's first revision (D148);
// fails_when=composeOpen drops `to` or saves it only on a later edit; seam=service.open with the real target resolver
it('new message pre-fills To', async () => {
  await service.stop();
  service = makeService(undefined, undefined, null, undefined, resolvingTargets());
  const opened = await service.open({
    kind: 'new',
    accountId: account.accountId,
    to: ['jonas@northwind.example', 'Ana Lima <ana@example.test>'],
  });
  expect(opened.fields.to).toBe('jonas@northwind.example, Ana Lima <ana@example.test>');
  expect(readEmailDraft(db, opened.composeId)).toMatchObject({
    revision: opened.revision,
    fields: { to: 'jonas@northwind.example, Ana Lima <ana@example.test>', cc: '', bcc: '', subject: '' },
  });
  // Without `to`, a new message opens empty as before.
  const plain = await service.open({ kind: 'new', accountId: account.accountId });
  expect(plain.fields.to).toBe('');
});

// Value: protects=main, not the window, decides what an address is (parseAddressList), before any private draft row;
// fails_when=an invalid or multi-address entry is saved; seam=service.open with the real target resolver
it('invalid To is refused before any draft', async () => {
  await service.stop();
  service = makeService(undefined, undefined, null, undefined, resolvingTargets());
  for (const to of [['not an address'], ['a@example.test, b@example.test'], ['jonas@northwind.example', '']])
    await expect(service.open({ kind: 'new', accountId: account.accountId, to })).rejects.toThrow(
      'compose-invalid-recipient',
    );
  expect(db.prepare('SELECT count(*) FROM email_compose_drafts').pluck().get()).toBe(0);
});
// add-browser-session-sources task 5.5: "Send while sign-in is needed" sends nothing and offers Reconnect.
it('refuses Send with reconnect-needed after a save that needed a sign-in, and dispatches nothing', async () => {
  saveResult = async () => ({ kind: 'unavailable', code: 'reconnect-needed' });
  const opened = await service.open({ kind: 'new', accountId: account.accountId });
  const edited = await service.save(opened.composeId, opened.revision, fields);
  await service.flush(edited.composeId);
  expect(service.session(edited.composeId)?.status).toMatchObject({ state: 'save-failed', code: 'reconnect-needed' });
  await expect(service.prepareSend(edited.composeId, edited.revision)).rejects.toThrow('reconnect-needed');
  expect(readEmailDraft(db, edited.composeId)?.fields.markdown).toBe(fields.markdown);
});
