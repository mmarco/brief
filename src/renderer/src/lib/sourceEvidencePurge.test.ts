import { describe, expect, it } from 'vitest';
import { PURGED_IDS_KEPT, accumulatePurges, purgeChatView, purgeReaches } from './sourceEvidencePurge.js';
import type { ChatView, ContextItem } from '../../../shared/web/types.js';

const item = (id: string, recordId: string, accountId: string): ContextItem =>
  ({
    id,
    chatId: 'c',
    messageId: 'u',
    contentId: recordId,
    reference: { kind: 'source', source: 'gmail', accountId, recordId },
    entry: {
      contentId: recordId,
      source: 'gmail',
      context: 'personal',
      timestamp: 3,
      title: `title ${recordId}`,
      threadId: 't',
      bodyStatus: 'ok',
      deepLink: 'https://mail.example/x',
      participants: [{ name: 'Ana', identifiers: ['ana@example.com'] }],
      metadataLines: ['Label: x'],
      attachmentFacts: { coverage: 'complete', attachments: [] },
      topics: [],
      bodyMd: `body ${recordId}`,
    },
    origin: 'retrieval',
    attachedAt: 1,
    sourceRemoved: false,
    toolCallId: 't1',
    sentAs: 'snippet',
  }) as ContextItem;
const view = (): ChatView =>
  ({
    chat: { id: 'c' },
    messages: [{ id: 'a', content: 'Answer quoting body r1' }],
    items: [item('i1', 'r1', 'acc-a'), item('i2', 'r2', 'acc-b')],
    toolCalls: [
      { id: 't1', recordIds: ['r1', 'r2'], resultText: 'body r1 body r2', status: 'ok' },
      { id: 't2', recordIds: ['r2'], resultText: 'body r2', status: 'ok' },
    ],
  }) as unknown as ChatView;

describe('purgeChatView', () => {
  it('drops an account Delete’s evidence by the copies’ account, leaves others and the answer untouched', () => {
    const before = view();
    const after = purgeChatView(before, { recordIds: [], accountIds: ['acc-a'] });
    expect(after.items[0]).toMatchObject({ lifecycle: 'deleted-from-brief', entry: { title: null, bodyMd: '' } });
    expect(JSON.stringify(after.items[0])).not.toMatch(/Ana|Label|mail\.example|body r1/);
    expect(after.items[1]).toBe(before.items[1]);
    expect(after.toolCalls[0]).toMatchObject({ resultText: null, purgedRecordIds: ['r1'] });
    expect(after.toolCalls[1]).toBe(before.toolCalls[1]);
    expect(after.messages).toBe(before.messages);
  });

  it('returns the same view when nothing it holds is reached', () => {
    const before = view();
    expect(purgeChatView(before, { recordIds: ['other'], accountIds: ['acc-z'] })).toBe(before);
    expect(purgeReaches({ recordIds: ['r'], accountIds: [] }, 'r')).toBe(true);
    expect(purgeReaches({ recordIds: [], accountIds: ['a'] }, 'r', null)).toBe(false);
  });
});

describe('accumulatePurges', () => {
  it('keeps each ID once and only the most recent ones, so a long session stays bounded', () => {
    let seen = { recordIds: [] as string[], accountIds: [] as string[] };
    seen = accumulatePurges(seen, { recordIds: ['a', 'b'], accountIds: ['x'] });
    seen = accumulatePurges(seen, { recordIds: ['b', 'c'], accountIds: ['x'] });
    expect(seen).toEqual({ recordIds: ['a', 'b', 'c'], accountIds: ['x'] });
    const many = Array.from({ length: PURGED_IDS_KEPT + 10 }, (_, i) => `r${i}`);
    seen = accumulatePurges(seen, { recordIds: many, accountIds: [] });
    expect(seen.recordIds).toHaveLength(PURGED_IDS_KEPT);
    expect(seen.recordIds.at(-1)).toBe(`r${PURGED_IDS_KEPT + 9}`);
    expect(purgeReaches(seen, 'a')).toBe(false);
    expect(purgeReaches(seen, `r${PURGED_IDS_KEPT + 9}`)).toBe(true);
  });
});
