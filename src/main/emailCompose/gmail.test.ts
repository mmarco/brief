import { describe, expect, it, vi } from 'vitest';
import {
  GmailSendOutcomeUnknownError,
  GmailWriteNotStartedError,
  type GmailDraft,
  type GmailDraftFields,
  type GmailDraftRef,
  type GmailDraftWriter,
  type GmailSentMessageRead,
} from '../../connectors/gmail/draft-writer';
import type { ProviderAttemptRef, ProviderEvidence, RenderedEmail } from '../../shared/node/emailComposeProvider';
import { createGmailComposeProvider } from './gmail';

const SELF = 'fixture-user@gmail.com';
const owner = { provider: 'gmail' as const, accountId: 'gmail:fixture', generation: 1 };
const message = (subject: string): RenderedEmail => ({
  from: SELF,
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

/** The response Gmail did not return after it made the change: the provider cannot know the outcome. */
class LostResponseError extends Error {
  constructor() {
    super('connection lost after provider mutation');
    this.name = 'LostResponseError';
  }
}

/** A message that a send put in Sent. */
interface FakeSentMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  messageIdHeader: string | null;
}

/**
 * How a fake write ends after Gmail made its change:
 *   create     the create writes the draft, then its response is lost.
 *   send       the send puts the message in Sent, then its outcome is not confirmed.
 *   send-gone  the send removes the draft and sends nothing, then its outcome is not confirmed.
 */
type LostWrite = 'create' | 'send' | 'send-gone';

/**
 * An in-memory Gmail draft writer. Each create, reply, forward and update writes a new revision of the draft with a new
 * message id and RFC Message-ID. A send removes the draft and puts a new message in Sent that keeps the draft's RFC
 * Message-ID. `calls` records every call with the draft or message id it names.
 */
function fakeDraftWriter(lost?: LostWrite) {
  const drafts = new Map<string, GmailDraft>();
  const sent: FakeSentMessage[] = [];
  const calls: Array<{ method: keyof GmailDraftWriter; id: string | null }> = [];
  let next = 0;
  const revise = (
    draftId: string,
    threadId: string,
    fields: GmailDraftFields,
    inReplyTo: string | null,
  ): GmailDraftRef => {
    const messageId = `fxd${++next}`;
    drafts.set(draftId, {
      draftId,
      messageId,
      threadId,
      to: [...fields.to],
      cc: [...fields.cc],
      bcc: [...fields.bcc],
      subject: fields.subject,
      bodyText: fields.text ?? fields.body,
      bodyHtml: fields.html ?? '',
      bodyHtmlOnly: false,
      attachments: [],
      from: SELF,
      inReplyTo,
      references: inReplyTo ? [inReplyTo] : [],
      messageIdHeader: `<${messageId}@fixture.example>`,
    });
    return { draftId, messageId, threadId };
  };
  const held = (draftId: string): GmailDraft => {
    const draft = drafts.get(draftId);
    if (!draft) throw new GmailWriteNotStartedError('draft-gone');
    return draft;
  };
  const writer: GmailDraftWriter = {
    async readSentMessage(messageId) {
      calls.push({ method: 'readSentMessage', id: messageId });
      const found = sent.find((m) => m.id === messageId);
      return found ? { id: found.id, labelIds: [...found.labelIds], messageIdHeader: found.messageIdHeader } : 'gone';
    },
    async createDraft(fields) {
      calls.push({ method: 'createDraft', id: null });
      const draftId = `r${++next}`;
      const ref = revise(draftId, `t${draftId}`, fields, null);
      if (lost === 'create') throw new LostResponseError();
      return ref;
    },
    async replyDraft(parentId, fields) {
      calls.push({ method: 'replyDraft', id: parentId });
      return revise(`r${++next}`, parentId, fields, `<${parentId}@fixture.example>`);
    },
    async forwardDraft(parentId, fields) {
      calls.push({ method: 'forwardDraft', id: parentId });
      const draftId = `r${++next}`;
      return revise(draftId, `t${draftId}`, fields, null);
    },
    async updateDraft(draftId, fields) {
      calls.push({ method: 'updateDraft', id: draftId });
      const draft = held(draftId);
      return revise(draftId, draft.threadId, fields, draft.inReplyTo);
    },
    async getDraft(draftId) {
      calls.push({ method: 'getDraft', id: draftId });
      const draft = drafts.get(draftId);
      return draft ? structuredClone(draft) : 'gone';
    },
    async findDraftByMessageId(messageId) {
      calls.push({ method: 'findDraftByMessageId', id: messageId });
      return [...drafts.values()].find((d) => d.messageId === messageId)?.draftId;
    },
    async sendDraft(draftId) {
      calls.push({ method: 'sendDraft', id: draftId });
      const draft = held(draftId);
      drafts.delete(draftId);
      if (lost === 'send-gone') throw new GmailSendOutcomeUnknownError();
      const message = {
        id: `fxs${++next}`,
        threadId: draft.threadId,
        labelIds: ['SENT'],
        messageIdHeader: draft.messageIdHeader,
      };
      sent.push(message);
      if (lost === 'send') throw new GmailSendOutcomeUnknownError();
      return { messageId: message.id, threadId: message.threadId };
    },
    async deleteDraft(draftId) {
      calls.push({ method: 'deleteDraft', id: draftId });
      held(draftId);
      drafts.delete(draftId);
    },
  };
  return { writer, calls, sent };
}

function harness(
  lost?: LostWrite,
  readSentEvidence: () => ProviderEvidence | null = () => null,
  direct: { acceptedSentMessageId?: () => string | null; now?: () => number } = {},
) {
  const fake = fakeDraftWriter(lost);
  const { writer } = fake;
  let injectAfterUpdate = false;
  const update = writer.updateDraft.bind(writer);
  // An edit in Gmail that lands right after the provider's own update.
  writer.updateDraft = async (draftId, fields) => {
    const ref = await update(draftId, fields);
    if (injectAfterUpdate) {
      injectAfterUpdate = false;
      await update(draftId, {
        to: [],
        cc: [],
        bcc: [],
        subject: 'Changed during update',
        body: 'Changed during update',
        html: '<p>Changed during update</p>',
        text: 'Changed during update',
      });
    }
    return ref;
  };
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
    fake,
    writer,
    provider,
    observed,
    save,
    /** How many calls of `method` the writer had. */
    count: (method: keyof GmailDraftWriter) => fake.calls.filter((call) => call.method === method).length,
    injectAfterNextUpdate: () => {
      injectAfterUpdate = true;
    },
  };
}

describe('Gmail formatted compose provider', () => {
  // Value: protects=a draft that the removed Gmail API path saved can still be read, saved, sent and discarded after
  // the upgrade; fails_when=the provider asks the browser writer for the API draft id, which it cannot parse, so the
  // draft is unavailable for good; why_new=removal review 17.13 finding 2
  it('finds a draft of the removed API path again by its message, and binds the browser draft id', async () => {
    const h = harness();
    const first = await h.save('Before the upgrade');
    if (first.kind !== 'saved' || first.snapshot.binding.provider !== 'gmail') throw new Error('not saved');
    const browserId = first.snapshot.binding.draftId;
    // The browser writer names drafts by their sync ids; an API id (here "r-8432") is found again by its message.
    h.writer.currentDraftId = async (draftId, messageId) =>
      draftId === 'r-8432' ? h.writer.findDraftByMessageId(messageId) : draftId;
    const legacy = { ...first.snapshot.binding, draftId: 'r-8432' };
    const read = await h.provider.readDraft(legacy, new AbortController().signal);
    expect(read.kind === 'found' && read.snapshot.binding.provider === 'gmail' && read.snapshot.binding.draftId).toBe(
      browserId,
    );
    const saved = await h.save('After the upgrade', legacy, first.snapshot.revision);
    expect(saved.kind).toBe('saved');
    expect(h.fake.calls.filter((c) => c.method === 'updateDraft').map((c) => c.id)).toEqual([browserId]);
  });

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
    expect(h.count('updateDraft')).toBe(2);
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
    expect(h.count('replyDraft')).toBe(1);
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
    expect(h.count('forwardDraft')).toBe(1);
    expect(h.count('updateDraft')).toBe(2);
    expect(h.observed).toHaveLength(2);
  });

  it('does not create twice after the first create succeeds but its response is lost', async () => {
    const h = harness('create');
    const result = await h.save('Uncertain');
    expect(result.kind).toBe('unknown');
    expect(h.count('createDraft')).toBe(1);
  });

  // Value: protects=a draft save that ends as "unknown" leaves a line in the development log; fails_when=the provider swallows the error with no trace (2026-12-04: a failed save showed "Outcome unknown" and nothing in main.log); why_new=no test read the log; seam=console.warn
  it('logs the failure class of an unknown save, without the provider text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h = harness('create');
      expect((await h.save('Uncertain')).kind).toBe('unknown');
      const line = warn.mock.calls.map((call) => call.join(' ')).find((text) => text.includes('[gmail-compose]'));
      expect(line).toContain('draft save outcome unknown');
      expect(line).toContain('LostResponseError');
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
    expect(h.count('sendDraft')).toBe(1);
  });

  it('confirms an accepted receipt only from exact acquired Sent evidence, without another provider command', async () => {
    const evidence = { nativeMessageId: 'exact-sent-id', observedAt: 200 };
    const h = harness(undefined, () => evidence);
    const saved = await h.save('Ready');
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') return;
    const callsBefore = h.fake.calls.length;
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
    expect(h.fake.calls).toHaveLength(callsBefore);
  });
});

/**
 * complete-uat-ws08-compose-sending 1.2: the shipped Gmail send rules (REV-07, D1) against a send whose outcome Gmail
 * did not confirm. Every test counts the sends; Check again makes no writer call.
 */
describe('Gmail send outcomes (REV-07 characterization)', () => {
  const sends = (h: ReturnType<typeof harness>) => h.count('sendDraft');
  const sentMessages = (h: ReturnType<typeof harness>) => h.fake.sent;
  /** Saves a ready draft, then dispatches it once with `lost`; returns the attempt reference Check again uses. */
  async function lostSend(lost: 'send' | 'send-gone', evidence: () => ProviderEvidence | null) {
    const h = harness(lost, evidence);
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
    const { h, ref, result } = await lostSend('send', () => null);
    expect(result).toEqual({ kind: 'unknown' });
    expect(sends(h)).toBe(1);
    // The fake did send: the unconfirmed outcome alone leaves it unknown.
    expect(sentMessages(h)).toHaveLength(1);
    const callsBefore = h.fake.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(h.fake.calls).toHaveLength(callsBefore);
    expect(sends(h)).toBe(1);
    expect(sentMessages(h)).toHaveLength(1);
  });

  it('a gone draft at Check again without Sent evidence stays unknown', async () => {
    const { h, ref, result, draftId } = await lostSend('send-gone', () => null);
    expect(result).toEqual({ kind: 'unknown' });
    expect(sends(h)).toBe(1);
    expect(await h.writer.getDraft(draftId)).toBe('gone');
    expect(sentMessages(h)).toHaveLength(0);
    const callsBefore = h.fake.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    expect(h.fake.calls).toHaveLength(callsBefore);
    expect(sends(h)).toBe(1);
  });

  it('matching Sent evidence confirms the attempt', async () => {
    let acquired: ProviderEvidence | null = null;
    const { h, ref, result } = await lostSend('send', () => acquired);
    expect(result).toEqual({ kind: 'unknown' });
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({ kind: 'unknown' });
    const [sent] = sentMessages(h);
    if (!sent) throw new Error('nothing-sent');
    // Acquisition now holds the exact Sent message: only that evidence confirms.
    acquired = { nativeMessageId: sent.id, observedAt: 300 };
    const callsBefore = h.fake.calls.length;
    expect(await h.provider.checkOutcome(ref, new AbortController().signal)).toEqual({
      kind: 'sent-confirmed',
      evidence: acquired,
    });
    expect(h.fake.calls).toHaveLength(callsBefore);
    expect(sends(h)).toBe(1);
  });

  it('binds the saved draft RFC Message-ID that a lost send Sent message carries (BUG-016)', async () => {
    const { h, ref, result } = await lostSend('send', () => null);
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
    const writerFor = vi.fn(() => ({ readSentMessage }) as unknown as GmailDraftWriter);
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

  // Value: protects=Gmail shows "Message sent" within seconds while a composer holds acquisition (2026-12-04: accepted for 9+ minutes); fails_when=checkOutcome waits for an acquired row only; why_new=the direct read is new; seam=the in-memory GmailDraftWriter
  it('confirms from the direct read when acquisition has no row: the same id with SENT and no DRAFT', async () => {
    let receipt: string | null = null;
    const h = harness(undefined, () => null, { acceptedSentMessageId: () => receipt, now: () => 700 });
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
    const before = h.fake.calls.length;
    expect(await h.provider.checkOutcome(attempt, new AbortController().signal)).toEqual({
      kind: 'sent-confirmed',
      evidence: { nativeMessageId: receipt, observedAt: 700 },
    });
    expect(h.fake.calls.slice(before)).toEqual([{ method: 'readSentMessage', id: receipt }]);
    expect(h.count('sendDraft')).toBe(1);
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

describe('GmailDraftWriter seam (add-browser-session-sources task 5.1)', () => {
  it('saves 1 draft through a fake GmailDraftWriter', async () => {
    const drafts = new Map<string, GmailDraft>();
    const sends: Array<{ id: string; expected: unknown }> = [];
    const fake: GmailDraftWriter = {
      readSentMessage: async () => 'gone',
      replyDraft: async () => {
        throw new Error('not used');
      },
      forwardDraft: async () => {
        throw new Error('not used');
      },
      createDraft: async (fields) => {
        const draft: GmailDraft = {
          draftId: 'r-fake-1',
          messageId: 'm-fake-1',
          threadId: 't-fake-1',
          to: [...fields.to],
          cc: [...fields.cc],
          bcc: [...fields.bcc],
          subject: fields.subject,
          bodyText: fields.text ?? fields.body,
          bodyHtml: fields.html ?? '',
          bodyHtmlOnly: false,
          attachments: [],
          from: 'fixture-user@gmail.com',
          inReplyTo: null,
          references: [],
          messageIdHeader: '<m-fake-1@fixture.example>',
        };
        drafts.set(draft.draftId, draft);
        return { draftId: draft.draftId, messageId: draft.messageId, threadId: draft.threadId };
      },
      updateDraft: async () => {
        throw new Error('not used');
      },
      getDraft: async (id) => drafts.get(id) ?? 'gone',
      findDraftByMessageId: async () => undefined,
      sendDraft: async (id, expected) => {
        sends.push({ id, expected });
        return { messageId: 's-fake-1', threadId: 't-fake-1' };
      },
      deleteDraft: async (id) => void drafts.delete(id),
    };
    const provider = createGmailComposeProvider({
      writerFor: () => fake,
      materialize,
      recordObserved: async () => undefined,
      readSentEvidence: async () => null,
      acceptedSentMessageId: async () => null,
    });
    const saved = await provider.saveDraft(
      {
        ...owner,
        logicalDraftId: 'logical-fake',
        operationId: 'save-fake',
        localRevision: 1,
        binding: null,
        expectedRevision: null,
        message: { ...message('Seam'), to: ['ana@example.com'], cc: ['cy@example.org'] },
      },
      new AbortController().signal,
    );
    expect(saved.kind).toBe('saved');
    expect([...drafts.keys()]).toEqual(['r-fake-1']);
    if (saved.kind !== 'saved') return;
    // The send step gets the attempt's own recipients, to compare in the page just before Send (review 14.1, 7).
    const attempt = saved.snapshot.message;
    const sent = await provider.dispatch(
      {
        ...owner,
        logicalDraftId: 'logical-fake',
        operationId: 'send-fake',
        localRevision: 1,
        attemptId: 'attempt-fake',
        authorizationId: 'auth-fake',
        binding: saved.snapshot.binding,
        expectedRevision: saved.snapshot.revision,
        messageFingerprint: attempt.semanticFingerprint,
        message: attempt,
      },
      new AbortController().signal,
    );
    expect(sent.kind).toBe('accepted');
    expect(sends).toEqual([{ id: 'r-fake-1', expected: { to: ['ana@example.com'], cc: ['cy@example.org'], bcc: [] } }]);
  });
});
