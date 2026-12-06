import { describe, expect, it } from 'vitest';
import { acceptAskSend, editAskDraft, emptyAskSnapshot } from './askNavigationState.js';

describe('Ask visit snapshot', () => {
  it('consumes only the draft revision that was sent, including identical newer text', () => {
    const sent = editAskDraft(emptyAskSnapshot(null), 'Where?');
    expect(acceptAskSend(sent, sent.draftRevision, 'c1').draft).toBe('');
    const newer = editAskDraft(sent, 'Where?');
    expect(acceptAskSend(newer, sent.draftRevision, 'c1')).toMatchObject({
      chatId: 'c1',
      draft: 'Where?',
      draftRevision: newer.draftRevision,
    });
  });
});
