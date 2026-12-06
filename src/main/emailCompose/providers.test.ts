import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db';
import type { PrivateEmailDraft } from '../../db/email-compose/types';
import type { HeldEmailTarget } from '../../db/email-compose/targets';
import type { RenderedEmail } from '../../shared/node/emailComposeProvider';
import type { GmailDraft, GogGmailWriter } from '../../connectors/gmail/gog-writer';
import type { OutlookDraftWriter } from '../../connectors/outlook-mail/graph-writer';
import { createEmailComposeProviders, proveProviderThread } from './providers';
import type { EmailMarkupService } from './markup';
import { importEmailHtml } from '../../shared/node/markdown';
import { renderEmailMarkdown } from '../../shared/node/emailMarkup';
import * as revisions from '../../db/email-compose/revisions';

const draft = (provider: PrivateEmailDraft['provider']): PrivateEmailDraft => ({
  id: 'logical',
  accountId: 'account',
  generation: 3,
  provider,
  kind: 'draft',
  parentRecordId: null,
  revision: 2,
  fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
  state: 'active',
  providerSavedRevision: null,
  providerRevisionId: null,
  createdAt: 1,
  updatedAt: 1,
});
const deps = (outlookHtml = '<p>Actual Outlook</p>') => {
  const recordObserved = vi.fn(async () => {});
  const ports = createEmailComposeProviders({
    db: () => ({}) as Db,
    files: () => ({ stageComposeFiles: async () => [], resolveComposeFiles: async () => [] }),
    stagingRoot: '/tmp/brief-provider-factory-test',
    authorize: () => {},
    markup: {
      import: async (html: string) => importEmailHtml(html),
      render: async (_id: string, _revision: number, markdown: string) => renderEmailMarkdown(markdown),
    } as Pick<EmailMarkupService, 'import' | 'render'>,
    gmailWriterFor: async () =>
      ({
        getDraft: async () =>
          ({
            draftId: 'g-draft',
            messageId: 'g-message',
            threadId: 'g-thread',
            from: 'me@example.test',
            to: ['you@example.test'],
            cc: [],
            bcc: [],
            subject: 'Externally changed',
            bodyText: 'Actual text',
            bodyHtml: '<p>Actual text</p>',
            bodyHtmlOnly: false,
            attachments: [],
            inReplyTo: ' <parent@example.test> ',
            references: ['<parent@example.test>'],
            messageIdHeader: null,
          }) as GmailDraft,
      }) as unknown as GogGmailWriter,
    gmailDownload: async () => {
      throw new Error('unexpected download');
    },
    outlookWriterFor: async () =>
      ({
        message: async () => ({
          id: 'o-message',
          isDraft: true,
          changeKey: 'new-key',
          sentDateTime: null,
          from: { emailAddress: { address: 'me@example.test' } },
          toRecipients: [],
          ccRecipients: [],
          bccRecipients: [],
          subject: 'Actual Outlook',
          body: { contentType: 'html', content: outlookHtml },
        }),
        attachments: async () => [],
      }) as unknown as OutlookDraftWriter,
    outlookDownload: async () => {
      throw new Error('unexpected download');
    },
    recordObserved,
    apple: {
      indexPath: '/nonexistent/Envelope Index',
      resolveAccount: async () => null,
      resolveParent: async () => null,
      journal: async () => {},
      readSentEvidence: async () => null,
      automation: {
        runMailCommand: async () => {
          throw new Error('unexpected native call');
        },
      },
    },
  });
  return { ports, recordObserved };
};

describe('concrete email compose provider factory', () => {
  it('verifies the committed table body before saving newer placeholder edits', async () => {
    const rendered = renderEmailMarkdown('> [Image omitted: Logo]\n>\n> | A | B |\n> | --- | --- |\n> | One | Two |');
    if (rendered.kind !== 'ok') throw Error('fixture render failed');
    const privateDraft = draft('outlook-mail');
    privateDraft.fields.markdown = 'Newer edited reply';
    privateDraft.providerRevisionId = 'committed';
    const binding = { provider: 'outlook-mail' as const, accountId: 'account', generation: 3, messageId: 'o-message' };
    const committed = vi.spyOn(revisions, 'readEmailRevision').mockReturnValue({
      id: 'committed',
      draftId: privateDraft.id,
      operationId: 'save',
      localRevision: 1,
      stage: 'committed',
      predecessor: null,
      createdAt: 1,
      updatedAt: 1,
      snapshot: {
        binding,
        revision: { provider: 'outlook-mail', token: 'saved', semanticFingerprint: rendered.semanticFingerprint },
        message: {
          ...rendered,
          from: 'me@example.test',
          to: [],
          cc: [],
          bcc: [],
          subject: 'Actual Outlook',
          files: [],
          thread: null,
        },
      },
    });
    try {
      const { ports } = deps(rendered.html);
      const provider = await ports.providerFor(binding, privateDraft, new AbortController().signal);
      const result = await provider.readDraft(binding, new AbortController().signal);
      expect(result.kind).toBe('found');
      if (result.kind !== 'found') throw Error('fixture read failed');
      expect(result.snapshot.message.text).toBe(rendered.text);
      expect(result.snapshot.message.semanticFingerprint).toBe(rendered.semanticFingerprint);
    } finally {
      committed.mockRestore();
    }
  });
  it('retains quoted table text only when Outlook HTML exactly matches the rendered draft', async () => {
    const privateDraft = draft('outlook-mail');
    privateDraft.fields.markdown = 'Reply\n\n> [Image omitted: Logo]\n>\n> | A | B |\n> | --- | --- |\n> | One | Two |';
    const rendered = renderEmailMarkdown(privateDraft.fields.markdown);
    expect(rendered.kind).toBe('ok');
    if (rendered.kind !== 'ok') throw Error('fixture render failed');
    const binding = { provider: 'outlook-mail' as const, accountId: 'account', generation: 3, messageId: 'o-message' };
    for (const changed of [false, true]) {
      const { ports } = deps(rendered.html + (changed ? '<p>External change</p>' : ''));
      const provider = await ports.providerFor(binding, privateDraft, new AbortController().signal);
      const result = await provider.readDraft(binding, new AbortController().signal);
      expect(result.kind).toBe('found');
      if (result.kind !== 'found') throw Error('fixture read failed');
      if (changed) {
        expect(result.snapshot.message.text).toContain('External change');
        expect(result.snapshot.message.semanticFingerprint).not.toBe(rendered.semanticFingerprint);
      } else {
        expect(result.snapshot.message.text).toBe(rendered.text);
        expect(result.snapshot.message.semanticFingerprint).toBe(rendered.semanticFingerprint);
      }
    }
  });
  it('proves a Gmail forward in its new thread only from the exact native-command draft origin', () => {
    const privateDraft = { ...draft('gmail'), kind: 'forward' as const, parentRecordId: 'record-parent' };
    const parent = {
      recordId: 'record-parent',
      accountId: 'account',
      provider: 'gmail',
      generation: 3,
      isDraft: false,
      payload: { source: 'gmail', messageId: 'native-parent', threadId: 'original-thread' },
    } as HeldEmailTarget;
    const expected: NonNullable<RenderedEmail['thread']> = {
      kind: 'forward',
      parentRecordId: 'record-parent',
      nativeParentId: 'native-parent',
      inReplyTo: null,
      references: [],
    };
    const evidence = {
      provider: 'gmail' as const,
      draftId: 'native-forward',
      threadId: 'new-forward-thread',
      inReplyTo: null,
      references: [],
      forwardOrigin: { draftId: 'native-forward', threadId: 'new-forward-thread', nativeParentId: 'native-parent' },
    };
    expect(proveProviderThread(privateDraft, expected, parent, evidence)).toEqual(expected);
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        ...evidence,
        threadId: 'original-thread',
        forwardOrigin: undefined,
      }),
    ).toBeNull();
    for (const changed of [
      { ...evidence, forwardOrigin: undefined },
      { ...evidence, draftId: 'unrelated-draft' },
      { ...evidence, threadId: 'unrelated-thread' },
      { ...evidence, forwardOrigin: { ...evidence.forwardOrigin, nativeParentId: 'different-parent' } },
    ])
      expect(proveProviderThread(privateDraft, expected, parent, changed)).toBeNull();
    for (const changed of [
      { ...parent, accountId: 'other' },
      { ...parent, generation: 4 },
      { ...parent, isDraft: true },
    ])
      expect(proveProviderThread(privateDraft, expected, changed, evidence)).toBeNull();
  });
  it('retains a reply parent only when actual provider headers prove the exact held parent', () => {
    const privateDraft = { ...draft('gmail'), kind: 'reply' as const, parentRecordId: 'record-parent' };
    const parent = {
      recordId: 'record-parent',
      accountId: 'account',
      provider: 'gmail',
      generation: 3,
      isDraft: false,
      payload: { source: 'gmail', messageId: 'native-parent', threadId: 'thread-parent' },
    } as HeldEmailTarget;
    const expected: NonNullable<RenderedEmail['thread']> = {
      kind: 'reply',
      parentRecordId: 'record-parent',
      nativeParentId: 'native-parent',
      inReplyTo: '<parent@example.test>',
      references: ['<root@example.test>'],
    };
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        provider: 'gmail',
        threadId: 'thread-parent',
        inReplyTo: '<parent@example.test>',
        references: ['<root@example.test>', '<parent@example.test>'],
      }),
    ).toEqual(expected);
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        provider: 'gmail',
        threadId: 'thread-parent',
        inReplyTo: '<other@example.test>',
        references: ['<root@example.test>'],
      }),
    ).toBeNull();
    expect(
      proveProviderThread(
        privateDraft,
        expected,
        { ...parent, isDraft: true },
        {
          provider: 'gmail',
          threadId: 'thread-parent',
          inReplyTo: '<parent@example.test>',
          references: ['<root@example.test>', '<parent@example.test>'],
        },
      ),
    ).toBeNull();
  });
  it('uses native command journal proof for a forward without inventing RFC reply headers', () => {
    const privateDraft = { ...draft('apple-mail'), kind: 'forward' as const, parentRecordId: 'record-parent' };
    const parent = {
      recordId: 'record-parent',
      accountId: 'account',
      provider: 'apple-mail',
      generation: 3,
      isDraft: false,
      payload: { source: 'apple-mail', messageId: '921', threadId: null },
    } as HeldEmailTarget;
    const expected: NonNullable<RenderedEmail['thread']> = {
      kind: 'forward',
      parentRecordId: 'record-parent',
      nativeParentId: '921',
      inReplyTo: '<parent@example.test>',
      references: [],
    };
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        provider: 'apple-mail',
        headers: [],
        nativeForwardCommand: true,
      }),
    ).toEqual(expected);
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        provider: 'apple-mail',
        headers: [],
        nativeForwardCommand: false,
      }),
    ).toBeNull();
  });
  it('requires exact stored reply headers and refuses account, generation, or parent drift', () => {
    const privateDraft = { ...draft('apple-mail'), kind: 'reply-all' as const, parentRecordId: 'record-parent' };
    const parent = {
      recordId: 'record-parent',
      accountId: 'account',
      provider: 'apple-mail',
      generation: 3,
      isDraft: false,
      payload: { source: 'apple-mail', messageId: '921', threadId: null },
    } as HeldEmailTarget;
    const expected: NonNullable<RenderedEmail['thread']> = {
      kind: 'reply-all',
      parentRecordId: 'record-parent',
      nativeParentId: '921',
      inReplyTo: '<parent@example.test>',
      references: ['<root@example.test>'],
    };
    const evidence = {
      provider: 'apple-mail' as const,
      nativeForwardCommand: false,
      headers: [
        { name: 'In-Reply-To', value: '<parent@example.test>' },
        { name: 'References', value: '<root@example.test> <parent@example.test>' },
      ],
    };
    expect(proveProviderThread(privateDraft, expected, parent, evidence)).toEqual(expected);
    expect(proveProviderThread(privateDraft, expected, { ...parent, generation: 4 }, evidence)).toBeNull();
    expect(proveProviderThread(privateDraft, expected, { ...parent, accountId: 'other' }, evidence)).toBeNull();
    expect(
      proveProviderThread(privateDraft, expected, parent, {
        ...evidence,
        headers: [{ name: 'In-Reply-To', value: '<parent@example.test>' }],
      }),
    ).toBeNull();
    expect(proveProviderThread(privateDraft, { ...expected, nativeParentId: '922' }, parent, evidence)).toBeNull();
  });
  it('requires Outlook conversation and original RFC parent proof', () => {
    const privateDraft = { ...draft('outlook-mail'), kind: 'reply' as const, parentRecordId: 'record-parent' };
    const parent = {
      recordId: 'record-parent',
      accountId: 'account',
      provider: 'outlook-mail',
      generation: 3,
      isDraft: false,
      payload: { source: 'outlook-mail', messageId: 'native-parent', threadId: 'conversation' },
    } as HeldEmailTarget;
    const expected: NonNullable<RenderedEmail['thread']> = {
      kind: 'reply',
      parentRecordId: 'record-parent',
      nativeParentId: 'native-parent',
      inReplyTo: '<parent@example.test>',
      references: [],
    };
    const evidence = {
      provider: 'outlook-mail' as const,
      conversationId: 'conversation',
      headers: [
        { name: 'In-Reply-To', value: '<parent@example.test>' },
        { name: 'References', value: '<parent@example.test>' },
      ],
    };
    expect(proveProviderThread(privateDraft, expected, parent, evidence)).toEqual(expected);
    expect(proveProviderThread(privateDraft, expected, parent, { ...evidence, conversationId: 'other' })).toBeNull();
    expect(proveProviderThread(privateDraft, expected, parent, { ...evidence, headers: [] })).toBeNull();
  });
  it('reads an actual changed Gmail draft without substituting private prepared content', async () => {
    const { ports } = deps();
    const privateDraft = draft('gmail');
    const provider = await ports.providerFor(privateDraft, privateDraft, new AbortController().signal);
    const result = await provider.readDraft(
      { provider: 'gmail', accountId: 'account', generation: 3, draftId: 'g-draft', messageId: 'old-id' },
      new AbortController().signal,
    );
    expect(result.kind).toBe('found');
    if (result.kind !== 'found') return;
    expect(result.snapshot.binding).toMatchObject({ messageId: 'g-message' });
    expect(result.snapshot.message).toMatchObject({
      subject: 'Externally changed',
      html: '<p>Actual text</p>',
      text: 'Actual text',
    });
  });

  it('carries a read-back draft In-Reply-To as observation only, never as threading', async () => {
    const { ports } = deps();
    const privateDraft = draft('gmail');
    const provider = await ports.providerFor(privateDraft, privateDraft, new AbortController().signal);
    const result = await provider.readDraft(
      { provider: 'gmail', accountId: 'account', generation: 3, draftId: 'g-draft', messageId: 'old-id' },
      new AbortController().signal,
    );
    if (result.kind !== 'found') throw new Error(result.kind);
    expect(result.snapshot.message).toMatchObject({ inReplyTo: '<parent@example.test>', thread: null });
  });

  it('reads actual Outlook body and rejects a mismatched logical draft fence', async () => {
    const { ports } = deps();
    const privateDraft = draft('outlook-mail');
    const provider = await ports.providerFor(privateDraft, privateDraft, new AbortController().signal);
    const result = await provider.readDraft(
      { provider: 'outlook-mail', accountId: 'account', generation: 3, messageId: 'o-message' },
      new AbortController().signal,
    );
    expect(result.kind).toBe('found');
    if (result.kind === 'found')
      expect(result.snapshot.message).toMatchObject({ subject: 'Actual Outlook', text: 'Actual Outlook' });
    await expect(
      ports.providerFor({ ...privateDraft, accountId: 'other' }, privateDraft, new AbortController().signal),
    ).rejects.toThrow('email-compose-draft-fence');
  });
});
