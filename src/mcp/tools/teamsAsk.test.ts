import { connectTeamsAccount, disconnectTeamsAccount } from '../../db/teams/teamsSourceAccounts';
import { it, expect } from 'vitest';
import { open } from '../../db';
import { TeamsStore } from '../../db/teams/store';
import { setAccountMode } from '../../db/accountMode';
import {
  createChatWithFirstTurn,
  insertAssistantMessage,
  insertToolCall,
  finishToolCall,
  getToolCall,
} from '../../db/ask/chats';
import { resolveAskThreadTarget } from '../../db/ask/askThreadReader';
import { toolDeps, fakeRetrieval, getRecord } from './testing';
import { search } from './search';
import { indexAll } from '../../db/rag/testing';
import { runRagSearch } from '../../db/rag/search';

it('searches Teams without writes, cites the exact reply and withdraws stale evidence', async () => {
  const db = open(':memory:');
  try {
    const accountKey = 'tenant:alex@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
      accountKey,
      'alex@example.org',
      'tenant',
    );
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
    const store = new TeamsStore(db, accountKey);
    const reply = {
      id: 'answer',
      conversation: 'c',
      author: 'a',
      body: 'launch window Friday',
      sentAt: 42,
      revision: 2,
      parent: 'root',
      deleted: false,
      files: [],
      mentions: [],
      reactions: [],
    };
    store.commit({
      accountKey,
      stream: 'history',
      previous: null,
      next: '1',
      conversations: [{ id: 'c', kind: 'channel', name: 'Design', teamId: 't' }],
      messages: [reply],
    });
    await indexAll(db);
    const engine = fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null));
    const deps = {
      ...toolDeps(db, engine),
      meetings: { at: 100, zone: 'UTC', expand: false, intent: 'unresolved' as const },
    };
    const out = await search(deps, { query: 'window' });
    if (!out.ok) throw Error('no response');
    expect(out.sent).toHaveLength(1);
    const id = out.sent[0]!.entry.contentId;
    expect(id).toMatch(/^teams:/);
    expect(JSON.stringify(out.data)).not.toContain(accountKey);
    expect((await getRecord(deps, { id })).ok).toBe(true);
    const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'when?' });
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId });
    const toolCallId = insertToolCall(db, {
      messageId: assistantMessageId,
      seq: 0,
      name: 'search',
      arguments: { query: 'window' },
    });
    finishToolCall(db, { toolCallId, ok: true, resultText: JSON.stringify(out.data), sent: out.sent });
    const itemId = db
      .prepare('SELECT id FROM chat_context_items WHERE tool_call_id=?')
      .pluck()
      .get(toolCallId) as string;
    const resolve = () => resolveAskThreadTarget(db, { chatId, itemId, headMessageId: assistantMessageId });
    expect(resolve()).toMatchObject({
      kind: 'teams',
      target: {
        messages: expect.arrayContaining([expect.objectContaining({ id: 'answer', body: 'launch window Friday' })]),
        message: 'answer',
        parent: 'root',
        conversation: 'c',
      },
    });
    setAccountMode(db, 'personal');
    expect((await getRecord(deps, { id })).ok).toBe(false);
    expect(resolve().kind).toBe('unavailable');
    expect(JSON.stringify(getToolCall(db, toolCallId))).not.toContain('launch window');
    setAccountMode(db, 'all');
    connectTeamsAccount(db, accountKey);
    disconnectTeamsAccount(db, accountKey, 'keep');
    db.exec("DELETE FROM browser_accounts WHERE provider='microsoft'");
    const retained = await search(deps, { query: 'window' });
    if (!retained.ok) throw Error('no retained message');
    expect(retained.sent).toHaveLength(1);
    expect(resolve().kind).toBe('teams');
    store.commit({
      accountKey,
      stream: 'history',
      previous: '1',
      next: '2',
      conversations: [],
      messages: [{ ...reply, body: 'new', revision: 3 }],
    });
    expect(resolve().kind).toBe('unavailable');
    expect(JSON.stringify(getToolCall(db, toolCallId))).not.toContain('launch window');
    expect(db.prepare('SELECT count(*) FROM teams_attempts').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

// Value: protects=one search path and one citation form for a Teams message (unify-teams-shared-surfaces 7.2);
// fails_when=a structured filter or get_record by record id cites the record ID, so the Ask thread cannot open it, or
// Search or Ask return the message twice; why_new=group 3 put Teams in the shared index beside the Teams search leg;
// seam=the retrieval engine (lexical over the shared index)
it('returns a Teams message once to Search and once to Ask, always under its Teams citation', async () => {
  const db = open(':memory:');
  try {
    const accountKey = 'tenant:alex@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
      accountKey,
      'alex@example.org',
      'tenant',
    );
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
    new TeamsStore(db, accountKey).commit({
      accountKey,
      stream: 'history',
      previous: null,
      next: '1',
      conversations: [{ id: 'c', kind: 'channel', name: 'Design', teamId: 't' }],
      messages: [
        {
          id: 'answer',
          conversation: 'c',
          author: 'a',
          body: 'launch window Friday',
          sentAt: 42,
          revision: 2,
          parent: 'root',
          deleted: false,
          files: [],
          mentions: [],
          reactions: [],
        },
      ],
    });
    await indexAll(db);
    const recordId = db.prepare('SELECT record_id FROM teams_messages').pluck().get() as string;
    const citation = db.prepare('SELECT citation_id FROM teams_citations').pluck().get() as string;
    // Search: the shared index holds the message once.
    expect(runRagSearch(db, 'window', 8, 'lexical', null).hits.map((h) => h.recordId)).toEqual([recordId]);
    const engine = fakeRetrieval((request) =>
      runRagSearch(db, request.query, request.k ?? 8, 'lexical', null, undefined, false, request.scope),
    );
    const deps = toolDeps(db, engine);
    // Each answer saves the record as its own context item, and the Ask thread opens it from there.
    const opens = (out: Awaited<ReturnType<typeof search>>, name: string) => {
      if (!out.ok) throw Error('no response');
      const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'when?' });
      const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId });
      const toolCallId = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name, arguments: {} });
      finishToolCall(db, { toolCallId, ok: true, resultText: JSON.stringify(out.data), sent: out.sent });
      const itemId = db
        .prepare('SELECT id FROM chat_context_items WHERE tool_call_id=?')
        .pluck()
        .get(toolCallId) as string;
      return resolveAskThreadTarget(db, { chatId, itemId, headMessageId: assistantMessageId }).kind;
    };
    for (const args of [{ query: 'window' }, { query: 'window', sources: ['teams' as const] }]) {
      const out = await search(deps, args);
      if (!out.ok) throw Error('no response');
      expect(out.sent.map((s) => s.entry.contentId)).toEqual([citation]);
      expect((out.data as { records: Array<{ id: string }> }).records.map((r) => r.id)).toEqual([citation]);
      expect(opens(out, 'search')).toBe('teams');
    }
    for (const id of [citation, recordId]) {
      const out = await getRecord(deps, { id });
      if (!out.ok) throw Error('no record');
      expect(out.sent.map((s) => s.entry.contentId)).toEqual([citation]);
      expect((out.data as { id: string; text: string }).id).toBe(citation);
      expect((out.data as { text: string }).text).toBe('launch window Friday');
      expect(opens(out, 'get_record')).toBe('teams');
    }
  } finally {
    db.close();
  }
});

// unify-teams-shared-surfaces: the shared index also holds Teams records. Ask lists each message once, under the
// Teams citation that Ask has always handed out.
it('lists a Teams message once when the shared index also holds it', async () => {
  const db = open(':memory:');
  try {
    const accountKey = 'tenant:alex@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
      accountKey,
      'alex@example.org',
      'tenant',
    );
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
    new TeamsStore(db, accountKey).commit({
      accountKey,
      stream: 'history',
      previous: null,
      next: '1',
      conversations: [{ id: 'c', kind: 'channel', name: 'Design', teamId: 't' }],
      messages: [
        {
          id: 'answer',
          conversation: 'c',
          author: 'a',
          body: 'launch window Friday',
          sentAt: 42,
          revision: 2,
          parent: 'root',
          deleted: false,
          files: [],
          mentions: [],
          reactions: [],
        },
      ],
    });
    await indexAll(db);
    const engine = fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null));
    const deps = toolDeps(db, engine);
    const out = await search(deps, { query: 'window' });
    if (!out.ok) throw Error('no response');
    expect(out.sent.map((s) => s.entry.contentId)).toEqual([expect.stringMatching(/^teams:/)]);
    expect((out.data as { records: unknown[] }).records).toHaveLength(1);
  } finally {
    db.close();
  }
});
