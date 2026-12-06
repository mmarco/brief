import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { NativeJournalEntry } from '../../db/email-compose/nativeJournal';
import type { AppleBinding } from '../../connectors/apple-mail/mail-writer';
import { ownsNativeComparison, verifiedNativeBodyText } from './appleMailBody';

const draft = { id: 'logical', accountId: 'account', generation: 3 };
const binding: AppleBinding = {
  provider: 'apple-mail',
  accountId: 'account',
  generation: 3,
  nativeAccountId: 'native',
  storeEpoch: '1:2',
  mailboxId: 'imap://native/Drafts',
  messageId: '42',
};
const entry: NativeJournalEntry = {
  operationId: 'save',
  draftId: draft.id,
  accountId: draft.accountId,
  generation: draft.generation,
  localRevision: 2,
  stage: 'candidate-created',
  candidate: binding,
  predecessor: null,
  movedBinding: null,
  at: 1,
};
const html = '<blockquote><p>Authored quote</p></blockquote><p><del>Strike</del></p>';
const text = '> Authored quote\n\nStrike';
const fingerprint = createHash('sha256')
  .update(JSON.stringify([html, text]))
  .digest('hex');
const prepared = { html, text, semanticFingerprint: fingerprint };

describe('native body proof from actual MIME', () => {
  it('owns only an exact journalled candidate or moved binding', () => {
    expect(ownsNativeComparison(draft, binding, [entry])).toBe(true);
    expect(ownsNativeComparison(draft, binding, [{ ...entry, candidate: null, predecessor: binding }])).toBe(false);
    expect(ownsNativeComparison(draft, binding, [{ ...entry, stage: 'prepared' }])).toBe(false);
    expect(ownsNativeComparison(draft, binding, [{ ...entry, draftId: 'other' }])).toBe(false);
    expect(ownsNativeComparison(draft, binding, [{ ...entry, accountId: 'other' }])).toBe(false);
    expect(ownsNativeComparison(draft, binding, [{ ...entry, generation: 4 }])).toBe(false);
    const moved = { ...binding, mailboxId: 'imap://native/Trash', messageId: '43' };
    expect(ownsNativeComparison(draft, moved, [{ ...entry, stage: 'predecessor-retired', movedBinding: moved }])).toBe(
      true,
    );
  });
  it.each([
    { accountId: 'other' },
    { generation: 4 },
    { nativeAccountId: 'other' },
    { storeEpoch: '2:3' },
    { mailboxId: 'imap://native/Other' },
    { messageId: '43' },
  ])('rejects mismatched binding %j', (changed) => {
    expect(ownsNativeComparison(draft, { ...binding, ...changed }, [entry])).toBe(false);
  });
  it('retains prepared text only after exact actual authored HTML proof', () => {
    const proof = {
      owned: true,
      comparisonHtml: html,
      rawHtml: `raw ${html}`,
      sourceSha256: 'source',
      prepared,
      committed: null,
    };
    expect(verifiedNativeBodyText(proof)).toBe('> Authored quote\n\nStrike');
    expect(verifiedNativeBodyText({ ...proof, owned: false })).toBeNull();
    expect(verifiedNativeBodyText({ ...proof, comparisonHtml: '<p>Quote removed</p>' })).toBeNull();
    expect(verifiedNativeBodyText({ ...proof, prepared: { ...prepared, semanticFingerprint: 'wrong' } })).toBeNull();
  });
  it('retains committed text only while actual raw MIME and the verified fingerprint are unchanged', () => {
    const rawHtml = `raw ${html}`;
    const committed = {
      message: { ...prepared, html: rawHtml },
      revision: { provider: 'apple-mail' as const, token: 'source', semanticFingerprint: fingerprint },
    };
    const proof = { owned: true, comparisonHtml: html, rawHtml, sourceSha256: 'source', prepared: null, committed };
    expect(verifiedNativeBodyText(proof)).toBe('> Authored quote\n\nStrike');
    expect(verifiedNativeBodyText({ ...proof, sourceSha256: 'external-edit' })).toBeNull();
    expect(verifiedNativeBodyText({ ...proof, rawHtml: rawHtml + '<p>External</p>' })).toBeNull();
    expect(verifiedNativeBodyText({ ...proof, comparisonHtml: html + '<p>External</p>' })).toBeNull();
    expect(
      verifiedNativeBodyText({
        ...proof,
        committed: { ...committed, message: { ...committed.message, text: 'stale' } },
      }),
    ).toBeNull();
  });
});
