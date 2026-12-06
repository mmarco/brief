import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { activateAccount } from '../db/source/sourceRepositoryHelpers';
import { createEmailDraft } from '../db/email-compose/drafts';
import { renderEmailMarkdown, importEmailHtml } from '../shared/node/emailMarkup';
import type { MailAutomationCommand } from '../connectors/apple-mail/mail-automation';
import { createEmailComposeBindings } from './emailComposeBindings';
import { createDevFixtures } from './devFixtures';
import { installDevFixtures } from './devFixturePort';
import type { ProviderAttemptRef } from '../shared/node/emailComposeProvider';

const google = vi.hoisted(() => ({
  granted: vi.fn(() => new Set(['gmail'])),
  writer: vi.fn(() => {
    throw new Error('unexpected-writer');
  }),
}));
vi.mock('./sources/google/group', () => ({
  googleConnection: () => ({ granted: google.granted }),
  buildGmailWriter: google.writer,
}));
vi.mock('./sources/microsoft/connection', () => ({
  microsoftConnection: () => ({}),
  outlookMailFixtureMode: () => null,
}));
const native = vi.hoisted(() => ({
  run: vi.fn(async () => ({ kind: 'ok' as const })),
  resolve: vi.fn(async () => null as { accountId: string; nativeAccountId: string; storeEpoch: string } | null),
  contexts: [] as Array<{
    automation: { runMailCommand: (command: MailAutomationCommand, signal: AbortSignal) => Promise<unknown> };
  }>,
}));
vi.mock('../connectors/apple-mail/mail-automation', () => ({
  createMailAutomation: () => ({ runMailCommand: native.run }),
}));
vi.mock('./emailCompose/appleMailContext', () => ({
  createAppleMailContext: (deps: (typeof native.contexts)[number]) => {
    native.contexts.push(deps);
    return { resolveAccount: native.resolve };
  },
}));
const sentEvidence = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../db/email-compose/sentEvidence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/email-compose/sentEvidence')>();
  sentEvidence.read.mockImplementation(actual.acquiredGmailSentEvidence);
  return { ...actual, acquiredGmailSentEvidence: sentEvidence.read };
});
let db: ReturnType<typeof open>;
const profiles: string[] = [];
beforeEach(() => {
  db = open(':memory:');
  native.run.mockClear();
  native.resolve.mockReset();
  native.contexts.length = 0;
});
afterEach(() => {
  installDevFixtures(null);
  db.close();
  vi.unstubAllEnvs();
  for (const path of profiles.splice(0)) rmSync(path, { recursive: true, force: true });
});

const qaNativeAccountId = '22222222-AAAA-4BBB-8CCC-222222222222';
const qaFrom = 'qa-sender@example.com';
function qaProfile(): string {
  const profileRoot = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-native-mail-compose-qa-')));
  profiles.push(profileRoot);
  const path = join(profileRoot, 'native-compose-qa.json');
  writeFileSync(
    path,
    JSON.stringify({
      kind: 'brief-owned-native-mail-compose-qa',
      profileRoot,
      nativeAccountId: qaNativeAccountId,
      from: qaFrom,
      sendTo: 'qa-recipient@example.invalid',
    }),
    { mode: 0o600 },
  );
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST', path);
  vi.stubEnv('BRIEF_APPLE_MAIL_QA_RECIPIENT', 'qa-recipient@example.invalid');
  vi.stubEnv('BRIEF_APPLE_MAIL_INDEX_PATH', join(profileRoot, 'Envelope Index'));
  return profileRoot;
}
function appleDraft(nativeAccountId = qaNativeAccountId, address = qaFrom) {
  const active = activateAccount(db, 'apple-mail', `key-${nativeAccountId}`, null, 'unavailable');
  db.prepare(
    "INSERT OR IGNORE INTO apple_mail_stores(epoch,path,device,inode) VALUES('epoch','/unused','1','1')",
  ).run();
  db.prepare("INSERT INTO apple_mail_accounts(account_id,epoch,authority,own_address) VALUES(?,'epoch',?,?)").run(
    active.account.id,
    nativeAccountId,
    address,
  );
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'apple-mail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'qa-recipient@example.invalid', cc: '', bcc: '', subject: 'QA', markdown: 'QA' },
    now: 1,
  });
  return draft;
}
function bindingsFor(profileRoot: string) {
  return createEmailComposeBindings({
    platform: 'darwin',
    db: () => db,
    profileRoot,
    markup: {
      import: async (html) => importEmailHtml(html),
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
    },
    outlookWrite: { ensureMailWrite: async () => ({ allowed: false }), mailWriteStatus: () => 'not-enabled' },
    googleConsent: async () => ({ allowed: false }),
    changed: () => {},
  });
}
it('requires the separate Gmail write grant before entering a provider mutation', async () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'gmail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Hello', markdown: 'Hello' },
    now: 1,
  });
  const bindings = createEmailComposeBindings({
    db: () => db,
    profileRoot: '/unused',
    markup: {
      import: async (html) => importEmailHtml(html),
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
    },
    outlookWrite: { ensureMailWrite: async () => ({ allowed: false }), mailWriteStatus: () => 'not-enabled' },
    googleConsent: async () => ({ allowed: false }),
    changed: () => {},
  });
  const ports = bindings.providers({
    stageComposeFiles: vi.fn(),
    resolveComposeFiles: vi.fn(),
    releaseComposeFiles: vi.fn(),
  });
  const port = await ports.providerFor(draft, draft, new AbortController().signal);
  const result = await port.saveDraft(
    {
      ...draft,
      logicalDraftId: draft.id,
      operationId: 'op',
      localRevision: draft.revision,
      binding: null,
      expectedRevision: null,
      message: {
        from: 'me@example.test',
        to: ['ana@example.test'],
        cc: [],
        bcc: [],
        subject: 'Hello',
        html: '<p>Hello</p>',
        text: 'Hello',
        semanticFingerprint: 'hash',
        files: [],
        thread: null,
      },
    },
    new AbortController().signal,
  );
  expect(result).toMatchObject({ kind: 'unavailable', code: 'permission-missing' });
  expect(google.writer).not.toHaveBeenCalled();
});

it.runIf(process.platform === 'darwin')(
  'keeps native Apple compose unavailable before QA readiness and for every other account or From',
  async () => {
    const profileRoot = qaProfile();
    const draft = appleDraft();
    const bindings = bindingsFor(profileRoot);
    expect(bindings.capabilities(draft).newMessage).toBe(false);
    await bindings.ready();
    expect(bindings.capabilities(draft).newMessage).toBe(true);
    db.prepare('UPDATE apple_mail_accounts SET own_address=? WHERE account_id=?').run(
      'other@example.com',
      draft.accountId,
    );
    expect(bindings.capabilities(draft).newMessage).toBe(false);
    db.prepare('UPDATE apple_mail_accounts SET own_address=?, authority=? WHERE account_id=?').run(
      qaFrom,
      'another-native-account',
      draft.accountId,
    );
    expect(bindings.capabilities(draft).newMessage).toBe(false);
  },
);

it.runIf(process.platform === 'darwin')(
  'checks resolved native identity and dispatch envelope before reaching Mail automation',
  async () => {
    const profileRoot = qaProfile();
    const draft = appleDraft();
    const bindings = bindingsFor(profileRoot);
    await bindings.ready();
    const files = { stageComposeFiles: vi.fn(), resolveComposeFiles: vi.fn(), releaseComposeFiles: vi.fn() };
    native.resolve.mockResolvedValueOnce({
      accountId: draft.accountId,
      nativeAccountId: 'another-native-account',
      storeEpoch: 'epoch',
    });
    await expect(bindings.providers(files).providerFor(draft, draft, new AbortController().signal)).rejects.toThrow(
      'email-compose-native-account-unavailable',
    );
    expect(native.run).not.toHaveBeenCalled();

    native.resolve.mockResolvedValue({
      accountId: draft.accountId,
      nativeAccountId: qaNativeAccountId,
      storeEpoch: 'epoch',
    });
    await bindings.providers(files).providerFor(draft, draft, new AbortController().signal);
    const guarded = native.contexts.at(-1)!.automation;
    const dispatch: Extract<MailAutomationCommand, { kind: 'dispatch' }> = {
      kind: 'dispatch',
      account: { accountId: draft.accountId, nativeAccountId: qaNativeAccountId, storeEpoch: 'epoch' },
      operationId: 'op',
      messageId: '42',
      mailboxId: 'mailbox',
      expected: { from: qaFrom, to: ['qa-recipient@example.invalid'], cc: [], bcc: [], subject: 'QA' },
    };
    const signal = new AbortController().signal;
    await expect(
      guarded.runMailCommand({ ...dispatch, expected: { ...dispatch.expected, cc: ['other@example.com'] } }, signal),
    ).resolves.toMatchObject({ kind: 'unavailable' });
    expect(native.run).not.toHaveBeenCalled();
    await guarded.runMailCommand(dispatch, signal);
    expect(native.run).toHaveBeenCalledOnce();
  },
);

it.runIf(process.platform === 'win32')(
  'keeps native Apple compose unavailable after QA manifest readiness on Windows',
  async () => {
    const bindings = bindingsFor(qaProfile()),
      draft = appleDraft();
    await bindings.ready();
    expect(bindings.capabilities(draft).newMessage).toBe(false);
    const files = { stageComposeFiles: vi.fn(), resolveComposeFiles: vi.fn(), releaseComposeFiles: vi.fn() };
    await expect(bindings.providers(files).providerFor(draft, draft, new AbortController().signal)).rejects.toThrow(
      'email-compose-native-account-unavailable',
    );
    expect(native.run).not.toHaveBeenCalled();
  },
);

// Value: protects=BRIEF_GMAIL_FIXTURE_COMPOSE=check-fail fails the Sent-evidence read of Check again, so the outcome
// stays unknown even when acquisition holds the Sent message; fails_when=the knob is ignored, the read is still trusted,
// or it applies while the fixture is off; why_new=complete-uat-ws08-compose-sending 1.1 fix round 1 (D8); seam=none
it('check-fail makes Check again read fail and the outcome stays unknown', async () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'gmail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Hello', markdown: 'Hello' },
    now: 1,
  });
  const fence = { provider: 'gmail' as const, accountId: draft.accountId, generation: draft.generation };
  const attempt: ProviderAttemptRef = {
    ...fence,
    logicalDraftId: draft.id,
    operationId: 'op',
    localRevision: draft.revision,
    attemptId: 'attempt-1',
    binding: { ...fence, draftId: 'r000001', messageId: 'fxd000001' },
    expectedRevision: { provider: 'gmail', token: 'fxd000001', semanticFingerprint: 'hash' },
    messageFingerprint: 'hash',
  };
  const port = await bindingsFor('/unused')
    .providers({ stageComposeFiles: vi.fn(), resolveComposeFiles: vi.fn(), releaseComposeFiles: vi.fn() })
    .providerFor(draft, draft, new AbortController().signal);
  const check = () => port.checkOutcome(attempt, new AbortController().signal);
  // Acquisition holds the Sent message: Check again confirms it.
  const evidence = { nativeMessageId: 'fxs000001', observedAt: 5 };
  sentEvidence.read.mockReturnValue(evidence);
  expect(await check()).toEqual({ kind: 'sent-confirmed', evidence });
  // A stray knob without the Gmail fixture changes nothing.
  installDevFixtures(createDevFixtures({ BRIEF_GMAIL_FIXTURE_COMPOSE: 'check-fail' }));
  expect(await check()).toEqual({ kind: 'sent-confirmed', evidence });
  // check-fail: the same evidence is never read, and the outcome stays unknown.
  installDevFixtures(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: 'check-fail' }));
  sentEvidence.read.mockClear();
  expect(await check()).toEqual({ kind: 'unknown' });
  expect(sentEvidence.read).not.toHaveBeenCalled();
});
