import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replyThreadExists, replyThreadOf, threadKeyOf, threadOf } from './threads';
import type { RetrievalMetadata } from '../shared/web/sourceRetrieval';
import { open, type Db } from './index';
import { indexAll, seedRecord } from './rag/testing';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from './testing/slack';

const mail = (threadKey: string | null): RetrievalMetadata => ({
  source: 'gmail',
  threadKey,
  labels: [],
  participants: [],
});
const chat = (chatKey: string, chatName = ''): RetrievalMetadata => ({
  source: 'whatsapp',
  chatKey,
  chatName,
  chatKind: 'group',
  direction: 'incoming',
  deleted: false,
  participants: [],
});

describe('threadOf (broaden-ask-tools)', () => {
  it('keys a mail thread and a chat by account, source and provider key, opaquely', () => {
    const a = threadOf({ accountId: 'acc-1', metadata: mail('provider-thread-xyz') });
    expect(a).toEqual({ key: expect.stringMatching(/^t:[0-9a-f]{16}$/), name: null });
    expect(a!.key).not.toContain('provider-thread-xyz');
    expect(threadOf({ accountId: 'acc-1', metadata: mail('provider-thread-xyz') })).toEqual(a);
    expect(threadOf({ accountId: 'acc-1', metadata: chat('123@g.us', ' Família ') })).toEqual({
      key: threadKeyOf('acc-1', 'whatsapp', '123@g.us'),
      name: 'Família',
    });
  });

  it('never lets two accounts or two sources share a thread', () => {
    expect(threadKeyOf('acc-1', 'gmail', 'k')).not.toBe(threadKeyOf('acc-2', 'gmail', 'k'));
    expect(threadKeyOf('acc-1', 'gmail', 'k')).not.toBe(threadKeyOf('acc-1', 'apple-mail', 'k'));
  });

  it('has no thread for mail without a provider key or for sources without threads', () => {
    expect(threadOf({ accountId: 'a', metadata: mail(null) })).toBeNull();
    expect(
      threadOf({ accountId: 'a', metadata: { source: 'apple-notes', folder: 'x', createdAt: null, modifiedAt: null } }),
    ).toBeNull();
    expect(threadOf({ accountId: 'a', metadata: chat('k') })!.name).toBeNull();
  });

  // Value: protects=a Slack conversation (channel, DM or group DM) is one thread and a reply thread is not its own (brief-mcp-tools "Slack records in tool results"); fails_when=Slack records get no thread, the reply thread splits the conversation, or a profile card gets one; why_new=Slack is a new source; seam=none
  it('keys a Slack conversation as one thread, its replies included, and gives a profile card none', () => {
    const slack = (threadRole: 'none' | 'reply'): RetrievalMetadata => ({
      source: 'slack',
      record: 'message',
      chatKey: '["slack","acc-1","C1"]',
      chatName: '#design',
      chatKind: 'channel',
      replyThreadKey: threadRole === 'reply' ? '["slack","acc-1","C1","1.000100"]' : null,
      threadRole,
      direction: 'incoming',
      system: false,
      mentionsSelf: false,
      participants: [],
    });
    const top = threadOf({ accountId: 'acc-1', metadata: slack('none') });
    expect(top).toEqual({ key: threadKeyOf('acc-1', 'slack', '["slack","acc-1","C1"]'), name: '#design' });
    expect(top!.key).not.toContain('C1');
    expect(threadOf({ accountId: 'acc-1', metadata: slack('reply') })).toEqual(top);
    expect(
      threadOf({
        accountId: 'acc-1',
        metadata: {
          source: 'slack',
          record: 'profile',
          displayName: 'Ana',
          fields: [],
          identifiers: [],
          bot: false,
          deactivated: false,
          external: false,
          self: false,
        },
      }),
    ).toBeNull();
  });
});

describe('replyThreadOf (add-ask-attention-filters)', () => {
  const slack = (accountId: string, replyThreadKey: string | null, threadRole: 'none' | 'parent' | 'reply') => ({
    accountId,
    metadata: {
      source: 'slack',
      record: 'message',
      chatKey: `["slack","${accountId}","C1"]`,
      chatName: '#design',
      chatKind: 'channel',
      replyThreadKey,
      threadRole,
      direction: 'incoming',
      system: false,
      mentionsSelf: false,
      participants: [],
    } as RetrievalMetadata,
  });
  const chain = (accountId: string) => `["slack","${accountId}","C1","1.000100"]`;

  // Value: protects=a Slack reply chain has one opaque ID for its parent and replies, distinct per account and stable across revisions; fails_when=the ID leaks Slack's timestamps, differs between parent and reply, or collides across accounts; why_new=the key is new; seam=none
  it('keys a chain opaquely by account, source and chain, the same for its parent and replies', () => {
    const parent = replyThreadOf(slack('acc-1', chain('acc-1'), 'parent'));
    expect(parent).toMatch(/^rt:[0-9a-f]{16}$/);
    expect(parent).not.toContain('1.000100');
    expect(replyThreadOf(slack('acc-1', chain('acc-1'), 'reply'))).toBe(parent);
    expect(replyThreadOf(slack('acc-2', chain('acc-1'), 'reply'))).not.toBe(parent);
    expect(replyThreadOf(slack('acc-2', chain('acc-2'), 'reply'))).not.toBe(parent);
    // Never the conversation's own thread key.
    expect(parent).not.toBe(threadOf(slack('acc-1', chain('acc-1'), 'parent'))!.key);
  });

  it('has no chain for a top-level message, a profile card or another source', () => {
    expect(replyThreadOf(slack('acc-1', null, 'none'))).toBeNull();
    expect(
      replyThreadOf({
        accountId: 'acc-1',
        metadata: {
          source: 'slack',
          record: 'profile',
          displayName: 'Ana',
          fields: [],
          identifiers: [],
          bot: false,
          deactivated: false,
          external: false,
          self: false,
        },
      }),
    ).toBeNull();
    expect(replyThreadOf({ accountId: 'a', metadata: mail('provider-thread') })).toBeNull();
    expect(replyThreadOf({ accountId: 'a', metadata: chat('k', 'x') })).toBeNull();
  });
});

describe('reply_thread_key on rag documents (add-ask-attention-filters)', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());
  const keyOf = (id: string) =>
    db.prepare('SELECT reply_thread_key FROM rag_documents WHERE record_id=?').pluck().get(id) as string | null;
  const chunks = (id: string) =>
    db.prepare('SELECT id,seq,text FROM rag_chunks WHERE record_id=? ORDER BY seq').all(id);

  // Value: protects=the projector stores the chain on a new document, a changed one and an unchanged-text replay (how migration 059 fills old documents); fails_when=one publish path omits the column; why_new=the column is new; seam=ragProjector.publish
  it('is written on both publish paths, and an unchanged-text replay fills it', async () => {
    const t = slackHarness([catalogEntry('C1', 'channel')], db);
    const ana = party('U1ANA', 'Anna');
    const root = slackTs(1_790_000_000);
    const m = {
      parent: slackMessage({
        conversation: 'C1',
        ts: root,
        threadTs: root,
        replyCount: 1,
        from: ana,
        body: 'launch plan',
      }),
      reply: slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_060),
        threadTs: root,
        from: ana,
        body: 'looks good',
      }),
      top: slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_120), from: ana, body: 'lunch?' }),
    };
    t.send(Object.values(m));
    seedRecord(db, 'gmail', 'g1');
    await indexAll(db);
    const [parent, reply, top] = [m.parent, m.reply, m.top].map((x) => t.record(x.nativeKey).id) as [
      string,
      string,
      string,
    ];
    // New documents.
    const key = keyOf(parent);
    expect(key).toMatch(/^rt:/);
    expect(keyOf(reply)).toBe(key);
    expect(keyOf(top)).toBeNull();
    expect(keyOf('gmail:g1')).toBeNull();
    expect(replyThreadExists(db, key!)).toBe(true);
    expect(replyThreadExists(db, 'rt:0000000000000000')).toBe(false);
    // A changed text (a new revision): the changed-text path keeps the same chain.
    t.send([{ ...m.reply, body: 'looks great' }]);
    await indexAll(db);
    expect(db.prepare('SELECT revision FROM rag_documents WHERE record_id=?').pluck().get(reply)).toBe(2);
    expect(keyOf(reply)).toBe(key);
    // An unchanged-text replay (what migration 059 does) fills a missing key without re-chunking.
    const before = chunks(parent);
    db.prepare('UPDATE rag_documents SET reply_thread_key=NULL').run();
    db.prepare("UPDATE rag_account_state SET after_id='',enumerated=0").run();
    await indexAll(db);
    expect([keyOf(parent), keyOf(reply), keyOf(top)]).toEqual([key, key, null]);
    expect(chunks(parent)).toEqual(before);
  });
});
