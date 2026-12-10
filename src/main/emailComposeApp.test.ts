import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db/index';
import { activateAccount } from '../db/source/sourceRepositoryHelpers';
import { renderEmailMarkdown, importEmailHtml } from '../shared/node/emailMarkup';
import { prepareEmailReplyQuote } from '../shared/node/emailReplyQuote';
import type {
  EmailComposeProvider,
  ProviderDraftSnapshot,
  ProviderSaveInput,
} from '../shared/node/emailComposeProvider';
import { seedRecord } from '../db/rag/testing';
import { readEmailDraft } from '../db/email-compose/drafts';
import { emailComposeTarget } from '../db/email-compose/targets';
import { createEmailComposeApp } from './emailComposeApp';

const db = open(':memory:');
let directory = '',
  close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  db.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
it('saves a formatted preparation with the actual account owner and blocks provider construction failure before effects', async () => {
  directory = await mkdtemp(join(tmpdir(), 'brief-email-app-'));
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  let current: ProviderDraftSnapshot | null = null;
  const effect = vi.fn(async (input: ProviderSaveInput) => {
    current = {
      binding: {
        accountId: input.accountId,
        generation: input.generation,
        provider: 'gmail',
        draftId: 'draft-1',
        messageId: 'message-1',
      },
      revision: { provider: 'gmail', token: 'v1', semanticFingerprint: input.message.semanticFingerprint },
      message: input.message,
    };
    return { kind: 'saved' as const, snapshot: current };
  });
  const provider: EmailComposeProvider = {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    readDraft: async () => (current ? { kind: 'found', snapshot: current } : { kind: 'gone' }),
    saveDraft: effect,
    discardDraft: async () => ({ kind: 'discarded' }),
    dispatch: async () => ({ kind: 'unknown' }),
    checkOutcome: async () => ({ kind: 'unknown' }),
  };
  let enabled = false;
  let composingAvailable = true;
  const app = createEmailComposeApp({
    db: () => db,
    filesRoot: directory,
    sourceFilesRoot: () => directory,
    markup: {
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
      import: async (html) => importEmailHtml(html),
      prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
      dispose: async () => {},
    },
    providers: () => ({
      providerFor: async () => {
        if (!enabled) throw new Error('permission-missing');
        return provider;
      },
      adoptProviderSnapshot: () => {},
    }),
    capabilities: () => ({ ...provider.capabilities(), newMessage: composingAvailable }),
    initialBinding: async () => {
      throw new Error('unused');
    },
    readDetail: async () => null,
    pickFiles: async () => [],
    emit: () => {},
    quitAnswer: () => {},
    now: Date.now,
  });
  close = app.stop;
  expect(await app.operations.accounts()).toEqual([
    { accountId: active.account.id, provider: 'gmail', address: 'me@example.test' },
  ]);
  composingAvailable = false;
  expect(await app.operations.accounts()).toEqual([]);
  composingAvailable = true;
  const opened = await app.operations.open({ kind: 'new', accountId: active.account.id });
  expect(opened.from).toBe('me@example.test');
  const edited = await app.operations.save(opened.composeId, opened.revision, {
    to: 'ana@example.test',
    cc: '',
    bcc: '',
    subject: 'Hello',
    markdown: '**Formatted**',
  });
  expect((await app.operations.flush(edited.composeId)).status).toMatchObject({
    state: 'save-failed',
    code: 'permission-missing',
  });
  expect(effect).not.toHaveBeenCalled();
  // The provider can be built again (a sign-in repaired): the next flush saves.
  enabled = true;
  await app.operations.flush(edited.composeId);
  expect(effect).toHaveBeenCalledTimes(1);
  expect(effect.mock.calls[0]?.[0].message.html).toContain('<strong>Formatted</strong>');
});

const PARENT_MESSAGE_ID = '<parent@example.test>';
/** A held Gmail reply draft whose formatting cannot round-trip, opened through the production draft path. */
async function lossyImportedReply(heldParents: number) {
  const testDb = open(':memory:');
  const testDirectory = await mkdtemp(join(tmpdir(), 'brief-email-lossy-'));
  const active = activateAccount(testDb, 'gmail', 'me@example.test', null, 'unavailable');
  const gmail = (key: string, labels: string[], headers: { name: string; value: string }[]) =>
    seedRecord(testDb, 'gmail', key, {
      accountId: active.account.id,
      edit: (payload) => {
        if (payload.source !== 'gmail') return;
        payload.labels = labels;
        payload.threadId = 'thread-1';
        payload.headers = headers;
      },
    });
  const heldDraft = gmail('draft-1', ['DRAFT'], [{ name: 'In-Reply-To', value: PARENT_MESSAGE_ID }]);
  const parents = Array.from({ length: heldParents }, (_, index) =>
    gmail(`parent-${index + 1}`, ['INBOX'], [{ name: 'Message-ID', value: PARENT_MESSAGE_ID }]),
  );
  const binding = {
    provider: 'gmail' as const,
    accountId: active.account.id,
    generation: active.connection.generation,
    draftId: 'native-lossy',
    messageId: 'native-lossy-1',
  };
  const lossy: ProviderDraftSnapshot = {
    binding,
    revision: { provider: 'gmail', token: 'native-lossy-1', semanticFingerprint: 'lossy' },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Re: Plans',
      html: '<p>Hello</p><table><tr><td><img src="https://example.test/a.png"></td></tr></table>',
      text: 'Hello',
      semanticFingerprint: 'lossy',
      files: [],
      thread: null,
      inReplyTo: PARENT_MESSAGE_ID,
    },
  };
  const saves: ProviderSaveInput[] = [];
  const provider: EmailComposeProvider = {
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    readDraft: async (read) =>
      read.provider === 'gmail' && read.draftId === binding.draftId
        ? { kind: 'found', snapshot: lossy }
        : { kind: 'gone' },
    saveDraft: async (input) => {
      saves.push(input);
      return {
        kind: 'saved',
        snapshot: {
          binding: { ...binding, draftId: 'native-copy', messageId: `copy-${input.localRevision}` },
          revision: { provider: 'gmail', token: `copy-${input.localRevision}`, semanticFingerprint: 'copy' },
          message: input.message,
        },
      };
    },
    discardDraft: async () => ({ kind: 'discarded' }),
    dispatch: async () => ({ kind: 'unknown' }),
    checkOutcome: async () => ({ kind: 'unknown' }),
  };
  const app = createEmailComposeApp({
    db: () => testDb,
    filesRoot: testDirectory,
    sourceFilesRoot: () => testDirectory,
    markup: {
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
      import: async (html) => importEmailHtml(html),
      prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
      dispose: async () => {},
    },
    providers: () => ({ providerFor: async () => provider, adoptProviderSnapshot: () => {} }),
    capabilities: () => provider.capabilities(),
    initialBinding: async () => binding,
    readDetail: async () => null,
    pickFiles: async () => [],
    emit: () => {},
    quitAnswer: () => {},
    now: Date.now,
  });
  const opened = await app.operations.open({ kind: 'draft', recordId: heldDraft.id });
  expect(opened.status.state).toBe('unsupported');
  const copy = await app.service.resolveImport(opened.composeId, 'separate', opened.revision);
  await app.operations.flush(copy.composeId);
  return {
    db: testDb,
    parents,
    opened,
    copy,
    saves,
    dispose: async () => {
      await app.stop();
      testDb.close();
      await rm(testDirectory, { recursive: true, force: true });
    },
  };
}

it('separate copy of a lossy imported reply keeps its held parent and thread', async () => {
  const run = await lossyImportedReply(1);
  try {
    const parent = run.parents[0]!;
    expect(run.copy.composeId).not.toBe(run.opened.composeId);
    expect(run.copy).toMatchObject({ kind: 'reply', fields: { to: 'ana@example.test', subject: 'Re: Plans' } });
    expect(run.copy.unthreadedCopy).toBeUndefined();
    expect(readEmailDraft(run.db, run.copy.composeId)?.parentRecordId).toBe(parent.id);
    expect(run.saves).toHaveLength(1);
    expect(run.saves[0]).toMatchObject({ logicalDraftId: run.copy.composeId, binding: null });
    expect(run.saves[0]!.message.thread).toEqual({
      kind: 'reply',
      parentRecordId: parent.id,
      nativeParentId: emailComposeTarget(run.db, parent.id)!.payload.messageId,
      inReplyTo: PARENT_MESSAGE_ID,
      references: [],
    });
    expect(readEmailDraft(run.db, run.opened.composeId)?.state).toBe('active');
  } finally {
    await run.dispose();
  }
});

it('separate copy without a held parent is an unthreaded new message', async () => {
  const run = await lossyImportedReply(0);
  try {
    expect(run.copy).toMatchObject({ kind: 'new', unthreadedCopy: true, fields: { subject: 'Re: Plans' } });
    expect(readEmailDraft(run.db, run.copy.composeId)?.parentRecordId).toBeNull();
    expect(run.saves).toHaveLength(1);
    expect(run.saves[0]).toMatchObject({ binding: null, message: { thread: null } });
  } finally {
    await run.dispose();
  }
});

it('two held messages matching In-Reply-To make an unthreaded copy', async () => {
  const run = await lossyImportedReply(2);
  try {
    expect(run.copy).toMatchObject({ kind: 'new', unthreadedCopy: true });
    expect(readEmailDraft(run.db, run.copy.composeId)?.parentRecordId).toBeNull();
    expect(run.saves).toHaveLength(1);
    expect(run.saves[0]!.message.thread).toBeNull();
  } finally {
    await run.dispose();
  }
});

// Value: protects=the reply box shows real recipients before any draft (global constraint: no session, draft, provider
// request or body read); fails_when=the preview reads the parent body, builds a provider or writes a draft;
// why_new=composeReplyPreview; seam=none
it('preview opens no session', async () => {
  const testDb = open(':memory:');
  const testDirectory = await mkdtemp(join(tmpdir(), 'brief-email-preview-'));
  const active = activateAccount(testDb, 'gmail', 'me@example.test', null, 'unavailable');
  const parent = seedRecord(testDb, 'gmail', 'parent-1', {
    accountId: active.account.id,
    edit: (payload) => {
      if (payload.source !== 'gmail') return;
      payload.labels = ['INBOX'];
      payload.title = 'Plans';
      payload.headers = [{ name: 'Reply-To', value: 'desk@example.test' }];
      payload.participants = [
        { role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Ruiz' },
        { role: 'to', kind: 'email', value: 'me@example.test' },
        { role: 'to', kind: 'email', value: 'ben@example.test', name: 'Ben Ode' },
        { role: 'cc', kind: 'email', value: 'cara@example.test' },
      ];
    },
  });
  const providerFor = vi.fn(async (): Promise<EmailComposeProvider> => {
    throw new Error('unused');
  });
  const readDetail = vi.fn(async () => null);
  const app = createEmailComposeApp({
    db: () => testDb,
    filesRoot: testDirectory,
    sourceFilesRoot: () => testDirectory,
    markup: {
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
      import: async (html) => importEmailHtml(html),
      prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
      dispose: async () => {},
    },
    providers: () => ({ providerFor, adoptProviderSnapshot: () => {} }),
    capabilities: () => ({
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    }),
    initialBinding: async () => {
      throw new Error('unused');
    },
    readDetail,
    pickFiles: async () => [],
    emit: () => {},
    quitAnswer: () => {},
    now: Date.now,
  });
  try {
    expect(await app.operations.previewReply({ kind: 'reply-all', recordId: parent.id })).toEqual({
      to: 'desk@example.test, ben@example.test',
      cc: 'cara@example.test',
      subject: 'Re: Plans',
      names: { 'ben@example.test': 'Ben Ode' },
    });
    expect(await app.operations.previewReply({ kind: 'forward', recordId: parent.id })).toMatchObject({
      to: '',
      cc: '',
      subject: 'Fwd: Plans',
    });
    expect(readDetail).not.toHaveBeenCalled();
    expect(providerFor).not.toHaveBeenCalled();
    expect(testDb.prepare('SELECT COUNT(*) AS n FROM email_compose_drafts').get()).toEqual({ n: 0 });
  } finally {
    await app.stop();
    testDb.close();
    await rm(testDirectory, { recursive: true, force: true });
  }
});
