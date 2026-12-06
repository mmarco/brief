/**
 * Migration 048 and the context snapshot a question is stored with
 * (benchmark-fast-ask-models D4): replayed verbatim, never sent to the renderer,
 * and absent for questions saved before this version.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index.js';
import { openAt } from '../testing/openAt.js';
import {
  appendUserTurn,
  contextSnapshots,
  createChatWithFirstTurn,
  getChat,
  insertAssistantMessage,
} from '../ask/chats.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempPath = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'brief-048-'));
  dirs.push(d);
  return join(d, 'brief.db');
};

describe('migration 048', () => {
  test('adds a nullable column; a question saved at 047 reads with no snapshot and replays unchanged', () => {
    const path = tempPath();
    const old = openAt(path, 47);
    old
      .prepare(
        `INSERT INTO chats (id,title,title_is_custom,created_at,last_active_at,head_message_id,draft,view_anchor_message_id)
      VALUES ('c1','Old',0,1,1,'u1','',NULL)`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO chat_messages (id,chat_id,parent_id,depth,role,content,status,citations_removed,created_at,updated_at)
      VALUES ('u1','c1',NULL,0,'user','An old question','complete',0,1,1)`,
      )
      .run();
    old.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT 1 FROM schema_migrations WHERE version=48').get()).toBeTruthy();
      expect(db.prepare("SELECT context_snapshot FROM chat_messages WHERE id='u1'").pluck().get()).toBeNull();
      expect(contextSnapshots(db, ['u1']).size).toBe(0);
      expect(getChat(db, 'c1')!.messages[0]!.content).toBe('An old question');
    } finally {
      db.close();
    }
  });
});

describe('context snapshots on questions', () => {
  test('first turn and follow-up store their own snapshot; answers carry none; the chat view does not expose it', () => {
    const db = open(':memory:');
    try {
      const { chatId, userMessageId: u1 } = createChatWithFirstTurn(
        db,
        { question: 'q1', contextSnapshot: '{"now":"day one"}' },
        1,
      );
      const { assistantMessageId: a1 } = insertAssistantMessage(db, { parentMessageId: u1 }, 2);
      const { userMessageId: u2 } = appendUserTurn(
        db,
        { chatId, parentMessageId: a1, question: 'q2', contextSnapshot: '{"now":"day two"}' },
        3,
      );
      const { userMessageId: u3 } = appendUserTurn(db, { chatId, parentMessageId: u2, question: 'q3' }, 4);
      const snaps = contextSnapshots(db, [u1, a1, u2, u3]);
      expect(Object.fromEntries(snaps)).toEqual({ [u1]: '{"now":"day one"}', [u2]: '{"now":"day two"}' });
      expect(JSON.stringify(getChat(db, chatId))).not.toContain('day one');
      expect(contextSnapshots(db, []).size).toBe(0);
    } finally {
      db.close();
    }
  });
});
