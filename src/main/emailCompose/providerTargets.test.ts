import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db';
import type { HeldEmailTarget } from '../../db/email-compose/targets';
import { emailComposeTarget } from '../../db/email-compose/targets';
import { createProviderTargetResolver, createReplyPreviewer, type ProviderTargetDeps } from './providerTargets';
import { prepareEmailReplyQuote } from '../../shared/node/emailReplyQuote';
import { findEmailPreparation } from '../../db/email-compose/drafts';

vi.mock('../../db/email-compose/targets', () => ({ emailComposeTarget: vi.fn() }));
vi.mock('../../db/email-compose/drafts', () => ({ findEmailPreparation: vi.fn(() => null) }));
const held = (isDraft = false): HeldEmailTarget => ({
  recordId: 'held-record',
  accountId: 'account',
  provider: 'apple-mail',
  generation: 4,
  isDraft,
  payload: {
    source: 'apple-mail',
    nativeKey: '921',
    messageId: '921',
    sourceMessageId: 'other-id',
    storeKey: 'epoch',
    mailboxKey: 'imap://authority/INBOX',
    rfcMessageId: '<id@example.test>',
    flags: 0,
    read: false,
    flagged: false,
    headers: [],
    attachments: [],
    attachmentCoverage: 'complete',
    threadId: null,
    sentAt: null,
    receivedAt: 1,
    timestamp: 1,
    title: 'Original',
    preview: '',
    participants: [
      { role: 'sender', kind: 'email', value: 'sender@example.test' },
      { role: 'to', kind: 'email', value: 'me@example.test' },
    ],
    context: 'personal',
    body: '',
    bodyFormat: 'html',
    bodyStatus: 'not-downloaded',
  },
});
const resolver = (complete: boolean) =>
  createProviderTargetResolver({
    db: () => ({}) as Db,
    account: async () => ({
      provider: 'apple-mail',
      accountId: 'account',
      generation: 4,
      address: 'me@example.test',
      ownAddresses: ['me@example.test'],
    }),
    readBody: async () => ({ markdown: 'Full safe original', complete }),
    prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
  });

describe('held email compose target', () => {
  it('quotes a complete source body once and uses exact account-held identity', async () => {
    vi.mocked(emailComposeTarget).mockReturnValue(held());
    const result = await resolver(true)({ kind: 'reply', recordId: 'held-record' });
    expect(result.parentRecordId).toBe('held-record');
    expect(result.fields).toMatchObject({
      to: 'sender@example.test',
      subject: 'Re: Original',
      markdown: '\n\n> Full safe original',
    });
  });

  it('rejects incomplete content and an unsent Drafts parent', async () => {
    vi.mocked(emailComposeTarget).mockReturnValue(held());
    await expect(resolver(false)({ kind: 'forward', recordId: 'held-record' })).rejects.toThrow(
      'email-compose-parent-body-unavailable',
    );
    vi.mocked(emailComposeTarget).mockReturnValue(held(true));
    await expect(resolver(true)({ kind: 'reply', recordId: 'held-record' })).rejects.toThrow(
      'email-compose-draft-parent',
    );
  });
});

type Participants = Extract<HeldEmailTarget['payload'], { source: 'apple-mail' }>['participants'];
const message = (participants: Participants, headers: { name: string; value: string }[] = []): HeldEmailTarget => {
  const base = held();
  return { ...base, payload: { ...base.payload, participants, headers } as HeldEmailTarget['payload'] };
};
const thread: Participants = [
  { role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Ruiz' },
  { role: 'to', kind: 'email', value: 'me@example.test', name: 'Me' },
  { role: 'to', kind: 'email', value: 'ben@example.test', name: '' },
  { role: 'cc', kind: 'email', value: 'Cara@example.test', name: 'Cara Diaz' },
  { role: 'to', kind: 'phone', value: '+15550100', name: 'Phone' },
];
const ownSent: Participants = [
  { role: 'sender', kind: 'email', value: 'ME@example.test' },
  { role: 'to', kind: 'email', value: 'ana@example.test', name: 'Ana Ruiz' },
  { role: 'cc', kind: 'email', value: 'ben@example.test' },
];
const previewer = (generation = 4) => {
  const readBody = vi.fn(async () => ({ markdown: 'Full safe original', complete: true }));
  // The resolver's whole deps, readBody included, so a preview that read the body would be seen.
  const deps: ProviderTargetDeps = {
    db: () => ({}) as Db,
    account: async () => ({
      provider: 'apple-mail',
      accountId: 'account',
      generation,
      address: 'me@example.test',
      ownAddresses: ['me@example.test'],
    }),
    readBody,
    prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
  };
  return { preview: createReplyPreviewer(deps), readBody };
};

describe('reply preview', () => {
  // Value: protects=the box's recipients before the draft are the draft's (edit-email-recipients D4, review focus 4);
  // fails_when=the preview ignores Reply-To, the own-message rule or Reply all's Cc, or Forward gets recipients;
  // why_new=the preview is a second caller of the addressing rule; seam=none
  it("preview equals the draft's addressing", async () => {
    const replyTo = [{ name: 'Reply-To', value: 'Desk <desk@example.test>' }];
    for (const target of [message(thread), message(thread, replyTo), message(ownSent)])
      for (const kind of ['reply', 'reply-all', 'forward'] as const) {
        vi.mocked(emailComposeTarget).mockReturnValue(target);
        const draft = await resolver(true)({ kind, recordId: 'held-record' });
        const { preview } = previewer();
        expect(await preview({ kind, recordId: 'held-record' }), kind).toMatchObject({
          preview: { to: draft.fields.to, cc: draft.fields.cc, subject: draft.fields.subject },
        });
      }
    vi.mocked(emailComposeTarget).mockReturnValue(message(thread, replyTo));
    expect((await previewer().preview({ kind: 'reply', recordId: 'held-record' })).preview).toMatchObject({
      to: 'desk@example.test',
      cc: '',
    });
    vi.mocked(emailComposeTarget).mockReturnValue(message(thread));
    expect((await previewer().preview({ kind: 'reply-all', recordId: 'held-record' })).preview).toEqual({
      to: 'ana@example.test, ben@example.test',
      cc: 'Cara@example.test',
      subject: 'Re: Original',
      names: { 'ana@example.test': 'Ana Ruiz', 'cara@example.test': 'Cara Diaz' },
    });
    expect((await previewer().preview({ kind: 'forward', recordId: 'held-record' })).preview).toEqual({
      to: '',
      cc: '',
      subject: 'Fwd: Original',
      names: {},
    });
    vi.mocked(emailComposeTarget).mockReturnValue(message(ownSent));
    expect((await previewer().preview({ kind: 'reply', recordId: 'held-record' })).preview).toMatchObject({
      to: 'ana@example.test',
      names: { 'ana@example.test': 'Ana Ruiz' },
    });
  });

  // Value: protects=the preview is a read of held data (global constraint: no body read); fails_when=the preview reads
  // the parent body or refuses a parent whose body is not held; why_new=composeReplyPreview; seam=none
  it('preview reads no body', async () => {
    vi.mocked(emailComposeTarget).mockReturnValue(message(thread));
    const { preview, readBody } = previewer();
    const answer = await preview({ kind: 'reply', recordId: 'held-record' });
    expect(answer.account).toMatchObject({ accountId: 'account', generation: 4 });
    expect(readBody).not.toHaveBeenCalled();
  });

  // Value: protects=the box's hop to the next older message (spec "Newest message is a draft"), and the generation
  // fence composeOpen applies; fails_when=a draft parent previews recipients, or a stale generation previews;
  // why_new=composeReplyPreview; seam=none
  it('preview refuses a draft parent with email-compose-draft-parent', async () => {
    vi.mocked(emailComposeTarget).mockReturnValue(held(true));
    await expect(previewer().preview({ kind: 'reply', recordId: 'held-record' })).rejects.toThrow(
      'email-compose-draft-parent',
    );
    vi.mocked(emailComposeTarget).mockReturnValue(held());
    await expect(previewer(5).preview({ kind: 'reply', recordId: 'held-record' })).rejects.toThrow(
      'email-compose-account-changed',
    );
    vi.mocked(emailComposeTarget).mockReturnValue(null);
    await expect(previewer().preview({ kind: 'reply', recordId: 'held-record' })).rejects.toThrow(
      'email-compose-target-gone',
    );
  });
});

function quotedResolver(overrides: Partial<ProviderTargetDeps> = {}) {
  return createProviderTargetResolver({
    db: () => ({}) as Db,
    account: async () => ({
      provider: 'apple-mail',
      accountId: 'account',
      generation: 4,
      address: 'me@example.test',
      ownAddresses: ['me@example.test'],
    }),
    readBody: async () => ({ markdown: 'Before\n\n![Logo](https://example.invalid/logo)\n\nAfter', complete: true }),
    prepareReplyQuote: async (markdown) => prepareEmailReplyQuote(markdown),
    ...overrides,
  });
}

it.each(['reply', 'reply-all'] as const)(
  'prepares safe placeholders for %s without changing the parent or addressing',
  async (kind) => {
    const original = held();
    vi.mocked(emailComposeTarget).mockReturnValue(original);
    const result = await quotedResolver()({ kind, recordId: 'held-record' });
    expect(result.fields.markdown).toContain('> Before');
    expect(result.fields.markdown).toContain('Image omitted: Logo');
    expect(result.fields.markdown).toContain('> After');
    expect(result.fields.markdown).not.toContain('example.invalid');
    expect(result.fields.to).toBe('sender@example.test');
    expect(result.parentRecordId).toBe('held-record');
    expect(original).toEqual(held());
  },
);

it('refuses a source body changed while quote preparation was running', async () => {
  vi.mocked(emailComposeTarget).mockReturnValue(held());
  let reads = 0;
  await expect(
    quotedResolver({ readBody: async () => ({ markdown: ++reads === 1 ? 'Before' : 'Changed', complete: true }) })({
      kind: 'reply',
      recordId: 'held-record',
    }),
  ).rejects.toThrow('email-compose-target-changed');
});

it('refuses an account generation changed during quote preparation', async () => {
  vi.mocked(emailComposeTarget).mockReturnValue(held());
  let reads = 0;
  await expect(
    quotedResolver({
      account: async () => ({
        provider: 'apple-mail',
        accountId: 'account',
        generation: ++reads === 1 ? 4 : 5,
        address: 'me@example.test',
        ownAddresses: [],
      }),
    })({ kind: 'reply', recordId: 'held-record' }),
  ).rejects.toThrow('email-compose-account-changed');
});

it('refuses worker failure and expanded quoted bodies instead of dropping content', async () => {
  vi.mocked(emailComposeTarget).mockReturnValue(held());
  await expect(
    quotedResolver({
      prepareReplyQuote: async () => {
        throw new Error('markup-unavailable');
      },
    })({ kind: 'reply', recordId: 'held-record' }),
  ).rejects.toThrow('markup-unavailable');
  await expect(
    quotedResolver({ prepareReplyQuote: async () => ({ kind: 'ok', markdown: 'x'.repeat(1_048_576) }) })({
      kind: 'reply',
      recordId: 'held-record',
    }),
  ).rejects.toThrow('email-compose-parent-body-unavailable');
});

it('does not convert Forward or new-message preparation', async () => {
  vi.mocked(emailComposeTarget).mockReturnValue(held());
  const resolve = quotedResolver({
    prepareReplyQuote: async () => {
      throw new Error('unexpected-conversion');
    },
  });
  expect((await resolve({ kind: 'forward', recordId: 'held-record' })).fields.markdown).toContain('![Logo]');
  expect((await resolve({ kind: 'new', accountId: 'account' })).fields.markdown).toBe('');
});

it('opens an existing private reply before trying to read or convert the source again', async () => {
  vi.mocked(emailComposeTarget).mockReturnValue(held());
  const fields = {
    to: 'edited@example.test',
    cc: '',
    bcc: '',
    subject: 'Edited subject',
    markdown: 'My saved reply\n\n> [Image omitted]',
  };
  vi.mocked(findEmailPreparation).mockReturnValue({
    id: 'saved-reply',
    accountId: 'account',
    provider: 'apple-mail',
    generation: 4,
    kind: 'reply',
    parentRecordId: 'held-record',
    savePolicy: 'provider',
    originRecordId: null,
    originBinding: null,
    originSnapshot: null,
    replyParentRecordId: null,
    revision: 3,
    fields,
    state: 'active',
    providerSavedRevision: 2,
    providerRevisionId: 'saved-provider',
    createdAt: 1,
    updatedAt: 2,
  });
  try {
    const result = await quotedResolver({
      readBody: async () => {
        throw new Error('source-unavailable');
      },
      prepareReplyQuote: async () => {
        throw new Error('unexpected-reconversion');
      },
    })({ kind: 'reply', recordId: 'held-record' });
    expect(result.existingId).toBe('saved-reply');
    expect(result.fields).toEqual(fields);
  } finally {
    vi.mocked(findEmailPreparation).mockReturnValue(null);
  }
});
