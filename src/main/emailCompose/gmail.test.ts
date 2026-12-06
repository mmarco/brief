import { describe, expect, it, vi } from 'vitest';
import { GogGmailWriter, type GmailDraft, type GmailSentMessageRead } from '../../connectors/gmail/gog-writer';
import type { GogSpawnFn } from '../../connectors/gmail/gog-process';
import {
  createGmailFixture,
  fixtureTokens,
  type GmailFixtureComposeOutcome,
  type GmailFixtureOptions,
} from '../../connectors/gmail/test-fixtures';
import type { ProviderAttemptRef, ProviderEvidence, RenderedEmail } from '../../shared/node/emailComposeProvider';
import { createGmailComposeProvider } from './gmail';

const owner = { provider: 'gmail' as const, accountId: 'gmail:fixture', generation: 1 };
const message = (subject: string): RenderedEmail => ({
  from: 'fixture-user@gmail.com',
  to: [],
  cc: [],
  bcc: [],
  subject,
  html: `<p><strong>${subject}</strong></p>`,
  text: subject,
  semanticFingerprint: subject,
  files: [],
  thread: null,
});
const materialize = async (draft: GmailDraft): Promise<RenderedEmail> => ({
  from: draft.from,
  to: draft.to,
  cc: draft.cc,
  bcc: draft.bcc,
  subject: draft.subject,
  html: draft.bodyHtml,
  text: draft.bodyText,
  semanticFingerprint: draft.bodyHtml,
  files: [],
  thread: null,
});

function harness(
  lostResponse?: 'create' | 'send',
  readSentEvidence: () => ProviderEvidence | null = () => null,
  fixture: GmailFixtureOptions = {},
  direct: { acceptedSentMessageId?: () => string | null; now?: () => number } = {},
) {
  const fx = createGmailFixture(fixture);
  let injectAfterUpdate = false;
  let writer: GogGmailWriter;
  const spawnFn: GogSpawnFn = async (args, env, signal, stdin) => {
    const result = await fx.spawnFn(args, env, signal, stdin);
    if (injectAfterUpdate && args[2] === 'update') {
      injectAfterUpdate = false;
      await writer.updateDraft(args[3] ?? '', {
        to: [],
        cc: [],
        bcc: [],
        subject: 'Changed during update',
        body: 'Changed during update',
        html: '<p>Changed during update</p>',
        text: 'Changed during update',
      });
    }
    return args[2] === lostResponse
      ? { code: 1, stdout: '', stderr: 'connection lost after provider mutation' }
      : result;
  };
  writer = new GogGmailWriter({
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: fixtureTokens(),
    binaryPath: '/fixture/gog',
    gogHome: '/fixture/home',
    spawnFn,
  });
  const observed: string[] = [];
  const provider = createGmailComposeProvider({
    writerFor: () => writer,
    materialize,
    recordObserved: async (snapshot) => {
      observed.push(snapshot.revision.token);
    },
    readSentEvidence: async () => readSentEvidence(),
    acceptedSentMessageId: async () => direct.acceptedSentMessageId?.() ?? null,
    ...(direct.now ? { now: direct.now } : {}),
  });
  const save = (
    subject: string,
    binding: Parameters<typeof provider.saveDraft>[0]['binding'] = null,
    expectedRevision: Parameters<typeof provider.saveDraft>[0]['expectedRevision'] = null,
  ) =>
    provider.saveDraft(
      {
        ...owner,
        logicalDraftId: 'logical-1',
        operationId: `save-${subject}`,
        localRevision: 1,
        binding,
        expectedRevision,
        message: message(subject),
      },
      new AbortController().signal,
    );
  return {
    fx,
    writer,
    provider,
    observed,
    save,
    injectAfterNextUpdate: () => {
      injectAfterUpdate = true;
    },
  };
}

describe('Gmail formatted compose provider', () => {
  it('saves a recipient-free formatted draft and verifies the provider read-back', async () => {
    const h = harness();
    const saved = await h.save('First');
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') return;
    expect(saved.snapshot.message.html).toBe('<p><strong>First</strong></p>');
    expect(saved.snapshot.message.to).toEqual([]);
    expect(saved.snapshot.binding.provider).toBe('gmail');
  });

  it('stops an update on a changed message revision before mutation', async () => {
    const h = harness();
    const first = await h.save('First');
    expect(first.kind).toBe('saved');
    if (first.kind !== 'saved' || first.snapshot.binding.provider !== 'gmail') return;
    await h.writer.updateDraft(first.snapshot.binding.draftId, {
      to: [],
      cc: [],
      bcc: [],
      subject: 'External',
      body: 'External',
      html: '<p>External</p>',
      text: 'External',
    });
    const result = await h.save('Second', first.snapshot.binding, first.snapshot.revision);
    expect(result.kind).toBe('conflict');
    if (result.kind === 'conflict' && result.current) expect(h.observed).toContain(result.current.revision.token);
    const current = await h.writer.getDraft(first.snapshot.binding.draftId);
    expect(current).not.toBe('gone');
    if (current !== 'gone') expect(current.subject).toBe('External');
  });

  it('reports a conflict if an edit becomes visible in the update read-back', async () => {
    const h = harness();
    const first = await h.save('First');
    expect(first.kind).toBe('saved');
    if (first.kind !== 'saved') return;
    h.injectAfterNextUpdate();
    const result = await h.save('Second', first.snapshot.binding, first.snapshot.revision);
    expect(result.kind).toBe('conflict');
    if (result.kind === 'conflict') expect(result.current?.message.subject).toBe('Changed during update');
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts update')).toHaveLength(2);
  });

  it('saves a rich reply with one quote across the native reply and a later update', async () => {
    const h = harness();
    const quoted = '<p>Yes</p><blockquote><p>Original text</p></blockquote>';
    const rendered: RenderedEmail = {
      ...message('Re: Q3 launch sync'),
      to: ['anna@example.com'],
      html: quoted,
      text: 'Yes\n\nOriginal text',
      thread: {
        kind: 'reply',
        parentRecordId: 'record-1',
        nativeParentId: 'fx000001',
        inReplyTo: '<fx000001@fixture.example>',
        references: [],
      },
    };
    const base = { ...owner, logicalDraftId: 'reply-1', localRevision: 1 };
    const first = await h.provider.saveDraft(
      { ...base, operationId: 'reply-create', binding: null, expectedRevision: null, message: rendered },
      new AbortController().signal,
    );
    expect(first.kind).toBe('saved');
    if (first.kind !== 'saved') return;
    const second = await h.provider.saveDraft(
      {
        ...base,
        operationId: 'reply-update',
        binding: first.snapshot.binding,
        expectedRevision: first.snapshot.revision,
        message: rendered,
      },
      new AbortController().signal,
    );
    expect(second.kind).toBe('saved');
    if (second.kind !== 'saved') return;
    expect(second.snapshot.message.html).toBe(quoted);
    expect(second.snapshot.message.html.split('Original text')).toHaveLength(2);
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts reply')).toHaveLength(1);
  });

  it('creates a native forward once then replaces its body with complete HTML', async () => {
    const h = harness();
    const rendered: RenderedEmail = {
      ...message('Fwd: Q3 launch sync'),
      to: ['other@example.com'],
      html: '<p>Please see below.</p><blockquote><p>Q3 details</p></blockquote>',
      text: 'Please see below.\n\nQ3 details',
      thread: {
        kind: 'forward',
        parentRecordId: 'record-1',
        nativeParentId: 'fx000001',
        inReplyTo: null,
        references: [],
      },
    };
    const result = await h.provider.saveDraft(
      {
        ...owner,
        logicalDraftId: 'forward-1',
        operationId: 'forward-create',
        localRevision: 1,
        binding: null,
        expectedRevision: null,
        message: rendered,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe('saved');
    if (result.kind !== 'saved') return;
    expect(result.snapshot.message.html).toBe(rendered.html);
    if (result.snapshot.binding.provider !== 'gmail') throw new Error('wrong-provider');
    const remote = await h.writer.getDraft(result.snapshot.binding.draftId);
    if (remote === 'gone') throw new Error('missing-forward');
    expect(result.snapshot.binding.forwardOrigin).toEqual({
      draftId: result.snapshot.binding.draftId,
      nativeParentId: 'fx000001',
      threadId: remote.threadId,
    });
    const next = await h.provider.saveDraft(
      {
        ...owner,
        logicalDraftId: 'forward-1',
        operationId: 'forward-update',
        localRevision: 2,
        binding: JSON.parse(JSON.stringify(result.snapshot.binding)),
        expectedRevision: result.snapshot.revision,
        message: rendered,
      },
      new AbortController().signal,
    );
    expect(next.kind).toBe('saved');
    if (next.kind !== 'saved' || next.snapshot.binding.provider !== 'gmail') throw new Error('missing-update');
    expect(next.snapshot.binding.messageId).not.toBe(result.snapshot.binding.messageId);
    expect(next.snapshot.binding.forwardOrigin).toEqual(result.snapshot.binding.forwardOrigin);
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts forward')).toHaveLength(1);
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts update')).toHaveLength(2);
    expect(h.observed).toHaveLength(2);
  });

  it('does not create twice after the first create succeeds but its response is lost', async () => {
    const h = harness('create');
    const result = await h.save('Uncertain');
    expect(result.kind).toBe('unknown');
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts create')).toHaveLength(1);
  });

  // Value: protects=a draft save that ends as "unknown" leaves a line in the development log; fails_when=the provider swallows the error with no trace (2026-12-04: an unknown gog flag showed "Outcome unknown" and nothing in main.log); why_new=no test read the log; seam=console.warn
  it('logs the failure class of an unknown save, without the provider text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h = harness('create');
      expect((await h.save('Uncertain')).kind).toBe('unknown');
      const line = warn.mock.calls.map((call) => call.join(' ')).find((text) => text.includes('[gmail-compose]'));
      expect(line).toContain('draft save outcome unknown');
      expect(line).toContain('GogProcessError');
      expect(line).not.toContain('connection lost');
    } finally {
      warn.mockRestore();
    }
  });

  it('does not re-dispatch after a lost send response or call Send during Check again', async () => {
    const h = harness('send');
    const saved = await h.save('Ready');
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') return;
    const common = {
      ...owner,
      logicalDraftId: 'logical-1',
      operationId: 'send-1',
      localRevision: 1,
      attemptId: 'attempt-1',
      binding: saved.snapshot.binding,
      expectedRevision: saved.snapshot.revision,
      messageFingerprint: 'Ready',
    };
    const result = await h.provider.dispatch(
      { ...common, authorizationId: 'auth-1', message: message('Ready') },
      new AbortController().signal,
    );
    expect(result.kind).toBe('unknown');
    expect(await h.provider.checkOutcome(common, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts send')).toHaveLength(1);
  });

  it('confirms an accepted receipt only from exact acquired Sent evidence, without another provider command', async () => {
    const evidence = { nativeMessageId: 'exact-sent-id', observedAt: 200 };
    const h = harness(undefined, () => evidence);
    const saved = await h.save('Ready');
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') return;
    const commandsBefore = h.fx.calls.length;
    const result = await h.provider.checkOutcome(
      {
        ...owner,
        logicalDraftId: 'logical-1',
        operationId: 'send-1',
        localRevision: 1,
        attemptId: 'attempt-1',
        binding: saved.snapshot.binding,
        expectedRevision: saved.snapshot.revision,
        messageFingerprint: 'Ready',
      },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'sent-confirmed', evidence });
    expect(h.fx.calls).toHaveLength(commandsBefore);
  });
});

/**
 * complete-uat-ws08-compose-sending 1.2: the shipped Gmail send rules (REV-07, D1) against main's Gmail fake under its
 * BRIEF_GMAIL_FIXTURE_COMPOSE outcomes. Every test counts `gmail drafts send`; Check again issues no gog command.
 */
describe('Gmail send outcomes (REV-07 characterization)', () => {
  const sends = (h: ReturnType<typeof harness>) =>
    h.fx.calls.filter((call) => call.command === 'gmail drafts send').length;
  const sentMessages = (h: ReturnType<typeof harness>) => h.fx.messages.filter((m) => m.id.startsWith('fxs'));
  /** Saves a ready draft, then dispatches it once under `outcomes`; returns the attempt reference Check again uses. */
  async function lostSend(outcomes: GmailFixtureComposeOutcome[], evidence: () => ProviderEvidence | null) {
    const h = harness(undefined, evidence, { composeOutcomes: new Set(outcomes) });
    const saved = await h.save('Ready');
    if (saved.kind !== 'saved' || saved.snapshot.binding.provider !== 'gmail') throw new Error('not-saved');
    const ref = {
      ...owner,
      logicalDraftId: 'logical-1',
      operationId: 'send-1',
      localRevision: 1,
      attemptId: 'attempt-1',
      binding: saved.snapshot.binding,
      expectedRevision: saved.snapshot.revision,
      messageFingerprint: 'Ready',
    };
    const result = await h.provider.dispatch(
      { ...ref, authorizationId: 'auth-1', message: message('Ready') },
      new AbortController().signal,
    );
    return { h, ref, result, draftId: saved.snapshot.binding.draftId };
  }

  it('a send whose response is lost stays unknown and Check again reads only', async () => {
    const { h, ref, result } = await lostSend(['send-lost'], () => null);
    expect(result).toEqual({ kind: 'unknown' });
    expect(sends(h)).toBe(1);
    // The fake did send: the lost reply alone leaves the outcome unknown.
    expect(sentMessages(h)).toHaveLength(1);
    const commandsBefore = h.fx.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(h.fx.calls).toHaveLength(commandsBefore);
    expect(sends(h)).toBe(1);
    expect(sentMessages(h)).toHaveLength(1);
  });

  it('a gone draft at Check again without Sent evidence stays unknown', async () => {
    const { h, ref, result, draftId } = await lostSend(['send-lost-gone'], () => null);
    expect(result).toEqual({ kind: 'unknown' });
    expect(sends(h)).toBe(1);
    expect(await h.writer.getDraft(draftId)).toBe('gone');
    expect(sentMessages(h)).toHaveLength(0);
    const commandsBefore = h.fx.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(h.fx.calls).toHaveLength(commandsBefore);
    expect(sends(h)).toBe(1);
  });

  it('matching Sent evidence confirms the attempt', async () => {
    let acquired: ProviderEvidence | null = null;
    const { h, ref, result } = await lostSend(['send-lost'], () => acquired);
    expect(result).toEqual({ kind: 'unknown' });
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    const [sent] = sentMessages(h);
    if (!sent) throw new Error('nothing-sent');
    // Acquisition now holds the exact Sent message: only that evidence confirms.
    acquired = { nativeMessageId: sent.id, observedAt: 300 };
    const commandsBefore = h.fx.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({
      kind: 'sent-confirmed',
      evidence: acquired,
    });
    expect(h.fx.calls).toHaveLength(commandsBefore);
    expect(sends(h)).toBe(1);
  });

  it('binds the saved draft RFC Message-ID that a lost send Sent message carries (BUG-016)', async () => {
    const { h, ref, result } = await lostSend(['send-lost'], () => null);
    expect(result).toEqual({ kind: 'unknown' });
    if (ref.binding.provider !== 'gmail') throw new Error('not-gmail');
    const [sent] = sentMessages(h);
    if (!sent) throw new Error('nothing-sent');
    // Gmail's drafts.send makes a new message with a new API id; the RFC Message-ID survives.
    expect(sent.id).not.toBe(ref.binding.messageId);
    expect(ref.binding.rfcMessageId).toMatch(/^<.+@.+>$/);
    expect(sent.messageIdHeader).toBe(ref.binding.rfcMessageId);
  });
});

/**
 * confirm-gmail-send-by-direct-read: an accepted Gmail send is confirmed from a direct read of the exact message
 * `drafts.send` returned when acquisition has no row yet. The read confirms nothing else and never answers not-sent.
 */
describe('Gmail direct read of the accepted Sent message', () => {
  const BOUND = '<bound@mail.example.test>';
  const SENT: GmailSentMessageRead = { id: 'sent-1', labelIds: ['SENT'], messageIdHeader: BOUND };
  const ref = (rfcMessageId: string | null = BOUND): ProviderAttemptRef => ({
    ...owner,
    logicalDraftId: 'logical-1',
    operationId: 'send-1',
    localRevision: 1,
    attemptId: 'attempt-1',
    binding: { ...owner, draftId: 'd1', messageId: 'm1', ...(rfcMessageId ? { rfcMessageId } : {}) },
    expectedRevision: { provider: 'gmail', token: 'm1', semanticFingerprint: 'f' },
    messageFingerprint: 'f',
  });
  /** The provider over a writer whose only call is `readSentMessage`. */
  function direct(
    read: () => Promise<GmailSentMessageRead | 'gone'>,
    opts: { receipt?: string | null; acquired?: ProviderEvidence | null } = {},
  ) {
    const readSentMessage = vi.fn(read);
    const writerFor = vi.fn(() => ({ readSentMessage }) as unknown as GogGmailWriter);
    const provider = createGmailComposeProvider({
      writerFor,
      materialize,
      recordObserved: async () => undefined,
      readSentEvidence: async () => opts.acquired ?? null,
      acceptedSentMessageId: async () => (opts.receipt === undefined ? 'sent-1' : opts.receipt),
      now: () => 700,
    });
    return { provider, writerFor, readSentMessage };
  }
  const check = (provider: ReturnType<typeof direct>['provider'], attempt = ref()) =>
    provider.checkOutcome(attempt, new AbortController().signal);

  // Value: protects=Gmail shows "Message sent" within seconds while a composer holds acquisition (2026-12-04: accepted for 9+ minutes); fails_when=checkOutcome waits for an acquired row only; why_new=the direct read is new; seam=createGmailFixture spawnFn through GogGmailWriter
  it('confirms from the direct read when acquisition has no row: the same id with SENT and no DRAFT', async () => {
    let receipt: string | null = null;
    const h = harness(undefined, () => null, {}, { acceptedSentMessageId: () => receipt, now: () => 700 });
    const saved = await h.save('Ready');
    if (saved.kind !== 'saved' || saved.snapshot.binding.provider !== 'gmail') throw new Error('not-saved');
    const attempt = {
      ...ref(),
      binding: saved.snapshot.binding,
      expectedRevision: saved.snapshot.revision,
      messageFingerprint: 'Ready',
    };
    const dispatched = await h.provider.dispatch(
      { ...attempt, authorizationId: 'auth-1', message: message('Ready') },
      new AbortController().signal,
    );
    if (dispatched.kind !== 'accepted' || !dispatched.evidence) throw new Error('not-accepted');
    receipt = dispatched.evidence.nativeMessageId;
    expect(saved.snapshot.binding.rfcMessageId).toMatch(/^<.+@.+>$/);
    const before = h.fx.calls.length;
    expect(await h.provider.checkOutcome(attempt, new AbortController().signal)).toEqual({
      kind: 'sent-confirmed',
      evidence: { nativeMessageId: receipt, observedAt: 700 },
    });
    expect(h.fx.calls.slice(before).map((call) => call.command)).toEqual(['gmail raw']);
    expect(h.fx.invocations.at(-1)?.args.slice(0, 5)).toEqual(['gmail', 'raw', receipt, '--format', 'metadata']);
    expect(h.fx.calls.filter((call) => call.command === 'gmail drafts send')).toHaveLength(1);
  });

  // Value: protects=a real Gmail send is confirmed although the Sent message's Message-ID header differs from the draft's bound one; fails_when=the direct read requires the bound RFC Message-ID (2026-12-04 live: same id, SENT, no DRAFT, another header of the same length, and the send stayed accepted); why_new=the first version required the header; seam=readSentMessage stub
  it.each<[string, string | null]>([
    ['another Message-ID header', '<other@mail.example.test>'],
    ['no Message-ID header', null],
  ])('confirms by id and labels alone, with %s than the bound one', async (_name, messageIdHeader) => {
    const { provider } = direct(async () => ({ ...SENT, messageIdHeader }));
    expect(await check(provider)).toEqual({
      kind: 'sent-confirmed',
      evidence: { nativeMessageId: 'sent-1', observedAt: 700 },
    });
  });

  it.each<[string, GmailSentMessageRead | 'gone']>([
    ['still a draft', { ...SENT, labelIds: ['SENT', 'DRAFT'] }],
    ['no SENT label', { ...SENT, labelIds: ['INBOX'] }],
    ['another message id', { ...SENT, id: 'sent-2' }],
    ['not found', 'gone'],
  ])('answers no proof yet (unknown, never not-sent) for %s', async (_name, read) => {
    const { provider, readSentMessage } = direct(async () => read);
    expect(await check(provider)).toEqual({ kind: 'unknown' });
    expect(readSentMessage).toHaveBeenCalledTimes(1);
    expect(readSentMessage).toHaveBeenCalledWith('sent-1');
  });

  // Value: protects=a failed direct read leaves a development log line without provider text, and no not-sent; fails_when=the error escapes, is retried in the same check, or its message is logged; why_new=the direct read is a new failure point; seam=console.warn
  it('answers no proof yet when the read throws, once, and logs the failure class without the provider text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { provider, readSentMessage } = direct(async () => {
        throw new Error('provider says ana@example.test Secret subject');
      });
      expect(await check(provider)).toEqual({ kind: 'unknown' });
      expect(readSentMessage).toHaveBeenCalledTimes(1);
      const line = warn.mock.calls.map((call) => call.join(' ')).find((text) => text.includes('[gmail-compose]'));
      expect(line).toContain('sent read failed');
      expect(line).toContain('Error');
      expect(line).not.toContain('ana@example.test');
      expect(line).not.toContain('Secret subject');
    } finally {
      warn.mockRestore();
    }
  });

  it('answers no proof yet when the writer cannot be built', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const provider = createGmailComposeProvider({
        writerFor: () => {
          throw new Error('reconnect-needed');
        },
        materialize,
        recordObserved: async () => undefined,
        readSentEvidence: async () => null,
        acceptedSentMessageId: async () => 'sent-1',
      });
      expect(await check(provider)).toEqual({ kind: 'unknown' });
    } finally {
      warn.mockRestore();
    }
  });

  it('lets acquired evidence win and makes no direct read', async () => {
    const acquired = { nativeMessageId: 'sent-1', observedAt: 200 };
    const { provider, writerFor } = direct(async () => SENT, { acquired });
    expect(await check(provider)).toEqual({ kind: 'sent-confirmed', evidence: acquired });
    expect(writerFor).not.toHaveBeenCalled();
  });

  it('makes no direct read for an attempt without an accepted receipt id (unknown or dispatching)', async () => {
    const { provider, writerFor } = direct(async () => SENT, { receipt: null });
    expect(await check(provider)).toEqual({ kind: 'unknown' });
    expect(writerFor).not.toHaveBeenCalled();
  });

  it('answers no proof yet when the check is cancelled during the read', async () => {
    const controller = new AbortController();
    const { provider } = direct(async () => {
      controller.abort();
      return SENT;
    });
    expect(await provider.checkOutcome(ref(), controller.signal)).toEqual({ kind: 'unknown' });
  });
});
