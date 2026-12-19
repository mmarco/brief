import { TeamsStore } from './store';
import { listInboxSent } from '../inbox/inboxOutbox';
import { listInboxDrafts } from '../inbox/inboxOutbox';
import { expect, it } from 'vitest';
import { open } from '../index';
import { insertTeamsConversation, insertTeamsMessage } from '../testing/teams';
import { setAccountMode } from '../accountMode';
import { getNewTeamsChatDraft, getTeamsDraft, saveNewTeamsChatDraft, saveTeamsDraft } from './teamsDrafts';

it('keeps the post and each reply independent and refuses stale, hidden and inaccessible writes', () => {
  const db = open(':memory:');
  try {
    const account = 'tenant:a@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'a@example.org', 'tenant');
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
    insertTeamsConversation(db, account, 'room', 'channel', 'team', 'Design');
    insertTeamsMessage(db, account, 'room', 'post', null, 1, 1, '{}');
    insertTeamsMessage(db, account, 'room', 'child', 'post', 2, 1, '{}');
    const post = { account, conversation: 'room', root: null };
    const reply = { ...post, root: 'post' };
    const save = (target: typeof reply | typeof post, body: string, version = 0) =>
      saveTeamsDraft(db, { ...target, body, version, generation: 0 });
    save(post, 'announcement');
    save(reply, 'a reply');
    const journal = new TeamsStore(db, account);
    journal.begin('unresolved', 'send', 'a'.repeat(64), 1, JSON.stringify({ conversation: 'room', root: 'post' }));
    // unify-teams-shared-surfaces 5.6: Teams drafts are ordinary local chat drafts in Drafts. The unresolved send
    // blocks the reply's destination in the composer, not in the list.
    const unresolved = listInboxDrafts(db, { choice: { kind: 'all' } }).rows;
    expect(
      unresolved
        .map(({ kind, source, to, excerpt }) => ({ kind, source, to, excerpt }))
        .sort((a, b) => a.excerpt.localeCompare(b.excerpt)),
    ).toEqual([
      { kind: 'local-draft', source: 'teams', to: 'Design', excerpt: 'a reply' },
      { kind: 'local-draft', source: 'teams', to: 'Design', excerpt: 'announcement' },
    ]);
    expect(getTeamsDraft(db, reply)).toMatchObject({ pending: true });
    expect(getTeamsDraft(db, post)).not.toHaveProperty('pending');
    expect(listInboxSent(db, { choice: { kind: 'all' } }).total).toBe(0);
    journal.settle('unresolved', 'refused', 2);
    const page = listInboxDrafts(db, { choice: { kind: 'all' }, limit: 1 });
    expect(page.total).toBe(2);
    expect(page.next).toBeTruthy();
    const next = listInboxDrafts(db, { choice: { kind: 'all' }, limit: 1, cursor: page.next! });
    expect(next.rows[0]?.id).not.toEqual(page.rows[0]?.id);
    expect(listInboxDrafts(db, { choice: { kind: 'group', group: 'email' } }).total).toBe(0);
    expect(listInboxDrafts(db, { choice: { kind: 'group', group: 'messaging' } }).total).toBe(2);
    expect(getTeamsDraft(db, post).body).toBe('announcement');
    expect(getTeamsDraft(db, reply).body).toBe('a reply');
    expect(() => save(reply, 'overwrite')).toThrow();
    expect(() => save({ ...reply, root: 'child' }, 'wrong parent')).toThrow();
    save(post, '', 1);
    expect(getTeamsDraft(db, post)).toMatchObject({ body: '', version: 2 });
    // A cleared Teams draft keeps its version against a delayed save, and Drafts no longer lists it.
    expect(listInboxDrafts(db, { choice: { kind: 'all' } }).total).toBe(1);
    expect(() => save(post, 'stale')).toThrow();
    db.exec('UPDATE browser_accounts SET updated_at=1');
    expect(() => save(reply, 'stale', 1)).toThrow();
    setAccountMode(db, 'personal');
    expect(listInboxDrafts(db, { choice: { kind: 'all' } }).total).toBe(0);
    expect(() => getTeamsDraft(db, reply)).toThrow();
    setAccountMode(db, 'work');
    db.exec('UPDATE teams_messages SET payload=NULL');
    expect(() => getTeamsDraft(db, reply)).toThrow();
    db.exec('UPDATE teams_conversations SET accessible=0');
    expect(() => getTeamsDraft(db, post)).toThrow();
  } finally {
    db.close();
  }
});

it('projects only confirmed own messages in Sent and removes the result on deletion', () => {
  const db = open(':memory:');
  try {
    const account = 'tenant:a@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'a@example.org', 'tenant');
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
    const store = new TeamsStore(db, account);
    const message = {
      id: 'reply',
      parent: 'post',
      conversation: 'room',
      author: 'alex',
      body: 'Thanks',
      sentAt: 4,
      revision: 1,
      deleted: false,
      mentions: [],
      reactions: [],
      files: [],
    };
    store.commit({
      accountKey: account,
      stream: 'room',
      previous: null,
      next: 'one',
      conversations: [{ name: 'Design', kind: 'channel', teamId: 't', id: 'room' }],
      messages: [
        { ...message, id: 'post', parent: null },
        { ...message, own: true },
      ],
    });
    const sent = () => listInboxSent(db, { choice: { kind: 'group', group: 'messaging' } });
    // unify-teams-shared-surfaces 5.6: a sent Teams message is an ordinary Sent row that opens its conversation.
    expect(sent().rows).toMatchObject([
      {
        kind: 'sent',
        source: 'teams',
        to: 'Design',
        excerpt: 'Thanks',
        conversation: { source: 'teams', identity: { kind: 'native', id: 'room' } },
      },
    ]);
    expect(listInboxSent(db, { choice: { kind: 'group', group: 'email' } }).total).toBe(0);
    setAccountMode(db, 'personal');
    expect(sent().total).toBe(0);
    setAccountMode(db, 'work');
    store.commit({
      accountKey: account,
      stream: 'room',
      previous: 'one',
      next: 'two',
      conversations: [],
      messages: [{ ...message, revision: 2, deleted: true }],
    });
    expect(sent().total).toBe(0);
  } finally {
    db.close();
  }
});

// unify-teams-shared-surfaces task 4.6: each Teams destination keeps one shared chat draft.
it('keeps the chat, the channel post and each reply as separate chat_drafts rows of the Teams account', async () => {
  const { commitTeamsPage, teamsTestMessage } = await import('../testing/teams');
  const db = open(':memory:');
  try {
    const key = 'tenant:alex@example.org';
    const account = commitTeamsPage(db, key, {
      conversations: [
        { id: 'chat', kind: 'direct', name: 'Ada' },
        { id: 'design', kind: 'channel', teamId: 't', name: 'Design' },
      ],
      messages: [teamsTestMessage('design', 'post', 1), teamsTestMessage('chat', 'hello', 2)],
    });
    for (const [conversation, root, body] of [
      ['chat', null, 'chat draft'],
      ['design', null, 'post draft'],
      ['design', 'post', 'reply draft'],
    ] as const) {
      const draft = getTeamsDraft(db, { account: key, conversation, root });
      saveTeamsDraft(db, { ...draft, body });
    }
    expect(
      db
        .prepare(
          "SELECT account_id,source,conversation_id,parent_id,body,revision FROM chat_drafts WHERE source='teams' ORDER BY conversation_id,parent_id",
        )
        .all(),
    ).toEqual([
      {
        account_id: account,
        source: 'teams',
        conversation_id: 'chat',
        parent_id: null,
        body: 'chat draft',
        revision: 1,
      },
      {
        account_id: account,
        source: 'teams',
        conversation_id: 'design',
        parent_id: null,
        body: 'post draft',
        revision: 1,
      },
      {
        account_id: account,
        source: 'teams',
        conversation_id: 'design',
        parent_id: 'post',
        body: 'reply draft',
        revision: 1,
      },
    ]);
    // A reply to a root that Brief does not hold has no destination.
    expect(() => getTeamsDraft(db, { account: key, conversation: 'design', root: 'missing' })).toThrow(
      'teams-destination-unavailable',
    );
  } finally {
    db.close();
  }
});

// unify-teams-shared-surfaces 5.11: a new Teams chat keeps a chat_drafts row (no conversation yet) with its chosen
// recipients until its first send is confirmed.
it('keeps a new Teams chat as a chat_drafts row with its recipients, fenced by revision', async () => {
  const { commitTeamsPage } = await import('../testing/teams');
  const db = open(':memory:');
  try {
    const key = 'tenant:alex@example.org';
    const account = commitTeamsPage(db, key, { conversations: [], messages: [] });
    expect(getNewTeamsChatDraft(db, { account: key })).toBeNull();
    const first = saveNewTeamsChatDraft(db, {
      account: key,
      id: null,
      revision: 0,
      body: 'Hello both',
      recipients: [
        { id: 'mina', name: 'Mina Torres' },
        { id: 'ada', name: 'Ada Lovelace' },
      ],
    });
    expect(first).toMatchObject({ account: key, revision: 1, body: 'Hello both' });
    expect(
      db.prepare('SELECT account_id,source,conversation_id,parent_id,body FROM chat_drafts WHERE id=?').get(first.id),
    ).toEqual({ account_id: account, source: 'teams', conversation_id: null, parent_id: null, body: 'Hello both' });
    expect(getNewTeamsChatDraft(db, { account: key })).toEqual(first);
    expect(getNewTeamsChatDraft(db, { id: first.id! })).toEqual(first);
    const second = saveNewTeamsChatDraft(db, { ...first, body: 'Hello all' });
    expect(second.revision).toBe(2);
    // A save from an older revision is refused, and the draft keeps its text.
    expect(() => saveNewTeamsChatDraft(db, { ...first, body: 'stale' })).toThrow('teams-draft-stale');
    expect(getNewTeamsChatDraft(db, { id: first.id! })?.body).toBe('Hello all');
    // A new chat draft is not a conversation's draft.
    expect(db.prepare("SELECT count(*) FROM chat_drafts WHERE source='teams'").pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

// Value: protects=unify-teams-shared-surfaces (a Teams draft whose send is uncertain shows "Send status unknown" in
// Inbox › Drafts, as the earlier Teams outbox did); fails_when=the Drafts read loses the pending mark of a conversation
// draft or a new chat's draft, or marks a draft with a confirmed or no attempt; seam=listInboxDrafts over chat_drafts
// and teams_attempts, by the same rules as getTeamsDraft and getNewTeamsChatDraft
it('marks a Teams draft pending in Drafts by the rules of the Teams drafts', () => {
  const db = open(':memory:');
  try {
    const account = 'tenant:a@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'a@example.org', 'tenant');
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
    insertTeamsConversation(db, account, 'dm', 'direct', null, 'Ada');
    insertTeamsConversation(db, account, 'room', 'channel', 'team', 'Design');
    insertTeamsMessage(db, account, 'room', 'post', null, 1, 1, '{}');
    const save = (conversation: string, root: string | null, body: string) =>
      saveTeamsDraft(db, { account, conversation, root, body, version: 0, generation: 0 });
    save('dm', null, 'chat draft');
    save('room', 'post', 'reply draft');
    save('room', null, 'post draft');
    const newChat = (body: string, people: string[]) =>
      saveNewTeamsChatDraft(db, {
        account,
        id: null,
        revision: 0,
        body,
        recipients: people.map((id) => ({ id, name: id.toUpperCase() })),
      });
    newChat('new chat', ['mina', 'ada']);
    newChat('other new chat', ['lin']);
    const journal = new TeamsStore(db, account);
    // The chat's send is uncertain; the reply's send is confirmed; the post draft has no attempt.
    journal.begin('chat-send', 'send', 'a'.repeat(64), 1, JSON.stringify({ conversation: 'dm', root: null }));
    journal.begin('reply-send', 'send', 'b'.repeat(64), 1, JSON.stringify({ conversation: 'room', root: 'post' }));
    journal.settle('reply-send', 'confirmed', 2);
    // A start to the same people in another order is the first new chat's attempt.
    journal.begin('start', 'start', 'c'.repeat(64), 1, JSON.stringify({ recipients: ['ada', 'mina'] }));
    const marks = Object.fromEntries(
      listInboxDrafts(db, { choice: { kind: 'all' } }).rows.map((row) => [row.excerpt, row.pending ?? false]),
    );
    expect(marks).toEqual({
      'chat draft': true,
      'reply draft': false,
      'post draft': false,
      'new chat': true,
      'other new chat': false,
    });
    expect(getTeamsDraft(db, { account, conversation: 'dm', root: null })).toMatchObject({ pending: true });
    journal.settle('chat-send', 'refused', 3);
    journal.settle('start', 'confirmed', 3);
    expect(listInboxDrafts(db, { choice: { kind: 'all' } }).rows.filter((row) => row.pending)).toEqual([]);
  } finally {
    db.close();
  }
});
