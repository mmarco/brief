import { describe, expect, it, vi } from 'vitest';
import type { GraphMessage } from '../../connectors/outlook-mail/graph-client';
import type { RenderedEmail } from '../../shared/node/emailComposeProvider';
import { createOutlookComposeProvider } from './outlook';
import { createOutlookFixture, FIXTURE_PERSONAL } from '../../connectors/outlook-mail/test-fixtures';
import { createOutlookGraphWriter } from '../../connectors/outlook-mail/graph-writer';
import { createHash } from 'node:crypto';
import { importEmailHtml, renderEmailMarkdown } from '../../shared/node/emailMarkup';

const rendered = (subject: string): RenderedEmail => ({
  from: 'me@example.test',
  to: [],
  cc: [],
  bcc: [],
  subject,
  html: '<p>Hello</p>',
  text: 'Hello',
  semanticFingerprint: 'local-fingerprint',
  files: [],
  thread: null,
});
const graph = (subject: string, changeKey = 'ck1'): GraphMessage =>
  ({
    id: 'AAMk1',
    changeKey,
    isDraft: true,
    sentDateTime: null,
    from: { emailAddress: { address: 'me@example.test' } },
    toRecipients: [],
    ccRecipients: [],
    bccRecipients: [],
    subject,
    body: { contentType: 'html', content: '<p>Hello</p>' },
  }) as unknown as GraphMessage;
const binding = { provider: 'outlook-mail' as const, accountId: 'account', generation: 1, messageId: 'AAMk1' };
const operation = {
  provider: 'outlook-mail' as const,
  accountId: 'account',
  generation: 1,
  logicalDraftId: 'logical',
  operationId: 'operation',
  localRevision: 1,
};

describe('Outlook compose provider', () => {
  it('creates and reads back a new draft through the isolated Graph fixture', async () => {
    const fixture = createOutlookFixture();
    const writer = createOutlookGraphWriter({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: Date.now() + 600_000,
      fetchImpl: fixture.fetchImpl,
      accountAddress: FIXTURE_PERSONAL.address,
    });
    const body = renderEmailMarkdown('A formatted note for Outlook.');
    if (body.kind !== 'ok') throw new Error('test render unavailable');
    const desired: RenderedEmail = {
      ...rendered('Fixture private draft'),
      from: FIXTURE_PERSONAL.address,
      to: ['ana@example.test'],
      html: body.html,
      text: body.text,
      semanticFingerprint: body.semanticFingerprint,
    };
    const provider = createOutlookComposeProvider({
      writer,
      recordObserved: async () => {},
      materialize: async (message) => {
        const html = message.body.content;
        const imported = importEmailHtml(html);
        const restored = renderEmailMarkdown(imported.markdown);
        if (restored.kind !== 'ok') throw new Error('test import unavailable');
        const text = restored.text;
        return {
          ...desired,
          from: message.from?.emailAddress?.address ?? '',
          to: message.toRecipients.map((recipient) => recipient.emailAddress?.address ?? ''),
          cc: message.ccRecipients.map((recipient) => recipient.emailAddress?.address ?? ''),
          bcc: message.bccRecipients.map((recipient) => recipient.emailAddress?.address ?? ''),
          subject: message.subject ?? '',
          html,
          text,
          semanticFingerprint: createHash('sha256')
            .update(JSON.stringify([html, text]))
            .digest('hex'),
        };
      },
    });
    const result = await provider.saveDraft(
      {
        ...operation,
        binding: null,
        expectedRevision: null,
        message: desired,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe('saved');
    if (result.kind === 'saved') expect(result.snapshot.message.semanticFingerprint).toBe(desired.semanticFingerprint);
    expect(fixture.calls).toContain('POST /v1.0/me/messages');
  });
  it('journals the exact observed revision before changing a draft', async () => {
    const order: string[] = [];
    const current = graph('Original');
    const provider = createOutlookComposeProvider({
      writer: {
        verifyAccount: async () => ({
          id: 'user',
          userPrincipalName: 'me@example.test',
          mail: 'me@example.test',
          proxyAddresses: [],
        }),
        message: async () => current,
        attachments: async () => [],
        create: async () => {
          throw new Error('unexpected');
        },
        update: async () => {
          order.push('update');
          return current;
        },
        addFile: async () => {},
        removeAttachment: async () => {},
        discard: async () => {},
        send: async () => 'accepted',
      },
      materialize: async (message) => rendered(message.subject ?? ''),
      recordObserved: async (_operationId, snapshot) => {
        expect(snapshot?.message.subject).toBe('Original');
        order.push('journal');
      },
    });
    const first = await provider.readDraft(binding, new AbortController().signal);
    if (first.kind !== 'found') throw new Error('expected draft');
    await provider.saveDraft(
      { ...operation, binding, expectedRevision: first.snapshot.revision, message: rendered('Original') },
      new AbortController().signal,
    );
    expect(order).toEqual(['journal', 'update']);
  });
  it('does not treat a missing draft as sent evidence', async () => {
    const provider = createOutlookComposeProvider({
      writer: {
        verifyAccount: async () => ({
          id: 'user',
          userPrincipalName: 'me@example.test',
          mail: 'me@example.test',
          proxyAddresses: [],
        }),
        message: async () => null,
        attachments: async () => [],
        create: async () => {
          throw new Error('unexpected');
        },
        update: async () => {
          throw new Error('unexpected');
        },
        addFile: async () => {
          throw new Error('unexpected');
        },
        removeAttachment: async () => {
          throw new Error('unexpected');
        },
        discard: async () => {
          throw new Error('unexpected');
        },
        send: async () => {
          throw new Error('unexpected');
        },
      },
      materialize: async () => {
        throw new Error('unexpected');
      },
      recordObserved: async () => {},
    });
    expect(provider.capabilities().replyAll).toBe(true);
    const result = await provider.checkOutcome(
      {
        provider: 'outlook-mail',
        accountId: 'account',
        generation: 1,
        logicalDraftId: 'logical',
        operationId: 'op',
        localRevision: 1,
        attemptId: 'attempt',
        binding: { provider: 'outlook-mail', accountId: 'account', generation: 1, messageId: 'AAMk1' },
        expectedRevision: { provider: 'outlook-mail', token: 'ck', semanticFingerprint: 'fp' },
        messageFingerprint: 'fp',
      },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'unknown' });
  });

  it('detects an external edit before update and keeps the provider draft', async () => {
    let current = graph('Original');
    const update = vi.fn(async () => graph('Changed'));
    const writer = {
      verifyAccount: async () => ({
        id: 'user',
        userPrincipalName: 'me@example.test',
        mail: 'me@example.test',
        proxyAddresses: [],
      }),
      message: async () => current,
      attachments: async () => [],
      create: async () => {
        throw new Error('unexpected');
      },
      update,
      addFile: async () => {},
      removeAttachment: async () => {},
      discard: async () => {},
      send: async () => 'accepted' as const,
    };
    const provider = createOutlookComposeProvider({
      writer,
      materialize: async (message) => rendered(message.subject ?? ''),
      recordObserved: async () => {},
    });
    const first = await provider.readDraft(binding, new AbortController().signal);
    if (first.kind !== 'found') throw new Error('expected draft');
    current = graph('External edit', 'ck2');
    const result = await provider.saveDraft(
      {
        ...operation,
        binding,
        expectedRevision: first.snapshot.revision,
        message: rendered('Changed'),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe('conflict');
    expect(update).not.toHaveBeenCalled();
    expect(current.subject).toBe('External edit');
  });

  it('reports a changed readback after mutation as a conflict without retrying', async () => {
    let current = graph('Original');
    const update = vi.fn(async () => {
      current = graph('External edit during update', 'ck3');
      return graph('Changed', 'ck2');
    });
    const provider = createOutlookComposeProvider({
      writer: {
        verifyAccount: async () => ({
          id: 'user',
          userPrincipalName: 'me@example.test',
          mail: 'me@example.test',
          proxyAddresses: [],
        }),
        message: async () => current,
        attachments: async () => [],
        create: async () => {
          throw new Error('unexpected');
        },
        update,
        addFile: async () => {},
        removeAttachment: async () => {},
        discard: async () => {},
        send: async () => 'accepted',
      },
      materialize: async (message) => rendered(message.subject ?? ''),
      recordObserved: async () => {},
    });
    const first = await provider.readDraft(binding, new AbortController().signal);
    if (first.kind !== 'found') throw new Error('expected draft');
    const result = await provider.saveDraft(
      {
        ...operation,
        binding,
        expectedRevision: first.snapshot.revision,
        message: rendered('Changed'),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe('conflict');
    expect(update).toHaveBeenCalledTimes(1);
    expect(current.subject).toBe('External edit during update');
  });

  it('records the accepted unobserved check-to-mutation race in its test boundary', async () => {
    let current = graph('Original');
    const update = vi.fn(async () => {
      // A native edit after the adapter's preflight is overwritten by Graph's unconditional PATCH.
      current = graph('Unobserved native edit', 'ck2');
      current = graph('Changed', 'ck3');
      return current;
    });
    const provider = createOutlookComposeProvider({
      writer: {
        verifyAccount: async () => ({
          id: 'user',
          userPrincipalName: 'me@example.test',
          mail: 'me@example.test',
          proxyAddresses: [],
        }),
        message: async () => current,
        attachments: async () => [],
        create: async () => {
          throw new Error('unexpected');
        },
        update,
        addFile: async () => {},
        removeAttachment: async () => {},
        discard: async () => {},
        send: async () => 'accepted',
      },
      materialize: async (message) => rendered(message.subject ?? ''),
      recordObserved: async () => {},
    });
    const first = await provider.readDraft(binding, new AbortController().signal);
    if (first.kind !== 'found') throw new Error('expected draft');
    const result = await provider.saveDraft(
      {
        ...operation,
        binding,
        expectedRevision: first.snapshot.revision,
        message: rendered('Changed'),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe('saved');
    expect(update).toHaveBeenCalledTimes(1);
    expect(current.subject).toBe('Changed');
  });
});
