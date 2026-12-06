import { expect, it } from 'vitest';
import type { ChatDraft, ChatDraftTarget, SourceConversationRef } from '../../../shared/web/chat';
import { chatDestinationLabel } from './chatDestinationLabel';

const ref: SourceConversationRef = {
  source: 'imessage',
  accountId: 'account',
  nativeConversationId: 'iMessage;+;family',
};
const target: ChatDraftTarget = { ...ref, parentId: null, recipients: [] };
const draft: ChatDraft = { ...target, id: 'draft', body: 'Unsent', revision: 1, createdAt: 1, updatedAt: 1, files: [] };

it.each([
  ['group', ref, 'Family', 'Family'],
  ['direct', ref, 'Alice Chen', 'Alice Chen'],
  ['foreign source', { ...ref, source: 'slack' as const }, 'Foreign', ref.nativeConversationId],
  ['foreign account', { ...ref, accountId: 'other' }, 'Foreign', ref.nativeConversationId],
  ['foreign native id', { ...ref, nativeConversationId: 'other' }, 'Foreign', ref.nativeConversationId],
  ['empty label', ref, '  ', ref.nativeConversationId],
])('uses only bound canonical metadata: %s', (_name, conversation, label, expected) => {
  const before = structuredClone({ target, draft, conversation, label });
  expect(chatDestinationLabel(target, draft, { conversation, label })).toBe(expected);
  expect({ target, draft, conversation, label }).toEqual(before);
});
it('rejects a late label when the active draft target changed', () => {
  expect(
    chatDestinationLabel(target, { ...draft, accountId: 'new-account' }, { conversation: ref, label: 'Family' }),
  ).toBe(ref.nativeConversationId);
});
it('keeps the exact reviewed new-direct address', () => {
  const direct: ChatDraft = {
    ...draft,
    nativeConversationId: null,
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address: '+14155550100' },
      service: 'sms',
      directApproved: true,
    },
  };
  expect(
    chatDestinationLabel({ ...target, nativeConversationId: null }, direct, { conversation: ref, label: 'Family' }),
  ).toBe('+14155550100');
});
it('uses bound metadata before saving and truthful fallback without metadata', () => {
  expect(chatDestinationLabel(target, null, { conversation: ref, label: ' Family ' })).toBe('Family');
  expect(chatDestinationLabel(target, draft, null)).toBe(ref.nativeConversationId);
  expect(chatDestinationLabel({ ...target, nativeConversationId: null }, null, null)).toBe('Choose one destination');
  expect(chatDestinationLabel(target, draft, { conversation: ref, label: 'New canonical name' })).toBe(
    'New canonical name',
  );
  expect(draft.nativeConversationId).toBe(ref.nativeConversationId);
});
