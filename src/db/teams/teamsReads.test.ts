import { setTeamsConversationAttention } from './teamsAttention';
import { getChatNavigation, setChatNavigation } from '../chat/chatLocalState';
import { expect, it } from 'vitest';
import { setAccountMode } from '../accountMode';
import { open } from '../index';
import { TeamsStore } from './store';
import { readTeamsView } from './teamsReads';
it('keeps replies in the correct thread and hides lost channels and deleted text', () => {
  const db = open(':memory:');
  try {
    const key = 'tenant:a@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(key, 'a@example.org', 'tenant');
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(key);
    const store = new TeamsStore(db, key);
    const msg = {
      id: 'p',
      conversation: 'c',
      author: 'ada',
      body: 'Launch',
      sentAt: 1,
      revision: 1,
      parent: null,
      deleted: false,
      mentions: [],
      files: [],
      reactions: [],
    };
    store.commit({
      accountKey: key,
      stream: 'c',
      previous: null,
      next: '1',
      conversations: [
        { kind: 'channel', private: true, teamId: 't', id: 'c', name: 'Design', members: [{ id: 'ada', name: 'Ada' }] },
      ],
      messages: [
        msg,
        { ...msg, id: 'r', parent: 'p', sentAt: 2, body: 'Answer' },
        { ...msg, id: 'd', deleted: true, body: 'hidden' },
      ],
    });
    const input = { account: key, conversation: 'c' };
    setTeamsConversationAttention(db, key, 'c', 'never', 3);
    const view = readTeamsView(db, input);
    expect(view.attention).toBe('never');
    expect(view.participants).toMatchObject({ complete: false, members: [{ name: 'Ada', contactId: null }] });
    expect(readTeamsView(db, { ...input, account: 'other' }).participants).toBeUndefined();
    expect(view.conversations[0]?.private).toBe(true);
    expect(view.messages).toMatchObject([
      { body: 'Launch', author: 'Ada', replies: 1, thread: { held: 1, people: ['Ada'], lastReplyAt: 2 } },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/Answer|hidden/);
    expect(readTeamsView(db, { ...input, root: 'p' }).messages.map((m) => m.body)).toEqual(['Launch', 'Answer']);
    expect(readTeamsView(db, { ...input, account: 'other' }).messages).toEqual([]);
    expect(readTeamsView(db, { ...input, query: 'missing' }).conversations).toEqual([]);
    setAccountMode(db, 'personal');
    expect(readTeamsView(db, input)).toMatchObject({ accounts: [], conversations: [], messages: [] });
    setAccountMode(db, 'work');
    expect(readTeamsView(db, input).messages).toHaveLength(1);
    db.prepare('UPDATE browser_accounts SET updated_at=1 WHERE account_key=?').run(key);
    store.commit({
      accountKey: key,
      stream: 'more',
      previous: null,
      next: '1',
      conversations: Array.from({ length: 50 }, (_, i) => ({ id: 'd' + i, kind: 'direct', name: 'Chat ' + i })),
      messages: Array.from({ length: 26 }, (_, i) => ({ ...msg, id: 'new' + i, sentAt: 10 })),
    });
    setChatNavigation(db, { mode: 'chat', sources: ['teams'], hiddenAccountIds: [] });
    expect(getChatNavigation(db).sources).toEqual(['teams']);
    const recent = readTeamsView(db, { catalog: 'recent' });
    expect(recent.conversations).toMatchObject([{ id: 'c', private: true, account: key, newest: 10 }]);
    store.commit({
      accountKey: key,
      stream: 'directs',
      previous: null,
      next: '1',
      conversations: [],
      messages: Array.from({ length: 16 }, (_, i) => ({ ...msg, conversation: 'd' + i, sentAt: 100 + i })),
    });
    const limited = readTeamsView(db, { catalog: 'recent' });
    expect(limited.conversations).toHaveLength(15);
    expect(limited.conversations[0]?.id).toBe('d15');
    expect(limited.conversations.at(-1)?.id).toBe('d1');
    expect(
      readTeamsView(db, { account: key, catalog: 'all', query: 'CHAT 49' }).conversations.map((c) => c.id),
    ).toEqual(['d49']);
    expect(readTeamsView(db, { account: key, catalog: 'all', query: '%' }).conversations).toEqual([]);
    const all = readTeamsView(db, { catalog: 'all' });
    expect(all.conversations).toHaveLength(50);
    expect(all.more).toBe(true);
    const last = readTeamsView(db, { catalog: 'all', after: all.next });
    expect(last.conversations).toHaveLength(1);
    expect(
      readTeamsView(db, { account: key, conversation: last.conversations[0]!.id, direct: true }).conversations[0]?.id,
    ).toBe(last.conversations[0]!.id);
    const first = readTeamsView(db, input);
    expect(first.messages).toHaveLength(25);
    expect(first.older).toBe(true);
    expect(first.more).toBe(true);
    expect(readTeamsView(db, { account: key, after: first.conversations.at(-1)!.id }).conversations).toHaveLength(1);
    const { id, sentAt } = first.messages[0]!;
    const older = readTeamsView(db, { ...input, before: { id, sentAt } });
    expect(older.older).toBe(false);
    expect(new Set([...first.messages, ...older.messages].map((row) => row.id)).size).toBe(27);
    store.commit({
      accountKey: key,
      stream: 'replies',
      previous: null,
      next: '1',
      conversations: [],
      messages: Array.from({ length: 27 }, (_, i) => ({ ...msg, id: 'reply' + i, parent: 'p', sentAt: i + 20 })),
    });
    expect(readTeamsView(db, { ...input, root: 'p', around: 'r' }).messages.map((m) => m.id)).toContain('r');
    expect(readTeamsView(db, { ...input, root: 'p', around: 'missing' }).messages).toEqual([]);
    const thread = readTeamsView(db, { ...input, root: 'p' });
    expect(thread.messages[0]?.id).toBe('p');
    expect(thread.older).toBe(true);
    const edge = thread.messages[1]!;
    const earlier = readTeamsView(db, { ...input, root: 'p', before: { id: edge.id, sentAt: edge.sentAt } });
    expect(earlier.messages[0]?.id).toBe('p');
    expect(new Set([...thread.messages, ...earlier.messages].map((row) => row.id)).size).toBe(29);
    expect(earlier.older).toBe(false);
    store.commit({
      accountKey: key,
      stream: 'c',
      previous: '1',
      next: '2',
      conversations: [],
      messages: [],
      accessLost: ['c'],
    });
    expect(readTeamsView(db, input).messages).toEqual([]);
  } finally {
    db.close();
  }
});
