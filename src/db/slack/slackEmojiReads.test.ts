/**
 * add-slack-custom-emoji-images D4: each read that returns a full Slack body or reactions names that record's saved
 * custom emoji, and nothing else. Stored text and the retrieval read (what Ask and the MCP tools get) do not change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { inspectContent } from '../source/sourceInspection';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { chatConversation, readChatHistory } from '../chat/chatConversations';
import { inboxConversationOfRecord } from '../inbox/inboxConversations';
import { readHeldChatHistory } from '../inbox/heldThreadHistory';
import { conversationFacts } from '../contacts/contactConversation';
import { catalogEntry, party, slackHarness, slackMessage, slackTs, type SlackHarness } from '../testing/slack';
import { slackMessageKey } from '../../source/contract';
import type { SlackDetail } from '../../shared/web/sourceInspection';
import * as slackEmoji from './slackEmoji';
import { markSlackEmojiHeld, reconcileSlackEmoji } from './slackEmoji';

vi.mock('./slackEmoji', async (original) => {
  const real = await original<typeof import('./slackEmoji')>();
  return { ...real, resolveSlackEmoji: vi.fn(real.resolveSlackEmoji) };
});

const ANA = party('U1ANA', 'Anna');
const S = 1_700_000_000;
let db: Db, h: SlackHarness, chef: string;
beforeEach(() => {
  db = open(':memory:');
  h = slackHarness([catalogEntry('D1', 'im'), catalogEntry('C1', 'channel', { name: 'design' })], db);
  reconcileSlackEmoji(
    db,
    h.account,
    [
      { name: 'chef-kiss', url: 'https://emoji.slack-edge.com/T/chef-kiss/1.png', alias_for: null },
      { name: 'not-saved', url: 'https://emoji.slack-edge.com/T/not-saved/1.png', alias_for: null },
      { name: 'shipit-now', url: null, alias_for: 'rocket' },
    ],
    1,
  );
  markSlackEmojiHeld(
    db,
    h.account,
    'chef-kiss',
    { relativePath: `${h.account}/a.png`, contentType: 'image/png', animated: false },
    1,
  );
  chef = (db.prepare("SELECT image_id FROM slack_emoji WHERE name='chef-kiss'").get() as { image_id: string }).image_id;
  vi.mocked(slackEmoji.resolveSlackEmoji).mockClear();
});
afterEach(() => db.close());

function send(ts: string, body: string, reactions: string[] = [], conversation = 'D1') {
  const m = slackMessage({ conversation, kind: conversation === 'D1' ? 'im' : 'channel', ts, from: ANA, body });
  if (m.type !== 'message') throw new Error('fixture');
  m.reactions = reactions.map((emoji) => ({ emoji, count: 1, self: false, users: [] }));
  h.send([m]);
  return h.record(slackMessageKey(conversation, ts));
}
const image = () => ({ image: chef, animated: false });

describe('the Slack detail read', () => {
  it('names the saved custom emoji of the body and of the reactions, and nothing else', () => {
    const record = send(slackTs(S), 'Nice :chef-kiss: :unknown-one: :not-saved: :tada:', [
      'chef-kiss',
      'tada',
      'shipit-now',
    ]);
    const detail = inspectContent(db, record.id) as SlackDetail;
    expect(detail.emoji).toEqual({ 'chef-kiss': image(), 'shipit-now': { char: '🚀' } });
    expect(detail.bodyMd).toContain(':chef-kiss:');
  });

  it('names an emoji that only a reaction uses, with or without a skin tone', () => {
    const record = send(slackTs(S), 'plain', ['chef-kiss::skin-tone-3']);
    expect((inspectContent(db, record.id) as SlackDetail).emoji).toEqual({ 'chef-kiss': image() });
  });

  it('has no emoji key when no name resolves', () => {
    const record = send(slackTs(S), 'Just :tada: and :unknown-one: at 10:30:45', ['+1']);
    expect(inspectContent(db, record.id) as SlackDetail).not.toHaveProperty('emoji');
    expect(slackEmoji.resolveSlackEmoji).not.toHaveBeenCalled();
  });
});

describe('the Chat and Inbox history reads', () => {
  it('carries each message’s own map on its detail, with one resolve call for the page', () => {
    for (let i = 0; i < 25; i++)
      send(slackTs(S + i), i % 5 === 0 ? `msg ${i} :chef-kiss:` : `msg ${i}`, i === 7 ? ['shipit-now'] : []);
    const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'D1' };
    expect(chatConversation(db, ref, S * 1000)).toBeTruthy();
    const history = readChatHistory(db, { conversation: ref, limit: 25 }, S * 1000);
    expect(history.messages).toHaveLength(25);
    const maps = history.messages.map((m) => (m.detail as SlackDetail | null)?.emoji);
    expect(maps.filter((m) => m && 'chef-kiss' in m)).toHaveLength(5);
    expect(maps.filter((m) => m && 'shipit-now' in m)).toEqual([{ 'shipit-now': { char: '🚀' } }]);
    expect(maps.filter((m) => m === undefined)).toHaveLength(19);
    expect(slackEmoji.resolveSlackEmoji).toHaveBeenCalledTimes(1);
  });

  it('gives the Inbox reader the same field', () => {
    const record = send(slackTs(S), 'Held :chef-kiss:');
    const selection = { recordId: record.id, conversation: inboxConversationOfRecord(db, record.id)! };
    const held = readHeldChatHistory(db, selection, { limit: 25 });
    expect((held.history.messages[0]?.detail as SlackDetail).emoji).toEqual({ 'chef-kiss': image() });
  });
});

describe('the Contact conversation row', () => {
  it('names the saved emoji of a Slack row’s excerpt', () => {
    const record = send(slackTs(S), 'Thanks :chef-kiss: :unknown-one:');
    const read = readRetrievalSource(db, record)!;
    expect(conversationFacts(db, read, []).emoji).toEqual({ 'chef-kiss': image() });
    // What Ask and the MCP tools read has the code as typed and no new field.
    expect(read.body).toContain(':chef-kiss:');
    expect(read).not.toHaveProperty('emoji');
    expect(JSON.stringify(read)).not.toContain(chef);
  });

  it('has no emoji key on a row with no saved emoji', () => {
    const record = send(slackTs(S), 'Thanks :tada:');
    expect(conversationFacts(db, readRetrievalSource(db, record)!, [])).not.toHaveProperty('emoji');
  });
});
