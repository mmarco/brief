import { nativeMailProbeIdentity } from './native-mail-probe-identity';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { open } from '../src/db';
import { activateAccount } from '../src/db/source/sourceRepositoryHelpers';
import { persistNativeJournal, nativeJournalForOperation } from '../src/db/email-compose/nativeJournal';
import { readEmailDraft } from '../src/db/email-compose/drafts';
import { defaultMailIndexPath } from '../src/connectors/apple-mail/path';
import { defaultEnvelopeIndexOpener } from '../src/connectors/apple-mail/envelope-index';
import { mailStoreBinding, readExactMail } from '../src/connectors/apple-mail/source-reader';
import { buildEmlxIndex, mailVersionRootFromIndexPath } from '../src/connectors/apple-mail/emlx';
import { inspectSavedMailSource } from '../src/connectors/apple-mail/mail-mime-proof';
import { createMailAutomation, executeMailChild } from '../src/connectors/apple-mail/mail-automation';
import { createEmailComposeProviders } from '../src/main/emailCompose/providers';
import { createEmailComposeRuntime } from '../src/main/emailComposeRuntime';
import { EmailMarkupService } from '../src/main/emailCompose/markup';

const attachmentOrderProbe = process.argv.includes('--attachment-order-probe');
const bodyOnlyProbe = process.argv.includes('--body-only-probe');
if (
  process.argv.slice(2).join(' ') !==
  `--draft-only --yes-real-account${attachmentOrderProbe ? ' --attachment-order-probe' : ''}${bodyOnlyProbe ? ' --body-only-probe' : ''}`
)
  throw new Error('--draft-only --yes-real-account required');
const { nativeAccountId, from } = nativeMailProbeIdentity(process.env);
const draftsMailboxId = `imap://${nativeAccountId}/Drafts`,
  trashMailboxId = `imap://${nativeAccountId}/Deleted%20Messages`;
const indexPath = defaultMailIndexPath(homedir()),
  store = mailStoreBinding(indexPath);
const directory = await realpath(await mkdtemp(join(tmpdir(), 'brief-native-compose-validation-')));
const db = open(join(directory, 'owned-profile.sqlite'));
const active = activateAccount(db, 'apple-mail', 'owned-native-validation', null, 'unavailable');
const account = {
  provider: 'apple-mail' as const,
  accountId: active.account.id,
  generation: active.connection.generation,
  address: from,
  ownAddresses: [from],
};
const native = {
  accountId: account.accountId,
  nativeAccountId,
  storeEpoch: `${store.device}:${store.inode}`,
  draftsMailboxId,
  trashMailboxId,
};
const nativeAutomation = createMailAutomation({
  execute: async (argv, input, signal) => {
    const traced = [...argv];
    let script = traced[traced.length - 1]!;
    if (attachmentOrderProbe) {
      const sequence = `outgoing.htmlContent = command.html;
    command.attachments.forEach(function(file) {
      outgoing.content.attachments.push(mail.Attachment({fileName:Path(file.path)}));
    });`;
      if (!script.includes(sequence)) throw new Error('missing-attachment-order-probe-point');
      script = script.replace(
        sequence,
        `command.attachments.forEach(function(file) {
      outgoing.content.attachments.push(mail.Attachment({fileName:Path(file.path)}));
    });
    outgoing.htmlContent = command.html;`,
      );
    }
    for (const [needle, phase] of [
      ['var before = command.kind', 'inventory'],
      ['outgoing = mail.OutgoingMessage', 'construct'],
      ['mail.outgoingMessages.push(outgoing);', 'insert'],
      ['outgoing.visible = false;', 'properties'],
      ['if (outgoing.recipients().length > 0)', 'recipients'],
      ['outgoing.htmlContent = command.html;', 'html'],
      ['command.attachments.forEach', 'attachments'],
      ['try { mail.save(outgoing); }', 'save'],
      ['var added = [], matched = [];', 'locate'],
    ]) {
      if (!script.includes(needle)) throw new Error(`missing-native-trace-point:${phase}`);
      script = script.replace(needle, `console.log('BRIEF_NATIVE_PHASE=${phase}'); ${needle}`);
    }
    traced[traced.length - 1] = script;
    return executeMailChild(traced, input, signal);
  },
  onDiagnostic: ({ exitCode, stderr }) =>
    process.stdout.write(
      JSON.stringify({
        kind: 'native-child-diagnostic',
        exitCode,
        stderr: stderr.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]').slice(-4096),
      }) + '\n',
    ),
});
const automation = {
    runMailCommand: async (...args: Parameters<typeof nativeAutomation.runMailCommand>) => {
      const started = Date.now();
      if (args[0].kind === 'create')
        process.stdout.write(
          JSON.stringify({
            kind: 'native-create-shape',
            htmlLength: args[0].html.length,
            completeDocument: args[0].html.startsWith('<html>'),
            attachmentCount: args[0].attachments.length,
            parentKind: args[0].parent?.kind ?? null,
          }) + '\n',
        );
      const result = await nativeAutomation.runMailCommand(...args);
      process.stdout.write(
        JSON.stringify({
          kind: 'native-command-proof',
          command: args[0].kind,
          result: result.kind,
          code: 'code' in result ? result.code : null,
          elapsedMs: Date.now() - started,
        }) + '\n',
      );
      return result;
    },
  },
  controller = new AbortController();
const inventory = () => {
  const envelope = defaultEnvelopeIndexOpener(indexPath);
  try {
    return (
      envelope
        .prepare(
          'SELECT m.ROWID id FROM messages m JOIN mailboxes b ON b.ROWID=m.mailbox WHERE b.url=? ORDER BY m.ROWID DESC LIMIT 513',
        )
        .all(draftsMailboxId) as { id: number }[]
    ).map((row) => row.id);
  } finally {
    envelope.close();
  }
};
const baseline = inventory(),
  marker = `BRIEF-OWNED-${randomUUID()}`;
if (baseline.length > 512) throw new Error('native-draft-count-limit');
const crosswalk = await automation.runMailCommand({ kind: 'probe-crosswalk', account: native }, controller.signal);
if (
  crosswalk.kind !== 'crosswalk' ||
  !crosswalk.emailAddresses.includes(from) ||
  JSON.stringify(crosswalk.rolePaths) !== JSON.stringify({ drafts: [['Drafts']], trash: [['Deleted Messages']] })
)
  throw new Error('native-account-crosswalk-changed');
const markup = new EmailMarkupService(resolve('out/main/email-markup-worker.js'));
let runtime: ReturnType<typeof createEmailComposeRuntime>;
const operationIds = new Set<string>();
const attachmentPath = join(directory, 'owned-attachment.txt');
await writeFile(attachmentPath, `${marker}\nOwned attachment bytes: café 🦊\n`, { mode: 0o600 });
const ports = createEmailComposeProviders({
  db: () => db,
  files: () => runtime.files,
  stagingRoot: join(directory, 'provider-files'),
  markup,
  authorize: (owner) => {
    const draft = readEmailDraft(db, owner.draftId);
    if (!draft || draft.accountId !== owner.accountId || draft.revision !== owner.revision)
      throw new Error('stale-owned-preparation');
  },
  gmailWriterFor: () => {
    throw new Error('native-only');
  },
  gmailDownload: async () => {
    throw new Error('native-only');
  },
  outlookWriterFor: () => {
    throw new Error('native-only');
  },
  outlookDownload: async () => {
    throw new Error('native-only');
  },
  recordObserved: async () => {},
  apple: {
    indexPath,
    automation,
    nativeFidelityVerified: true,
    resolveAccount: async (id, generation) =>
      id === account.accountId && generation === account.generation ? native : null,
    resolveParent: async () => null,
    readSentEvidence: async () => null,
    journal: async (stage, input, candidate, predecessor, movedBinding) =>
      persistNativeJournal(db, {
        operationId: input.operationId,
        draftId: input.logicalDraftId,
        accountId: input.accountId,
        generation: input.generation,
        localRevision: input.localRevision,
        stage,
        candidate,
        predecessor,
        movedBinding: movedBinding ?? null,
        at: Date.now(),
      }),
  },
});
runtime = createEmailComposeRuntime({
  db: () => db,
  filesRoot: join(directory, 'private-files'),
  now: Date.now,
  account: async () => account,
  resolveTarget: async () => ({ account, kind: 'new', fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' } }),
  providerFor: ports.providerFor,
  adoptProviderSnapshot: ports.adoptProviderSnapshot,
  capabilities: () => ({
    newMessage: true,
    reply: false,
    replyAll: false,
    forward: false,
    editDraft: true,
    unavailableReason: null,
  }),
  markup,
  accounts: async () => [account],
  enableMailSending: async () => ({ allowed: true }),
  pickFiles: async () => [attachmentPath],
  emit: (status) => {
    if (status.operationId) operationIds.add(status.operationId);
  },
  quitAnswer: () => {},
});
const opened = await runtime.operations.open({ kind: 'new', accountId: account.accountId });
await writeFile(
  join(directory, 'manifest.json'),
  JSON.stringify({
    kind: 'brief-owned-native-coordinator-probe',
    marker,
    composeId: opened.composeId,
    baseline,
    native,
  }),
  { mode: 0o600 },
);
process.stdout.write(
  JSON.stringify({ kind: 'prepared-owned-probe', directory, baselineCount: baseline.length }) + '\n',
);
let cleanup = false,
  saveVerified = false;
try {
  const edited = await runtime.operations.save(opened.composeId, opened.revision, {
    to: '',
    cc: '',
    bcc: '',
    subject: `Brief native coordinator probe ${marker}`,
    markdown: [
      marker,
      '',
      '# Heading',
      '',
      '**Bold**, *italic*, ~~strike~~, [link](https://example.com/path), café 🦊',
      '',
      '- One',
      '  - Nested',
      '- Two',
      '',
      '3. Three',
      '',
      '> Quoted text',
      '>',
      '> > Nested quote',
      '',
      '`inline code`',
      '',
      '```',
      'code block',
      'second line',
      '```',
      '',
      '| A | B |',
      '| --- | --- |',
      '| C | D |',
      '',
      '---',
    ].join('\n'),
  });
  let saved = await runtime.operations.flush(edited.composeId);
  saveVerified = saved.status.state === 'saved' && saved.providerSavedRevision === saved.revision;
  process.stdout.write(
    JSON.stringify({
      kind: 'native-save-result',
      state: saved.status.state,
      revision: saved.revision,
      providerSavedRevision: saved.providerSavedRevision,
    }) + '\n',
  );
  if (!saveVerified) throw new Error('native-initial-save-not-verified');
  const picked = bodyOnlyProbe
    ? { session: saved }
    : await runtime.operations.pickAttachments(saved.composeId, saved.revision);
  saved = await runtime.operations.flush(picked.session.composeId);
  const attachmentVerified =
    saved.status.state === 'saved' &&
    saved.providerSavedRevision === saved.revision &&
    saved.attachments.length === (bodyOnlyProbe ? 0 : 1);
  process.stdout.write(
    JSON.stringify({ kind: 'native-attachment-result', state: saved.status.state, verified: attachmentVerified }) +
      '\n',
  );
  if (!attachmentVerified) {
    const draft = readEmailDraft(db, saved.composeId)!;
    const candidate = [...operationIds]
      .flatMap((id) => nativeJournalForOperation(db, id))
      .filter((entry) => entry.stage === 'candidate-created')
      .at(-1)?.candidate;
    if (candidate) {
      const provider = await ports.providerFor(account, draft, controller.signal);
      const observed = await provider.readDraft(candidate, controller.signal);
      await writeFile(
        join(directory, 'attachment-diagnostic.json'),
        JSON.stringify({ observed, expected: draft.fields }),
        {
          mode: 0o600,
        },
      );
    }
    throw new Error('native-attachment-save-not-verified');
  }
  const updated = await runtime.operations.save(saved.composeId, saved.revision, {
    ...saved.fields,
    markdown: `${saved.fields.markdown}\n\nUpdated revision.`,
  });
  saved = await runtime.operations.flush(updated.composeId);
  saveVerified =
    saved.status.state === 'saved' &&
    saved.providerSavedRevision === saved.revision &&
    saved.attachments.length === (bodyOnlyProbe ? 0 : 1);
  process.stdout.write(
    JSON.stringify({
      kind: 'native-replacement-result',
      state: saved.status.state,
      revision: saved.revision,
      providerSavedRevision: saved.providerSavedRevision,
      attachmentCount: saved.attachments.length,
      verified: saveVerified,
    }) + '\n',
  );
} finally {
  await runtime.stop();
  const entries = [...operationIds].flatMap((operationId) => nativeJournalForOperation(db, operationId));
  const candidates = new Map(
    entries.flatMap((entry) =>
      [entry.candidate, entry.predecessor]
        .filter((binding) => binding && binding.mailboxId === draftsMailboxId)
        .map((binding) => [binding!.messageId, binding!] as const),
    ),
  );
  for (const binding of candidates.values()) {
    const envelope = defaultEnvelopeIndexOpener(indexPath);
    let row;
    try {
      row = readExactMail(envelope, Number(binding.messageId));
    } finally {
      envelope.close();
    }
    if (!row || row.mailboxUrl !== draftsMailboxId || row.accountKey !== nativeAccountId) continue;
    if (baseline.includes(row.rowid) || !row.subject.includes(marker)) throw new Error('cleanup-identity-not-owned');
    const root = mailVersionRootFromIndexPath(indexPath),
      files = buildEmlxIndex({ mailRoot: root, mailboxUrls: [draftsMailboxId], strictPermissions: true }),
      location = files.lookup(row.rowid);
    if (!location || location.partial) throw new Error('cleanup-source-unavailable');
    const source = await inspectSavedMailSource(root, relative(root, location.path), controller.signal);
    if (source.kind !== 'verified' || !source.body.includes(marker)) throw new Error('cleanup-source-not-owned');
    const result = await automation.runMailCommand(
      {
        kind: 'retire',
        account: native,
        operationId: randomUUID(),
        messageId: binding.messageId,
        mailboxId: draftsMailboxId,
      },
      controller.signal,
    );
    process.stdout.write(JSON.stringify({ kind: 'owned-cleanup-result', state: result.kind }) + '\n');
  }
  const baselineRestored = JSON.stringify(inventory()) === JSON.stringify(baseline);
  cleanup = baselineRestored && (saveVerified || candidates.size > 0);
  process.stdout.write(
    JSON.stringify({
      kind: 'owned-cleanup-observation',
      baselineRestored,
      cleanupVerified: cleanup,
      delayedCreateStillPossible: !saveVerified && candidates.size === 0,
    }) + '\n',
  );
  db.close();
}
if (!cleanup) throw new Error('owned-native-cleanup-pending');
if (!saveVerified) throw new Error('native-save-not-verified');
