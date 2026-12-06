import { describe, expect, it } from 'vitest';
import { createMailWriter, type NativeMailSnapshot } from './mail-writer';
import type { ProviderSaveInput, ProviderDraftBinding, RenderedEmail } from '../../shared/node/emailComposeProvider';
import { normalizeAppleMailGeneratedWrapper } from '../../shared/node/appleMailRichText';

const binding: ProviderDraftBinding = {
  provider: 'apple-mail',
  accountId: 'a',
  generation: 1,
  storeEpoch: 'e',
  nativeAccountId: 'n',
  mailboxId: 'drafts',
  messageId: 'old',
};
const message: RenderedEmail = {
  from: 'me@example.test',
  to: ['you@example.test'],
  cc: [],
  bcc: [],
  subject: 'Duplicate',
  html: '<strong>New</strong>',
  text: 'New',
  semanticFingerprint: 'new-fingerprint',
  files: [],
  thread: null,
};
const old: NativeMailSnapshot = {
  binding,
  revision: { provider: 'apple-mail', token: 'old-token', semanticFingerprint: 'old-fingerprint' },
  message: { ...message, html: '<p>Old</p>', semanticFingerprint: 'old-fingerprint' },
  editorState: 'closed',
  mimeProof: { kind: 'verified', sourceSha256: 'a'.repeat(64), attachments: [] },
};
const input: ProviderSaveInput = {
  provider: 'apple-mail',
  accountId: 'a',
  generation: 1,
  logicalDraftId: 'logical',
  operationId: 'op1',
  localRevision: 1,
  binding,
  expectedRevision: old.revision,
  message,
};

describe('Apple Mail replacement writer', () => {
  it.each([
    ['exact generated wrapper', 'match', 'saved'],
    ['changed authored nested quotation', 'changed-quote', 'conflict'],
    ['spoofed wrapper attribute', 'extra-attribute', 'conflict'],
    ['changed authored body', 'changed-body', 'conflict'],
  ] as const)(
    'compares %s against complete authored HTML while retaining raw MIME',
    async (_name, variant, expected) => {
      const authored =
        '<h1>Heading</h1><p>café 🦊 <a href="https://example.com/">named link</a></p>' +
        '<blockquote><p>Real quote</p><blockquote><p>Nested quote</p></blockquote></blockquote>' +
        '<ul><li>One</li></ul><pre><code>code</code></pre><table><tbody><tr><td>A</td></tr></tbody></table><hr>';
      let raw =
        '<html aria-label="message body"><head></head><body dir="auto" ' +
        'style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;">' +
        '<div class="Apple-Mail-URLShareUserContentTopClass"><br></div>' +
        '<div class="Apple-Mail-URLShareWrapperClass" style="position: relative !important;">' +
        '<blockquote type="cite" style="border-left-style: none; color: inherit; padding: inherit; margin: inherit;">' +
        authored +
        '</blockquote></div></body></html>';
      if (variant === 'changed-quote') raw = raw.replace('Nested quote', 'Different quote');
      if (variant === 'extra-attribute') raw = raw.replace('<body dir="auto"', '<body id="spoof" dir="auto"');
      if (variant === 'changed-body') raw = raw.replace('Heading', 'Different heading');
      const normalized = normalizeAppleMailGeneratedWrapper(raw);
      if (variant === 'match') expect(normalized).toEqual({ kind: 'normalized', html: authored });
      const richMessage: RenderedEmail = { ...message, html: authored, text: 'complete prepared text' };
      const candidate: NativeMailSnapshot = {
        ...old,
        binding: { ...binding, messageId: 'new' },
        revision: {
          provider: 'apple-mail',
          token: 'b'.repeat(64),
          semanticFingerprint: richMessage.semanticFingerprint,
        },
        message: { ...richMessage, html: raw },
        comparisonHtml: normalized.kind === 'normalized' ? normalized.html : raw,
        mimeProof: { kind: 'verified', sourceSha256: 'b'.repeat(64), attachments: [] },
      };
      const writer = createMailWriter({
        resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
        read: async () => candidate,
        readRetired: async () => null,
        command: async () => ({ kind: 'created', messageId: 'new', mailboxId: 'drafts' }),
        journal: async () => {},
      });
      const result = await writer.save(
        { ...input, binding: null, expectedRevision: null, message: richMessage },
        new AbortController().signal,
      );
      expect(result.kind).toBe(expected);
      expect(candidate.message.html).toBe(raw);
      expect(candidate.revision.token).toBe(candidate.mimeProof.sourceSha256);
    },
  );

  it('creates a new logical draft through an exact resolved account', async () => {
    const candidate: NativeMailSnapshot = {
      ...old,
      binding: { ...binding, messageId: 'new' },
      revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
      message,
    };
    const stages: string[] = [];
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async () => candidate,
      readRetired: async () => null,
      command: async () => ({ kind: 'created', messageId: 'new', mailboxId: 'drafts' }),
      journal: async (stage) => {
        stages.push(stage);
      },
    });
    const result = await writer.save({ ...input, binding: null, expectedRevision: null }, new AbortController().signal);
    expect(result.kind).toBe('saved');
    expect(stages).toEqual(['prepared', 'candidate-created', 'candidate-verified', 'committed']);
  });

  it('rejects a Drafts parent before creating a reply', async () => {
    const mutations: string[] = [];
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      resolveParent: async () => ({ mailboxId: 'drafts', mailboxRole: 'drafts' }),
      read: async () => old,
      readRetired: async () => null,
      command: async (command) => {
        mutations.push(command.kind);
        return { kind: 'ok' };
      },
      journal: async () => {},
    });
    const threaded = {
      ...input,
      message: {
        ...message,
        thread: {
          kind: 'reply' as const,
          parentRecordId: 'r',
          nativeParentId: 'parent',
          inReplyTo: '<parent>',
          references: [],
        },
      },
    };
    expect(await writer.save(threaded, new AbortController().signal)).toEqual({
      kind: 'unavailable',
      code: 'native-parent-unavailable',
    });
    expect(mutations).toEqual([]);
  });

  it('keeps both versions when predecessor changes before retirement', async () => {
    const stages: string[] = [];
    const mutations: string[] = [];
    let reads = 0;
    const candidate: NativeMailSnapshot = {
      ...old,
      binding: { ...binding, messageId: 'new' },
      revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
      message,
    };
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      readRetired: async () => null,
      read: async (target) =>
        target.messageId === 'new'
          ? candidate
          : ++reads === 1
            ? old
            : { ...old, revision: { ...old.revision, token: 'external-edit' } },
      command: async (command) => {
        mutations.push(command.kind);
        return command.kind === 'create' ? { kind: 'created', messageId: 'new', mailboxId: 'drafts' } : { kind: 'ok' };
      },
      journal: async (stage) => {
        stages.push(stage);
      },
    });
    const result = await writer.save(input, new AbortController().signal);
    expect(result.kind).toBe('conflict');
    expect(mutations).toEqual(['create']);
    expect(stages).toEqual(['prepared', 'candidate-created', 'candidate-verified']);
  });

  it('does not create a candidate when the known native composer is open', async () => {
    const mutations: string[] = [];
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      readRetired: async () => null,
      read: async () => ({ ...old, editorState: 'open' }),
      command: async (command) => {
        mutations.push(command.kind);
        return { kind: 'ok' };
      },
      journal: async () => {},
    });
    expect((await writer.save(input, new AbortController().signal)).kind).toBe('conflict');
    expect(mutations).toEqual([]);
  });

  it('restores a predecessor changed during retirement and reports conflict', async () => {
    const candidate: NativeMailSnapshot = {
      ...old,
      binding: { ...binding, messageId: 'new' },
      revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
      message,
    };
    const mutations: string[] = [];
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async (target) => (target.messageId === 'new' ? candidate : old),
      readRetired: async () => ({
        ...old,
        binding: { ...binding, mailboxId: 'trash' },
        revision: { ...old.revision, token: 'changed-in-trash' },
      }),
      command: async (command) => {
        mutations.push(command.kind);
        return command.kind === 'create'
          ? { kind: 'created', messageId: 'new', mailboxId: 'drafts' }
          : { kind: 'moved', messageId: 'old', mailboxId: command.kind === 'retire' ? 'trash' : 'drafts' };
      },
      journal: async () => {},
    });
    expect((await writer.save(input, new AbortController().signal)).kind).toBe('conflict');
    expect(mutations).toEqual(['create', 'retire', 'restore']);
  });

  it('rejects a readback whose binding does not match the created identity', async () => {
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async (target) =>
        target.messageId === 'new'
          ? {
              ...old,
              message,
              revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
            }
          : old,
      readRetired: async () => null,
      command: async () => ({ kind: 'created', messageId: 'new', mailboxId: 'drafts' }),
      journal: async () => {},
    });
    expect((await writer.save(input, new AbortController().signal)).kind).toBe('conflict');
  });

  it('rejects candidate metadata without a complete stored MIME proof', async () => {
    const candidate: NativeMailSnapshot = {
      ...old,
      binding: { ...binding, messageId: 'new' },
      revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
      message,
      mimeProof: { kind: 'verified', sourceSha256: '', attachments: [] },
    };
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async (target) => (target.messageId === 'new' ? candidate : old),
      readRetired: async () => ({ ...old, binding: { ...binding, mailboxId: 'trash' } }),
      command: async (command) =>
        command.kind === 'create' ? { kind: 'created', messageId: 'new', mailboxId: 'drafts' } : { kind: 'ok' },
      journal: async () => {},
    });
    expect((await writer.save(input, new AbortController().signal)).kind).toBe('conflict');
  });

  it.each([
    'prepared',
    'candidate-created',
    'candidate-verified',
    'predecessor-rechecked',
    'predecessor-retired',
  ] as const)('returns unknown without retry after a journal failure at %s', async (failedStage) => {
    const candidate: NativeMailSnapshot = {
      ...old,
      binding: { ...binding, messageId: 'new' },
      revision: { provider: 'apple-mail', token: 'new-token', semanticFingerprint: 'new-fingerprint' },
      message,
    };
    const commands: string[] = [];
    const writer = createMailWriter({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async (target) => (target.messageId === 'new' ? candidate : old),
      readRetired: async () => ({ ...old, binding: { ...binding, mailboxId: 'trash' } }),
      command: async (command) => {
        commands.push(command.kind);
        return command.kind === 'create'
          ? { kind: 'created', messageId: 'new', mailboxId: 'drafts' }
          : { kind: 'moved', messageId: 'old', mailboxId: 'trash' };
      },
      journal: async (stage) => {
        if (stage === failedStage) throw new Error('disk-full');
      },
    });
    const result = await writer.save(input, new AbortController().signal);
    expect(result.kind).toBe('unknown');
    expect(commands.filter((kind) => kind === 'create')).toHaveLength(failedStage === 'prepared' ? 0 : 1);
    expect(commands.filter((kind) => kind === 'retire')).toHaveLength(failedStage === 'predecessor-retired' ? 1 : 0);
  });
});
