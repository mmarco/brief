/**
 * Unresolved and failed reaction requests in the reaction items (add-emoji-reactions-and-picker D2). One merge serves
 * the four reads: the Slack and WhatsApp chat adapters (a Chat history page) and the two Content detail reads. Each
 * case runs through a chat read and an inspection read of the same record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../index';
import { seedRecord } from '../../rag/testing';
import { activateSlack } from '../../slack/slackAccounts';
import { inspectSlack } from '../../slack/slackInspection';
import { inspectWhatsapp } from '../../whatsapp/whatsappInspection';
import { readChatHistory } from '../chatConversations';
import { acceptReactionRequest, claimReactionRequest, settleReactionRequest } from '../../reactions/reactionRequests';
import type { SlackReaction, WhatsappReaction } from '../../../source/contract';
import type { SlackDetail, WhatsappDetail } from '../../../shared/web/sourceInspection';
import type { ReactionReason } from '../../../shared/web/messageReactions';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

let serial = 0;
type Outcome = 'pending' | 'dispatching' | 'unconfirmed' | { failed: ReactionReason };
function request(
  record: { id: string; account_id: string },
  source: 'slack' | 'whatsapp',
  emoji: string,
  action: 'add' | 'remove',
  outcome: Outcome = 'pending',
): string {
  const id = `request-${++serial}`;
  const generation = db
    .prepare('SELECT generation FROM source_connections WHERE account_id=?')
    .pluck()
    .get(record.account_id) as number;
  acceptReactionRequest(db, {
    id,
    source,
    account_id: record.account_id,
    generation,
    record_id: record.id,
    emoji,
    action,
    authorization_id: `authorization-${serial}`,
    request_digest: 'digest',
    created_at: 5000 + serial,
  });
  if (outcome === 'pending') return id;
  claimReactionRequest(db, id, generation, 1);
  if (outcome !== 'dispatching') settleReactionRequest(db, id, outcome, 2);
  return id;
}
const remove = (id: string) => settleReactionRequest(db, id, 'confirmed');

describe('Slack reaction items', () => {
  const ME = 'slack:T0FIXTURE:U0ME',
    ANA = 'slack:T0FIXTURE:U1ANA';
  function slack(reactions: SlackReaction[]) {
    const account = activateSlack(db, {
      teamId: 'T0FIXTURE',
      userId: 'U0ME',
      teamName: 'Fixture',
      teamUrl: 'https://fixture.slack.com/',
      enterpriseId: null,
      windowDays: 90,
      now: 1,
    }).id;
    db.prepare(
      "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D1','im','Ana',1)",
    ).run(account);
    const record = seedRecord(db, 'slack', 'a', {
      accountId: account,
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message') p.reactions = reactions;
      },
    });
    /** The detail of the record by the chat adapter and by the Content read, which must agree. */
    const read = (): SlackDetail => {
      const history = readChatHistory(db, {
        conversation: { source: 'slack', accountId: account, nativeConversationId: 'D1' },
      });
      const chat = history.messages.find((m) => m.id === record.id)!.detail as SlackDetail;
      const content = inspectSlack(db, record.id)!;
      expect(chat.reactions).toEqual(content.reactions);
      expect(chat.reactionRequests).toEqual(content.reactionRequests);
      return content;
    };
    return { record, read };
  }

  it('a pending add on a message with no reactions gives one own item with count 1 and the pending mark', () => {
    const { record, read } = slack([]);
    const id = request(record, 'slack', '+1', 'add');
    expect(read().reactions).toEqual([
      { emoji: '+1', count: 1, self: true, by: ['You'], request: { requestId: id, state: 'pending', action: 'add' } },
    ]);
    expect(read().reactionRequests).toBeUndefined();
    remove(id);
    expect(read().reactions).toEqual([]);
  });

  it('a pending add joins an existing chip and adds 1; a dispatching one is pending too', () => {
    const stored: SlackReaction[] = [{ emoji: 'thumbsup', count: 1, self: false, users: [ANA] }];
    const { record, read } = slack(stored);
    const id = request(record, 'slack', 'thumbsup', 'add', 'dispatching');
    expect(read().reactions).toEqual([
      {
        emoji: 'thumbsup',
        count: 2,
        self: true,
        by: ['U1ANA', 'You'],
        request: { requestId: id, state: 'pending', action: 'add' },
      },
    ]);
    remove(id);
    expect(read().reactions).toEqual([{ emoji: 'thumbsup', count: 1, self: false, by: ['U1ANA'] }]);
  });

  it('a pending remove of a count-1 own chip keeps the item with a removal mark; not confirmed shows as such', () => {
    const { record, read } = slack([{ emoji: 'tada', count: 1, self: true, users: [ME] }]);
    const id = request(record, 'slack', 'tada', 'remove');
    expect(read().reactions).toEqual([
      {
        emoji: 'tada',
        count: 1,
        self: true,
        by: ['You'],
        request: { requestId: id, state: 'pending', action: 'remove' },
      },
    ]);
    claimReactionRequest(db, id, 1, 3);
    settleReactionRequest(db, id, 'unconfirmed', 4);
    expect(read().reactions[0]!.request).toEqual({ requestId: id, state: 'unconfirmed', action: 'remove' });
    // Review Focus 4: the source confirms the remove. Its read-back stores no reaction, and the row is deleted: no
    // chip, no mark and no empty row remain.
    db.prepare("UPDATE slack_messages SET reactions_json='[]' WHERE record_id=?").run(record.id);
    settleReactionRequest(db, id, 'confirmed', 5);
    expect(read().reactions).toEqual([]);
    expect(read().reactionRequests).toBeUndefined();
  });

  it('a pending remove of an own chip with other people takes the user off at once; confirm shows the stored chip', () => {
    const BEN = 'slack:T0FIXTURE:U2BEN';
    const stored: SlackReaction[] = [{ emoji: 'tada', count: 3, self: true, users: [ME, ANA, BEN] }];
    const { record, read } = slack(stored);
    const id = request(record, 'slack', 'tada', 'remove', 'dispatching');
    expect(read().reactions).toEqual([
      {
        emoji: 'tada',
        count: 2,
        self: false,
        by: ['U1ANA', 'U2BEN'],
        request: { requestId: id, state: 'pending', action: 'remove' },
      },
    ]);
    settleReactionRequest(db, id, 'unconfirmed', 4);
    expect(read().reactions).toEqual([
      expect.objectContaining({
        count: 2,
        self: false,
        request: { requestId: id, state: 'unconfirmed', action: 'remove' },
      }),
    ]);
    // Confirmed: the mark goes, and the chip is what the store holds (here the unchanged stored chip).
    settleReactionRequest(db, id, 'confirmed', 5);
    expect(read().reactions).toEqual([{ emoji: 'tada', count: 3, self: true, by: ['You', 'U1ANA', 'U2BEN'] }]);
    // A failed remove changes no count.
    const failed = request(record, 'slack', 'tada', 'remove', { failed: 'rate-limited' });
    expect(read().reactions).toEqual([
      {
        emoji: 'tada',
        count: 3,
        self: true,
        by: ['You', 'U1ANA', 'U2BEN'],
        request: { requestId: failed, state: 'failed', reason: 'rate-limited', action: 'remove' },
      },
    ]);
  });

  it('a pending remove whose chip the source already removed shows nothing', () => {
    const { record, read } = slack([]);
    request(record, 'slack', 'tada', 'remove');
    expect(read().reactions).toEqual([]);
  });

  it('a failed request gives a mark with its reason and a failure note, and changes no count', () => {
    const { record, read } = slack([{ emoji: 'eyes', count: 2, self: false, users: [ANA] }]);
    const onChip = request(record, 'slack', 'eyes', 'add', { failed: 'reaction-limit' });
    const noChip = request(record, 'slack', 'shipit', 'add', { failed: 'unknown-emoji' });
    const detail = read();
    expect(detail.reactions).toEqual([
      {
        emoji: 'eyes',
        count: 2,
        self: false,
        by: ['U1ANA'],
        request: { requestId: onChip, state: 'failed', reason: 'reaction-limit', action: 'add' },
      },
    ]);
    expect(detail.reactionRequests).toEqual([
      { requestId: onChip, state: 'failed', reason: 'reaction-limit', emoji: 'eyes', action: 'add' },
      { requestId: noChip, state: 'failed', reason: 'unknown-emoji', emoji: 'shipit', action: 'add' },
    ]);
    remove(onChip);
    remove(noChip);
    expect(read().reactions).toEqual([{ emoji: 'eyes', count: 2, self: false, by: ['U1ANA'] }]);
    expect(read().reactionRequests).toBeUndefined();
  });
});

describe('WhatsApp reaction items', () => {
  const ANA = { jid: '14155552671@s.whatsapp.net', kind: 'phone' as const, value: '+14155552671', name: 'Ana' };
  const ME = { jid: '14155552699@s.whatsapp.net', kind: 'phone' as const, value: '+14155552699', name: null };
  function whatsapp(reactions: WhatsappReaction[]) {
    const record = seedRecord(db, 'whatsapp', 'a', {
      edit: (p) => {
        if (p.source === 'whatsapp') p.reactions = reactions;
      },
    });
    const read = (): WhatsappDetail => {
      const history = readChatHistory(db, {
        conversation: { source: 'whatsapp', accountId: record.account_id, nativeConversationId: ANA.jid },
      });
      const chat = history.messages.find((m) => m.id === record.id)!.detail as WhatsappDetail;
      const content = inspectWhatsapp(db, record.id)!;
      expect(chat.reactions.map(({ contact: _c, ...r }) => r)).toEqual(
        content.reactions.map(({ contact: _c, ...r }) => r),
      );
      expect(chat.reactionRequests).toEqual(content.reactionRequests);
      return content;
    };
    return { record, read };
  }
  const own = (emoji: string, createdAt = 100): WhatsappReaction => ({ emoji, sender: ME, self: true, createdAt });
  const ana = (emoji: string): WhatsappReaction => ({ emoji, sender: ANA, self: false, createdAt: 90 });
  const rows = (d: WhatsappDetail) => d.reactions.map(({ contact: _c, ...r }) => r);

  it('a pending add on a message with no reactions gives one own row with the pending mark', () => {
    const { record, read } = whatsapp([]);
    const id = request(record, 'whatsapp', '❤️', 'add');
    expect(rows(read())).toEqual([
      {
        emoji: '❤️',
        sender: 'Me',
        self: true,
        timestamp: 5000 + serial,
        request: { requestId: id, state: 'pending', action: 'add' },
      },
    ]);
    remove(id);
    expect(read().reactions).toEqual([]);
  });

  it('a pending replace moves self from the old emoji to the new one and keeps the other rows', () => {
    const { record, read } = whatsapp([ana('❤️'), own('❤️')]);
    const id = request(record, 'whatsapp', '😂', 'add');
    expect(rows(read())).toEqual([
      { emoji: '❤️', sender: 'Ana', self: false, timestamp: 90 },
      {
        emoji: '😂',
        sender: 'Me',
        self: true,
        timestamp: 5000 + serial,
        request: { requestId: id, state: 'pending', action: 'add' },
      },
    ]);
    remove(id);
    expect(rows(read())).toEqual([
      { emoji: '❤️', sender: 'Ana', self: false, timestamp: 90 },
      { emoji: '❤️', sender: 'Me', self: true, timestamp: 100 },
    ]);
  });

  it('a pending remove keeps the own row with the mark; a failed request marks it and changes nothing else', () => {
    const { record, read } = whatsapp([own('👍')]);
    const pending = request(record, 'whatsapp', '👍', 'remove');
    expect(rows(read())).toEqual([
      {
        emoji: '👍',
        sender: 'Me',
        self: true,
        timestamp: 100,
        request: { requestId: pending, state: 'pending', action: 'remove' },
      },
    ]);
    remove(pending);
    const failed = request(record, 'whatsapp', '👍', 'remove', { failed: 'not-confirmed' });
    expect(rows(read())).toEqual([
      {
        emoji: '👍',
        sender: 'Me',
        self: true,
        timestamp: 100,
        request: { requestId: failed, state: 'failed', reason: 'not-confirmed', action: 'remove' },
      },
    ]);
    expect(read().reactionRequests).toEqual([
      { requestId: failed, state: 'failed', reason: 'not-confirmed', emoji: '👍', action: 'remove' },
    ]);
    remove(failed);
    expect(rows(read())).toEqual([{ emoji: '👍', sender: 'Me', self: true, timestamp: 100 }]);
    expect(read().reactionRequests).toBeUndefined();
  });

  it('a pending remove with other people on the emoji keeps every row and marks the own row as a removal', () => {
    const BEN = { ...ANA, jid: '14155552672@s.whatsapp.net', value: '+14155552672', name: 'Ben' };
    const { record, read } = whatsapp([ana('👍'), { ...ana('👍'), sender: BEN }, own('👍')]);
    const id = request(record, 'whatsapp', '👍', 'remove');
    // The rows stay one for each person; the renderer leaves a marked own row out of the chip's count.
    expect(rows(read())).toEqual([
      { emoji: '👍', sender: 'Ana', self: false, timestamp: 90 },
      { emoji: '👍', sender: 'Ben', self: false, timestamp: 90 },
      {
        emoji: '👍',
        sender: 'Me',
        self: true,
        timestamp: 100,
        request: { requestId: id, state: 'pending', action: 'remove' },
      },
    ]);
    remove(id);
    expect(rows(read()).map((r) => r.request)).toEqual([undefined, undefined, undefined]);
  });
});
