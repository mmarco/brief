import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { party, SECOND, slackHarness, slackMessage } from '../testing/slack';
import { setDefaultLevels } from '../contacts/contactGroups';
import { setConversationAttention } from './attentionConversationRules';
import { readSlackPriorityHistory } from './slackPriorityHistory';
import { BASE_SECOND, prioritySlackFixture, stamp } from '../testing/slackPriorityHistory';

const HOUR = 3600;
let db: Db;

beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 0);
});
afterEach(() => db.close());

describe('readSlackPriorityHistory', () => {
  it('keeps a target separate and uses only earlier DM turns', () => {
    const { add } = prioritySlackFixture(db);
    const question = add(stamp(BASE_SECOND), 'Which product owns the backup itinerary feature?');
    const reply = add(stamp(BASE_SECOND + 1), 'I will check the product boundary.', { from: party('U0ME') });
    const target = add(stamp(BASE_SECOND + 2), 'Can you make the ownership call?');
    add(stamp(BASE_SECOND + 3), 'Thanks.');

    expect(readSlackPriorityHistory(db, question, true)).toEqual([]);
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([question]);
    expect(readSlackPriorityHistory(db, target, true).map((row) => [row.itemId, row.outgoing])).toEqual([
      [question, false],
      [reply, true],
    ]);
  });

  it('uses the most recent 20 of 21 predecessors in oldest-first order', () => {
    const { add } = prioritySlackFixture(db);
    const predecessors = Array.from({ length: 21 }, (_, i) => add(stamp(BASE_SECOND + i), `Earlier turn ${i + 1}`));
    const target = add(stamp(BASE_SECOND + 21), 'Is the PDF printing brand covered?');
    const selected = readSlackPriorityHistory(db, target, false);
    expect(selected.map((row) => row.itemId)).toEqual(predecessors.slice(1));
    expect(selected.map((row) => row.text)).toContainEqual(expect.stringContaining('Earlier turn 21'));
  });

  it('includes the exact 168-hour boundary and excludes an older turn', () => {
    const { add } = prioritySlackFixture(db);
    const earlier = add(stamp(BASE_SECOND - 168 * HOUR - 1), 'Too early');
    const edge = add(stamp(BASE_SECOND - 168 * HOUR, 500), 'Which brands print PDFs?');
    const target = add(stamp(BASE_SECOND, 500), 'Is this brand included?');
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([edge]);
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).not.toContain(earlier);
  });

  it('uses Slack microseconds to exclude same-millisecond later and equal timestamps', () => {
    const { add } = prioritySlackFixture(db);
    const earlier = add(stamp(BASE_SECOND, 1), 'First');
    const target = add(stamp(BASE_SECOND, 2), 'Second');
    const later = add(stamp(BASE_SECOND, 3), 'Third');
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([earlier]);
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).not.toContain(later);
  });

  it('keeps native threads within their account and conversation, including the root', () => {
    const { add } = prioritySlackFixture(db);
    const rootTs = stamp(BASE_SECOND);
    const root = add(rootTs, 'We need a release decision.', { conversation: 'CRELEASE', kind: 'channel' });
    const reply = add(stamp(BASE_SECOND + 1), 'Should we ship?', {
      conversation: 'CRELEASE',
      kind: 'channel',
      threadTs: rootTs,
    });
    add(stamp(BASE_SECOND + 2), 'Unrelated channel post.', { conversation: 'CRELEASE', kind: 'channel' });
    add(stamp(BASE_SECOND + 3), 'Another thread.', { conversation: 'DPRINT', kind: 'im', threadTs: rootTs });
    const target = add(stamp(BASE_SECOND + 4), 'What is the release call?', {
      conversation: 'CRELEASE',
      kind: 'channel',
      threadTs: rootTs,
    });
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([root, reply]);

    const other = slackHarness([], db, SECOND);
    other.send([
      slackMessage({
        conversation: 'CRELEASE',
        kind: 'channel',
        ts: rootTs,
        from: party('UOTHER', null, SECOND.team),
        body: 'Other account',
        identity: SECOND,
      }),
    ]);
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([root, reply]);
  });

  it('drops an old thread root while retaining recent replies from that thread', () => {
    const { add } = prioritySlackFixture(db);
    const rootTs = stamp(BASE_SECOND - 169 * HOUR);
    add(rootTs, 'The release owner question began here.', { conversation: 'CRELEASE', kind: 'channel' });
    const recent = add(stamp(BASE_SECOND - HOUR), 'Who owns the final decision?', {
      conversation: 'CRELEASE',
      kind: 'channel',
      threadTs: rootTs,
    });
    const target = add(stamp(BASE_SECOND), 'Please confirm the owner.', {
      conversation: 'CRELEASE',
      kind: 'channel',
      threadTs: rootTs,
    });
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([recent]);
  });

  it('uses standalone input for an unthreaded channel or group message', () => {
    const { add } = prioritySlackFixture(db);
    add(stamp(BASE_SECOND), 'Release discussion', { conversation: 'CRELEASE', kind: 'channel' });
    const channel = add(stamp(BASE_SECOND + 1), 'Meeting room changed', { conversation: 'CRELEASE', kind: 'channel' });
    add(stamp(BASE_SECOND + 2), 'Group discussion', { conversation: 'GTEAM', kind: 'mpim' });
    const group = add(stamp(BASE_SECOND + 3), 'Thanks', { conversation: 'GTEAM', kind: 'mpim' });
    expect(readSlackPriorityHistory(db, channel, false)).toEqual([]);
    expect(readSlackPriorityHistory(db, group, false)).toEqual([]);
  });

  it('excludes deleted and Never-muted history but keeps older held context', () => {
    const { h, add } = prioritySlackFixture(db);
    const old = add(stamp(BASE_SECOND - 5 * 24 * HOUR), 'Which brands can print PDFs?');
    const deleted = add(stamp(BASE_SECOND - HOUR), 'Deleted content');
    const target = add(stamp(BASE_SECOND), 'Is the brand covered?');
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(deleted);
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([old]);
    setConversationAttention(
      db,
      { source: 'slack', accountId: h.account, identity: { kind: 'native', id: 'DPRINT' } },
      'never',
      Date.now(),
    );
    expect(readSlackPriorityHistory(db, target, false)).toEqual([]);
  });

  it('keeps one DM separate from another and checks account visibility', () => {
    const { h, add } = prioritySlackFixture(db);
    const own = add(stamp(BASE_SECOND), 'Printing question');
    add(stamp(BASE_SECOND + 1), 'Other DM', { conversation: 'DOTHER' });
    const target = add(stamp(BASE_SECOND + 2), 'Is it covered?');
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([own]);
    db.prepare("UPDATE source_connections SET phase='disconnecting' WHERE account_id=?").run(h.account);
    expect(readSlackPriorityHistory(db, target, false)).toEqual([]);
  });

  it('excludes source-muted conversations unless a local rule overrides the mute', () => {
    const { h, add } = prioritySlackFixture(db);
    const earlier = add(stamp(BASE_SECOND), 'Which brand handles printing?');
    const target = add(stamp(BASE_SECOND + 1), 'Can it print PDFs?');
    db.prepare(
      'UPDATE slack_conversations SET muted=1,preferences_acquired_at=? WHERE account_id=? AND conversation_id=?',
    ).run(Date.now(), h.account, 'DPRINT');
    expect(readSlackPriorityHistory(db, target, false)).toEqual([]);
    setConversationAttention(
      db,
      { source: 'slack', accountId: h.account, identity: { kind: 'native', id: 'DPRINT' } },
      'priorities',
      Date.now(),
    );
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual([earlier]);
  });

  it('checks the requested IDs for eligibility independently of the selected 20', () => {
    const { add } = prioritySlackFixture(db);
    const oldest = add(stamp(BASE_SECOND), 'Oldest valid turn');
    const ids = Array.from({ length: 20 }, (_, i) => add(stamp(BASE_SECOND + i + 1), `Newer ${i}`));
    const target = add(stamp(BASE_SECOND + 21), 'Target');
    expect(readSlackPriorityHistory(db, target, false).map((row) => row.itemId)).toEqual(ids);
    expect(readSlackPriorityHistory(db, target, false, [oldest]).map((row) => row.itemId)).toEqual([oldest]);
  });
});
