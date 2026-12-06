import { describe, expect, it } from 'vitest';
import type { SourceKind } from '../../../shared/web/sourceDescriptors.js';
import type { ContextItem } from '../../../shared/web/types.js';
import { askReadSummary } from './askReadSummary.js';

let next = 0;
function copy(source: SourceKind, recordId: string): ContextItem {
  next += 1;
  const contentId = `content-${source}-${recordId}`;
  return {
    id: `item-${next}`,
    chatId: 'chat-1',
    messageId: 'answer-1',
    contentId,
    reference: { kind: 'source', source, accountId: 'acct', recordId },
    entry: {
      contentId,
      source,
      context: 'personal',
      timestamp: 1,
      title: null,
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: '',
    },
    origin: 'retrieval',
    attachedAt: 1,
    sourceRemoved: false,
    toolCallId: `call-${next}`,
    sentAs: 'whole',
  };
}

describe('askReadSummary', () => {
  it('mixed sources', () => {
    const items = [
      copy('slack', 's1'),
      copy('gmail', 'g1'),
      copy('gmail', 'g2'),
      copy('gmail', 'g3'),
      copy('gmail', 'g4'),
    ];
    expect(askReadSummary(items)).toBe('Read 4 Gmail messages · 1 Slack message');
  });

  it('names each kind with its noun', () => {
    const items = [
      copy('google-calendar', 'e1'),
      copy('apple-notes', 'n1'),
      copy('obsidian', 'n2'),
      copy('google-drive', 'f1'),
      copy('apple-contacts', 'c1'),
      copy('imessage', 'm1'),
    ];
    expect(askReadSummary(items)).toBe(
      'Read 1 Google Calendar event · 1 Apple Notes note · 1 Obsidian note · 1 Google Drive file · 1 Apple Contacts card · 1 Messages message',
    );
  });

  it('singular', () => {
    expect(askReadSummary([copy('gmail', 'g1')])).toBe('Read 1 Gmail message');
  });

  it('empty returns null', () => {
    expect(askReadSummary([])).toBeNull();
  });

  it('same record twice counts once', () => {
    expect(askReadSummary([copy('gmail', 'g1'), copy('gmail', 'g1'), copy('slack', 's1')])).toBe(
      'Read 1 Gmail message · 1 Slack message',
    );
  });
});
