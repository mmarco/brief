import { describe, expect, it, vi } from 'vitest';
import type { ComposeSession, ComposeFields } from '../../shared/web/emailCompose';
import { IpcArgumentError } from './registry';
import { registered } from './testing/registered';
import { createEmailComposeIpc, type EmailComposeIpcDeps } from './emailCompose';

const fields: ComposeFields = { to: 'ana@example.com', cc: '', bcc: '', subject: 'Dinner', markdown: '**At seven**' };
const session: ComposeSession = {
  composeId: 'c1',
  accountId: 'a1',
  provider: 'gmail',
  from: 'me@example.com',
  kind: 'new',
  target: { kind: 'new', accountId: 'a1' },
  fields,
  revision: 1,
  localSavedRevision: 1,
  providerSavedRevision: null,
  capabilities: {
    newMessage: true,
    reply: true,
    replyAll: true,
    forward: true,
    editDraft: true,
    unavailableReason: null,
  },
  attachments: [],
  status: {
    composeId: 'c1',
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: null,
    operationId: 'op1',
    state: 'local',
  },
  reused: false,
};

function harness() {
  const deps: EmailComposeIpcDeps = {
    open: vi.fn(async () => session),
    previewReply: vi.fn(async () => ({ to: 'ana@example.com', cc: '', subject: 'Re: Dinner', names: {} })),
    save: vi.fn(async () => session),
    flush: vi.fn(async () => session),
    send: vi.fn(async () => session),
    undo: vi.fn(async () => session),
    checkSent: vi.fn(async () => session),
    resolveConflict: vi.fn(async () => session),
    resolveImport: vi.fn(async () => session),
    cloneFrom: vi.fn(async () => session),
    close: vi.fn(async () => ({ kind: 'closed' as const, localSavedRevision: 1, providerSavedRevision: null })),
    discard: vi.fn(async () => ({ kind: 'discarded' as const })),
    abandon: vi.fn(async () => undefined),
    pickAttachments: vi.fn(async () => ({ session, refused: 0, unreadable: 0 })),
    removeAttachment: vi.fn(async () => session),
    accounts: vi.fn(async () => [{ accountId: 'a1', address: 'me@example.com', provider: 'gmail' as const }]),
    enableMailSending: vi.fn(async () => ({ allowed: true })),
    quitAnswer: vi.fn(),
  };
  return { call: registered(createEmailComposeIpc(deps)), deps };
}

describe('neutral email compose IPC', () => {
  it('passes only a local revision and Markdown fields to save', async () => {
    const { call, deps } = harness();
    await call('composeSave', 'c1', 1, fields);
    expect(deps.save).toHaveBeenCalledWith('c1', 1, fields);
  });

  it('refuses provider IDs, paths, HTML, extra keys and unbounded text before any operation', async () => {
    const { call, deps } = harness();
    for (const bad of [
      { ...fields, html: '<b>x</b>' },
      { ...fields, path: '/private/mail' },
      { ...fields, markdown: 'x'.repeat(1_048_577) },
      { ...fields, subject: 'x'.repeat(10_001) },
    ])
      await expect(async () => call('composeSave', 'c1', 1, bad)).rejects.toThrow(IpcArgumentError);
    for (const badId of ['/tmp/draft', 'https://example.com', 'native:123'])
      await expect(async () => call('composeSend', badId, 1)).rejects.toThrow(IpcArgumentError);
    await expect(async () => call('composeOpen', { kind: 'draft', recordId: 'r1', nativeId: '123' })).rejects.toThrow(
      IpcArgumentError,
    );
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('passes an exact conflict choice and revision while Check again uses only the held compose ID', async () => {
    const { call, deps } = harness();
    await call('composeResolveConflict', 'c1', 'keep-separate', 2);
    await call('composeCheckSent', 'c1');
    expect(deps.resolveConflict).toHaveBeenCalledWith('c1', 'keep-separate', 2);
    expect(deps.checkSent).toHaveBeenCalledWith('c1');
    await expect(async () => call('composeResolveConflict', 'c1', 'merge', 2)).rejects.toThrow(IpcArgumentError);
    await expect(async () => call('composeCheckSent', 'c1', 'provider-id')).rejects.toThrow(IpcArgumentError);
  });

  // Value: protects=the lossy-draft choice reaching main's service exactly; fails_when=the handler is missing, alters the
  // choice or revision, or forwards another choice; why_new=complete-uat-ws08-compose-sending 2.4 (D5); seam=none
  it('passes an exact import choice and revision to resolveImport', async () => {
    const { call, deps } = harness();
    await call('composeResolveImport', 'c1', 'convert', 2);
    await call('composeResolveImport', 'c1', 'separate', 3);
    expect(deps.resolveImport).toHaveBeenNthCalledWith(1, 'c1', 'convert', 2);
    expect(deps.resolveImport).toHaveBeenNthCalledWith(2, 'c1', 'separate', 3);
    await expect(async () => call('composeResolveImport', 'c1', 'continue', 2)).rejects.toThrow(IpcArgumentError);
    vi.mocked(deps.resolveImport).mockRejectedValueOnce(new Error('email-compose-import-choice-held'));
    await expect(call('composeResolveImport', 'c1', 'separate', 2)).rejects.toThrow('email-compose-import-choice-held');
    expect(deps.resolveImport).toHaveBeenCalledTimes(3);
  });

  it('preserves fixed recovery codes while hiding arbitrary provider error text', async () => {
    const { call, deps } = harness();
    vi.mocked(deps.save).mockRejectedValueOnce(new Error('email-compose-stale-draft'));
    await expect(call('composeSave', 'c1', 1, fields)).rejects.toThrow('email-compose-stale-draft');
    vi.mocked(deps.save).mockRejectedValueOnce(new Error('Draft subject: confidential'));
    await expect(call('composeSave', 'c1', 1, fields)).rejects.toThrow('compose-unavailable');
  });

  // Value: protects=the reply box's preview reaches main's grant-free preview with only a record id, and a draft parent
  // keeps its code so the box can move to the next older message; fails_when=the handler is missing, forwards another
  // shape, or masks email-compose-draft-parent as compose-unavailable; why_new=composeReplyPreview (edit-email-recipients
  // D4); seam=none
  it('previews reply recipients for a held record and keeps the draft-parent code', async () => {
    const { call, deps } = harness();
    expect(await call('composeReplyPreview', { kind: 'reply', recordId: 'r1' })).toEqual({
      to: 'ana@example.com',
      cc: '',
      subject: 'Re: Dinner',
      names: {},
    });
    expect(deps.previewReply).toHaveBeenCalledWith({ kind: 'reply', recordId: 'r1' });
    for (const bad of [{ kind: 'draft', recordId: 'r1' }, { kind: 'new', accountId: 'a1' }, { kind: 'reply' }])
      await expect(async () => call('composeReplyPreview', bad)).rejects.toThrow(IpcArgumentError);
    vi.mocked(deps.previewReply).mockRejectedValueOnce(new Error('email-compose-draft-parent'));
    await expect(call('composeReplyPreview', { kind: 'reply-all', recordId: 'r1' })).rejects.toThrow(
      'email-compose-draft-parent',
    );
    expect(deps.open).not.toHaveBeenCalled();
  });
});
