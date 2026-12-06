/**
 * src/mcp/sources.ts: a saved copy names the stored body format of the record it was built from
 * (preserve-source-formatting D3). The format is for the reader only. It is not part of the text Ask sends.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../db/index';
import { seedRecord } from '../db/rag/testing';
import { readRetrievalSource } from '../db/source/sourceRetrieval';
import {
  createChatWithFirstTurn,
  finishToolCall,
  getChat,
  insertAssistantMessage,
  insertToolCall,
} from '../db/ask/chats';
import type { SourceEntry } from '../shared/web/types';
import { sourceEntryFromRead } from './sources';

const NOW = Date.parse('2026-11-17T12:00:00Z');
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function entryOf(record: ReturnType<typeof seedRecord>): SourceEntry {
  const read = readRetrievalSource(db, record);
  if (!read) throw new Error('no read');
  return sourceEntryFromRead(read);
}

// Value: protects=a saved copy keeps the dialect of its record; fails_when=the entry drops the stored format;
// seam=sourceEntryFromRead over a live record read.
it('names the stored body format of the live record the entry is built from', () => {
  const chat = seedRecord(db, 'imessage', 'hello', {
    edit: (p) => {
      p.body = 'line one\nline two';
    },
  });
  const mail = seedRecord(db, 'gmail', 'html', {
    edit: (p) => {
      p.bodyFormat = 'html';
      p.body = '<p>Plan</p>';
    },
  });
  expect(entryOf(chat).bodyFormat).toBe('text');
  expect(entryOf(mail).bodyFormat).toBe('html');
});

// Value: protects=an old saved copy still loads and keeps its old reading; fails_when=a copy without the field
// fails to load, or gets a format it never had; seam=finishToolCall then getChat.
it('keeps the format on a saved copy, and loads an older copy without one', () => {
  const record = seedRecord(db, 'imessage', 'saved', {
    edit: (p) => {
      p.body = 'saved text';
    },
  });
  const earlier = seedRecord(db, 'imessage', 'older', {
    edit: (p) => {
      p.body = 'older text';
    },
  });
  const fresh = entryOf(record);
  // A copy saved before this change: the same entry without the field.
  const older: SourceEntry = { ...entryOf(earlier) };
  delete older.bodyFormat;
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'What did they say?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
  const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} }, NOW);
  finishToolCall(
    db,
    {
      toolCallId: call,
      ok: true,
      resultText: '{}',
      sent: [
        { entry: fresh, sentAs: 'whole' },
        { entry: older, sentAs: 'whole' },
      ],
    },
    NOW,
  );
  const items = getChat(db, chatId)!.items;
  const byId = new Map(items.map((i) => [i.contentId, i.entry]));
  expect(byId.get('imessage:saved')?.bodyFormat).toBe('text');
  expect(byId.get('imessage:older')).toBeDefined();
  expect(byId.get('imessage:older')?.bodyFormat).toBeUndefined();
  expect(byId.get('imessage:older')?.bodyMd).toBe('older text');
});
