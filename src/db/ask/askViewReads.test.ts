import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly } from '../index';
import { createChatWithFirstTurn, getChat } from './chats';
import { answerRead } from '../../main/workers/reader-protocol';

it('reads the saved head branch and bounded sidebar from a readonly connection', () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-ask-view-reader-'));
  const path = join(profile, 'brief.db');
  const db = open(path);
  try {
    const { chatId } = createChatWithFirstTurn(db, { question: 'Saved question' }, 100);
    const reader = openReadOnly(path);
    try {
      expect(answerRead(reader, { type: 'read', id: 1, name: 'getChat', args: [chatId] })).toEqual({
        type: 'result',
        id: 1,
        value: getChat(db, chatId),
      });
      expect(answerRead(reader, { type: 'read', id: 2, name: 'listChats', args: [{ cursor: null }] })).toMatchObject({
        type: 'result',
        id: 2,
        value: { rows: [{ id: chatId }], nextCursor: null },
      });
      expect(() => reader.prepare('DELETE FROM chats').run()).toThrow(/readonly/);
    } finally {
      reader.close();
    }
  } finally {
    db.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
