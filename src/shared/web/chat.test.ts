import { describe, expect, it } from 'vitest';
import { CHAT_CAPABILITIES, conversationHref, validConversationRef, validRecipient } from './chat';

describe('source conversation identity', () => {
  it('binds native identity to its exact source account and rejects unknown sources and malformed targets', () => {
    const ref = { source: 'slack', accountId: 'workspace-user', nativeConversationId: 'C123' };
    expect(validConversationRef(ref, { id: 'workspace-user', source: 'slack' })).toBe(true);
    expect(validConversationRef(ref, { id: 'other-user', source: 'slack' })).toBe(false);
    expect(validConversationRef(ref, { id: 'workspace-user', source: 'whatsapp' })).toBe(false);
    expect(validConversationRef({ ...ref, source: 'zoom' })).toBe(false);
    expect(validConversationRef({ ...ref, nativeConversationId: '../private' })).toBe(false);
    expect(validConversationRef({ ...ref, source: 'imessage', nativeConversationId: 'chat\nother' })).toBe(false);
    expect(CHAT_CAPABILITIES.whatsapp.discussions).toBe(false);
    expect(CHAT_CAPABILITIES.slack.sending).toBe(true);
    expect(CHAT_CAPABILITIES.whatsapp.sending).toBe(true);
    expect(CHAT_CAPABILITIES.imessage.sending).toBe(false);
    // add-emoji-reactions-and-picker D2: Slack and WhatsApp take reactions; iMessage gets no reaction control.
    expect(CHAT_CAPABILITIES.slack.reactions).toBe(true);
    expect(CHAT_CAPABILITIES.whatsapp.reactions).toBe(true);
    expect(CHAT_CAPABILITIES.imessage.reactions).toBe(false);
  });
  it('encodes source-native URLs and validates recipients without changing legacy Ask identity', () => {
    const href = conversationHref({ source: 'whatsapp', accountId: 'a', nativeConversationId: '123@g.us' }, 'record:1');
    expect(href).toBe('/chat/conversation/a/123%40g.us?source=whatsapp&message=record%3A1');
    const recipient = {
      source: 'imessage' as const,
      accountId: 'a',
      nativeId: '+14155550000',
      kind: 'phone' as const,
      label: 'A',
      contactId: null,
    };
    expect(validRecipient(recipient, { id: 'a', source: 'imessage' })).toBe(true);
    expect(validRecipient(recipient, { id: 'b', source: 'imessage' })).toBe(false);
  });
});
