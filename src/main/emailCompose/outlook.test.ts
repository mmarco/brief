import { describe, expect, it, vi } from 'vitest';
import type { RenderedEmail } from '../../shared/node/emailComposeProvider';
import { createOutlookComposeProvider } from './outlook';
import {
  OutlookWriteNotStartedError,
  type GraphMessage,
  type OutlookDraftWriter,
} from '../../connectors/outlook-mail/types';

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

describe('Outlook compose provider on the browser path (add-browser-session-sources 7.5)', () => {
  const withRecipients = (): GraphMessage =>
    ({ ...graph('Ready'), toRecipients: [{ emailAddress: { address: 'ana@example.test' } }] }) as GraphMessage;
  const writer = (send: OutlookDraftWriter['send']): OutlookDraftWriter => ({
    verifyAccount: async () => ({
      id: 'user',
      userPrincipalName: 'me@example.test',
      mail: 'me@example.test',
      proxyAddresses: [],
    }),
    message: async () => withRecipients(),
    attachments: async () => [],
    create: async () => {
      throw new OutlookWriteNotStartedError('reconnect-needed');
    },
    update: async () => withRecipients(),
    addFile: async () => {},
    removeAttachment: async () => {},
    discard: async () => {
      throw new OutlookWriteNotStartedError('browser-needs-update');
    },
    send,
  });
  const provider = (w: OutlookDraftWriter) =>
    createOutlookComposeProvider({
      writer: w,
      materialize: async (message) => ({ ...rendered(message.subject ?? ''), to: ['ana@example.test'] }),
      recordObserved: async () => {},
      now: () => 42,
    });
  async function dispatch(w: OutlookDraftWriter) {
    const p = provider(w);
    const found = await p.readDraft(binding, new AbortController().signal);
    if (found.kind !== 'found') throw new Error('expected draft');
    return p.dispatch(
      {
        ...operation,
        attemptId: 'attempt',
        authorizationId: 'auth',
        binding,
        expectedRevision: found.snapshot.revision,
        messageFingerprint: found.snapshot.message.semanticFingerprint,
        message: found.snapshot.message,
      },
      new AbortController().signal,
    );
  }

  it('reports a read-back that stopped before the send as not sent, and passes the attempt recipients', async () => {
    const send = vi.fn(async () => {
      throw new OutlookWriteNotStartedError('browser-recipient-mismatch');
    });
    expect(await dispatch(writer(send))).toEqual({ kind: 'not-sent', code: 'browser-recipient-mismatch' });
    expect(send).toHaveBeenCalledWith('AAMk1', { to: ['ana@example.test'], cc: [], bcc: [] });
  });

  it('reports a send that Sent Items confirmed as sent-confirmed with its evidence', async () => {
    expect(await dispatch(writer(async () => ({ sentMessageId: 'S1' })))).toEqual({
      kind: 'sent-confirmed',
      evidence: { nativeMessageId: 'S1', observedAt: 42 },
    });
  });

  it('checks the staged message in the final Outlook read while allowing a new ChangeKey', async () => {
    const current = withRecipients();
    const send = vi.fn<OutlookDraftWriter['send']>(async (_id, expected) => {
      const same = { ...current, changeKey: 'new-key' };
      expect(expected?.stillMatchesDraft?.(same, [])).toBe(true);
      expect(expected?.stillMatchesDraft?.({ ...same, subject: 'Edited elsewhere' }, [])).toBe(false);
      expect(expected?.stillMatchesDraft?.({ ...same, conversationId: 'moved' }, [])).toBe(false);
      return { sentMessageId: 'S1' };
    });
    const read = vi.fn(async () => current);
    const p = provider({ ...writer(send), create: async () => current, message: read });
    const signal = new AbortController().signal;
    const message = { ...rendered('Ready'), to: ['ana@example.test'] };
    const saved = await p.saveDraft(
      { ...operation, binding: null, expectedRevision: null, stageForAttempt: 'attempt', message },
      signal,
    );
    if (saved.kind !== 'saved') throw Error('expected staged draft');
    read.mockClear();
    await expect(
      p.dispatch(
        {
          ...operation,
          attemptId: 'attempt',
          authorizationId: 'auth',
          locallyStaged: true,
          binding,
          expectedRevision: saved.snapshot.revision,
          messageFingerprint: message.semanticFingerprint,
          message,
        },
        signal,
      ),
    ).resolves.toMatchObject({ kind: 'sent-confirmed' });
    expect(read).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it('reports a save or discard that changed nothing as unavailable, never unknown', async () => {
    const p = provider(writer(async () => 'accepted'));
    const saved = await p.saveDraft(
      { ...operation, binding: null, expectedRevision: null, message: rendered('New') },
      new AbortController().signal,
    );
    expect(saved).toEqual({ kind: 'unavailable', code: 'reconnect-needed' });
    const found = await p.readDraft(binding, new AbortController().signal);
    if (found.kind !== 'found') throw new Error('expected draft');
    const discarded = await p.discardDraft(
      { ...operation, binding, expectedRevision: found.snapshot.revision },
      new AbortController().signal,
    );
    expect(discarded).toEqual({ kind: 'unavailable', code: 'browser-needs-update' });
  });
});
