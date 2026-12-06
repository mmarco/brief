/**
 * The one owner of "mentions the user" (add-ask-attention-filters, D2): a
 * Slack message with a direct mention matches; a broadcast does not; a source
 * that reports no mentions matches nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { mentionsMeSql } from './recordMentions';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from '../testing/slack';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const mentioning = () =>
  (
    db.prepare(`SELECT d.record_id FROM rag_documents d WHERE ${mentionsMeSql('d')}`).all() as { record_id: string }[]
  ).map((r) => r.record_id);

describe('mentionsMeSql', () => {
  // Value: protects=mentionsMe matches only direct mentions of the user, in muted channels too, and never a broadcast or another source; fails_when=the rule reads text, counts @channel/@here, or matches Gmail; why_new=the owner is new; seam=none
  it('matches a direct Slack mention, in a muted channel too, and no broadcast or other source', async () => {
    const t = slackHarness(
      [catalogEntry('C1', 'channel', { name: 'eng' }), catalogEntry('C2', 'channel', { name: 'muted', muted: true })],
      db,
    );
    const ana = party('U1ANA', 'Anna');
    const m = {
      direct: slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000),
        from: ana,
        body: 'hi <@U0ME>',
        mentionsSelf: true,
      }),
      muted: slackMessage({
        conversation: 'C2',
        ts: slackTs(1_790_000_060),
        from: ana,
        body: 'ping <@U0ME>',
        mentionsSelf: true,
      }),
      channel: slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_120),
        from: ana,
        body: '<!channel> deploy at 5',
      }),
      here: slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_180), from: ana, body: '<!here> standup' }),
    };
    t.send(Object.values(m));
    seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        p.body = '@me please review';
      },
    });
    await indexAll(db);
    expect(mentioning().sort()).toEqual([t.record(m.direct.nativeKey).id, t.record(m.muted.nativeKey).id].sort());
  });

  it('reads the mentions from their partial index, never every Slack message', () => {
    const lines = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT d.record_id FROM rag_documents d INDEXED BY sqlite_autoindex_rag_documents_1 WHERE ${mentionsMeSql('d')}`,
        )
        .all() as { detail: string }[]
    ).map((l) => l.detail);
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^SCAN slack_messages USING COVERING INDEX slack_messages_mentions$/),
      ]),
    );
    expect(lines.some((l) => /^SCAN (d|rag_documents)\b/.test(l))).toBe(false);
  });
});
