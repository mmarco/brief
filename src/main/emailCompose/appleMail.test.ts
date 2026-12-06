import { describe, expect, it } from 'vitest';
import { createAppleMailComposeProvider } from './appleMail';
import type {
  ProviderDraftBinding,
  ProviderDispatchInput,
  RenderedEmail,
} from '../../shared/node/emailComposeProvider';

const binding: ProviderDraftBinding = {
  provider: 'apple-mail',
  accountId: 'a',
  generation: 1,
  storeEpoch: 'e',
  nativeAccountId: 'n',
  mailboxId: 'drafts',
  messageId: 'm1',
};
const message: RenderedEmail = {
  from: 'me@example.test',
  to: ['you@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hello',
  html: '<b>Hello</b>',
  text: 'Hello',
  semanticFingerprint: 'h1',
  files: [],
  thread: null,
};
const snapshot = {
  binding,
  revision: { provider: 'apple-mail' as const, token: 'r1', semanticFingerprint: 'h1' },
  message,
  editorState: 'closed' as const,
  mimeProof: { kind: 'verified' as const, sourceSha256: 'a'.repeat(64), attachments: [] },
};

describe('Apple Mail compose provider', () => {
  it('returns the exact dispatch RFC identity as accepted evidence without claiming Sent', async () => {
    const provider = createAppleMailComposeProvider({
      nativeFidelityVerified: true,
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async () => snapshot,
      readRetired: async () => null,
      command: async () => ({ kind: 'dispatch-accepted', rfcMessageId: '<owned@example.test>' }),
      journal: async () => {},
      readSentEvidence: async () => null,
    });
    const result = await provider.dispatch(
      {
        provider: 'apple-mail',
        accountId: 'a',
        generation: 1,
        logicalDraftId: 'logical',
        operationId: 'op',
        localRevision: 1,
        attemptId: 'attempt',
        binding,
        expectedRevision: snapshot.revision,
        messageFingerprint: 'h1',
        authorizationId: 'consumed-auth',
        message,
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ kind: 'accepted', evidence: { nativeMessageId: '<owned@example.test>' } });
    expect(result.kind === 'accepted' && result.evidence?.observedAt).toEqual(expect.any(Number));
  });
  it('never treats draft disappearance as sent confirmation', async () => {
    const provider = createAppleMailComposeProvider({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async () => null,
      readRetired: async () => null,
      command: async () => ({ kind: 'ok' }),
      journal: async () => {},
      readSentEvidence: async () => null,
    });
    const attempt = {
      provider: 'apple-mail' as const,
      accountId: 'a',
      generation: 1,
      logicalDraftId: 'logical',
      operationId: 'op',
      localRevision: 1,
      attemptId: 'attempt',
      binding,
      expectedRevision: snapshot.revision,
      messageFingerprint: 'h1',
    };
    expect(await provider.checkOutcome(attempt, new AbortController().signal)).toEqual({ kind: 'unknown' });
  });

  it('requires a fresh exact draft revision before a single dispatch', async () => {
    const commands: string[] = [];
    const provider = createAppleMailComposeProvider({
      resolveAccount: async () => ({ accountId: 'a', nativeAccountId: 'n', storeEpoch: 'e' }),
      read: async () => ({ ...snapshot, revision: { ...snapshot.revision, token: 'external' } }),
      readRetired: async () => null,
      command: async (command) => {
        commands.push(command.kind);
        return { kind: 'ok' };
      },
      journal: async () => {},
      readSentEvidence: async () => null,
    });
    const attempt: ProviderDispatchInput = {
      provider: 'apple-mail',
      accountId: 'a',
      generation: 1,
      logicalDraftId: 'logical',
      operationId: 'op',
      localRevision: 1,
      attemptId: 'attempt',
      binding,
      expectedRevision: snapshot.revision,
      messageFingerprint: 'h1',
      authorizationId: 'consumed-auth',
      message,
    };
    expect((await provider.dispatch(attempt, new AbortController().signal)).kind).toBe('conflict');
    expect(commands).toEqual([]);
  });
});
