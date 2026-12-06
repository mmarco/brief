import { describe, expect, it } from 'vitest';
import { createAskHandlers } from './askHandlers';
import { createRuntime } from './runtime';
import { createWorkspace } from './workspace';

describe('sandbox Ask session', () => {
  it('saves a Contact-scoped answer with exact citations from several channels', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/ask', () => {});
    const handlers = createAskHandlers(workspace, runtime);
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What is the latest with Anna on Q3 pricing?',
      contactId: 'sandbox-contact-anna',
    });
    const chat = await handlers.getChat!(sent.chatId);
    expect(chat?.chat.contactId).toBe('sandbox-contact-anna');
    expect(chat?.items.map((item) => item.contentId)).toEqual(
      expect.arrayContaining(['sandbox-pricing-anna-email', 'sandbox-pricing-anna-slack', 'sandbox-offsite-event']),
    );
    expect(chat?.messages.at(-1)?.content).toContain('{{cite:content:sandbox-pricing-anna-email}}');
  });

  it('keeps the question and answer but purges a deleted citation copy', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/ask', () => {});
    const handlers = createAskHandlers(workspace, runtime);
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    runtime.write('removedRecordIds', ['sandbox-pricing-drive']);
    const chat = await handlers.getChat!(sent.chatId);
    expect(chat?.messages).toHaveLength(2);
    const deleted = chat?.items.find((item) => item.contentId === 'sandbox-pricing-drive');
    expect(deleted?.sourceRemoved).toBe(true);
    expect(deleted?.entry.bodyMd).toBe('');
    expect(deleted?.lifecycle).toBe('deleted-from-brief');
  });

  it('switches regenerated answer siblings and keeps each saved branch', async () => {
    const handlers = createAskHandlers(
      createWorkspace(),
      createRuntime(null, '/branches', () => {}),
    );
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    const regenerated = await handlers.askRegenerate!({ userMessageId: sent.userMessageId });
    const newer = await handlers.getChat!(sent.chatId);
    expect(newer?.chat.headMessageId).toBe(regenerated.assistantMessageId);
    const older = await handlers.switchBranch!({
      chatId: sent.chatId,
      messageId: regenerated.assistantMessageId,
      delta: -1,
    });
    expect(older?.chat.headMessageId).toBe(sent.assistantMessageId);
    expect(older?.items.map((item) => item.contentId)).toEqual(newer?.items.map((item) => item.contentId));
  });

  it('retains all sibling choices after repeated regeneration', async () => {
    const handlers = createAskHandlers(
      createWorkspace(),
      createRuntime(null, '/many-branches', () => {}),
    );
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    await handlers.askRegenerate!({ userMessageId: sent.userMessageId });
    const third = await handlers.askRegenerate!({ userMessageId: sent.userMessageId });
    const current = await handlers.getChat!(sent.chatId);
    expect(current?.messages.at(-1)?.siblingIndex).toBe(2);
    expect(current?.messages.at(-1)?.siblingCount).toBe(3);
    const second = await handlers.switchBranch!({
      chatId: sent.chatId,
      messageId: third.assistantMessageId,
      delta: -1,
    });
    expect(second?.messages.at(-1)?.siblingIndex).toBe(1);
    const first = await handlers.switchBranch!({
      chatId: sent.chatId,
      messageId: second!.chat.headMessageId!,
      delta: -1,
    });
    expect(first?.chat.headMessageId).toBe(sent.assistantMessageId);
  });

  it('refuses an unrelated record override on a saved citation', async () => {
    const handlers = createAskHandlers(
      createWorkspace(),
      createRuntime(null, '/anchors', () => {}),
    );
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What is the latest with Anna on Q3 pricing?',
    });
    const chat = await handlers.getChat!(sent.chatId);
    const item = chat!.items.find((source) => source.contentId === 'sandbox-pricing-anna-email')!;
    const target = await handlers.resolveAskThreadTarget!({
      chatId: sent.chatId,
      itemId: item.id,
      headMessageId: chat!.chat.headMessageId!,
      recordId: 'sandbox-refund-outlook',
    });
    expect(target.kind).toBe('unavailable');
  });

  it('does not cite removed evidence in a newly regenerated answer', async () => {
    const runtime = createRuntime(null, '/regenerate-purge', () => {});
    const handlers = createAskHandlers(createWorkspace(), runtime);
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    runtime.write('removedRecordIds', ['sandbox-pricing-drive']);
    await handlers.askRegenerate!({ userMessageId: sent.userMessageId });
    const chat = await handlers.getChat!(sent.chatId);
    expect(chat?.messages.at(-1)?.content).not.toContain('{{cite:content:sandbox-pricing-drive}}');
  });

  it('keeps a purged saved copy redacted after an account reconnects', async () => {
    const runtime = createRuntime(null, '/purge-reconnect', () => {});
    const handlers = createAskHandlers(createWorkspace(), runtime);
    const sent = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    runtime.emit('onSourceEvidencePurged', { recordIds: [], accountIds: ['sandbox-google-drive'] });
    runtime.write('removedAccountIds', [] as string[]);
    const chat = await handlers.getChat!(sent.chatId);
    const deleted = chat?.items.find((item) => item.contentId === 'sandbox-pricing-drive');
    expect(deleted?.entry.bodyMd).toBe('');
    expect(deleted?.lifecycle).toBe('deleted-from-brief');
    const fresh = await handlers.askSend!({
      chatId: null,
      parentMessageId: null,
      question: 'What was the Q3 paid tier decision?',
    });
    const restored = (await handlers.getChat!(fresh.chatId))?.items.find(
      (item) => item.contentId === 'sandbox-pricing-drive',
    );
    expect(restored?.sourceRemoved).toBe(false);
    expect(restored?.entry.bodyMd).toContain('$18');
  });
});
