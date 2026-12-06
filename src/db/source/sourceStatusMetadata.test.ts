import { expect, it, vi } from 'vitest';
import { open } from '../index';
import { seedRecord } from '../rag/testing';
import { ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import { setChatCoverage } from '../whatsapp/whatsappAccounts';
import { catalogEntry, party, slackHarness, slackMessage, slackTs, TEAM } from '../testing/slack';
import {
  accountStatusFacts,
  readSourceStatusFacts,
  readWhatsappHistory,
  statusAccounts,
  statusRecordCount,
} from './sourceStatusMetadata';
it('returns exact metadata only, yielding per account and preserving records', async () => {
  const db = open(':memory:');
  try {
    seedRecord(db, 'gmail', 'one');
    seedRecord(db, 'apple-calendar', 'one');
    const before = db.prepare('SELECT * FROM source_records').all();
    const pause = vi.fn(async () => {});
    const facts = await readSourceStatusFacts(db, pause);
    expect(pause).toHaveBeenCalledTimes(2);
    for (const a of statusAccounts(db))
      expect(facts[a.id]).toEqual({ records: 1, liveRecords: 1, generation: a.generation });
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(before);
    expect(() => statusRecordCount({}, 'new')).toThrow('source-status-unavailable');
    db.prepare("UPDATE source_records SET state='deleted' WHERE kind='gmail'").run();
    expect(
      accountStatusFacts(
        db,
        statusAccounts(db).find((a) => a.source === 'gmail')!,
      ),
    ).toMatchObject({ liveRecords: 0 });
  } finally {
    db.close();
  }
});
it('focused history never reads mail and preserves retained coverage while excluding deleting/removed accounts', () => {
  const db = open(':memory:');
  try {
    expect(readWhatsappHistory(db)).toEqual({});
    const retained = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+14155552671'),
      deleting = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+14155552672');
    setSourceEnabled(db, retained.id, false);
    setChatCoverage(db, retained.id, 'chat', 'unanswered', { now: 1, oldestAt: null });
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(deleting.id);
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/gmail|apple_mail/.test(sql)) throw Error('unrelated mail read');
      return prepare(sql);
    });
    expect(readWhatsappHistory(db)).toEqual({
      [retained.id]: { chats: 1, reached: 0, exhausted: 0, pending: 0, unanswered: 1 },
    });
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(retained.id);
    expect(readWhatsappHistory(db)).toEqual({});
  } finally {
    db.close();
  }
});
// Value: protects=Settings' Slack row counts messages only (profile cards are not Content, D117) and carries Free up space's reclaimable size (D120); fails_when=the Slack branch is dropped: cards are counted and the suggestion never shows; why_new=no test read Slack status facts; seam=none
it('counts a Slack workspace by its messages, never its profile cards, and carries what Free up space would reclaim', () => {
  const NOW = Date.UTC(2026, 9, 1);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const t = slackHarness([catalogEntry('C1', 'channel')]);
  try {
    const S = Math.floor(NOW / 1000),
      big = 120 * 1024 * 1024;
    t.send([
      slackMessage({
        conversation: 'C1',
        ts: slackTs(S - 200 * 86_400),
        from: party('U1ANA', 'Anna'),
        attachments: [
          {
            key: 'F1',
            name: 'deck.pdf',
            title: null,
            mimeType: 'application/pdf',
            size: big,
            mode: 'hosted',
            downloadable: true,
            externalUrl: null,
          },
        ],
      }),
      slackMessage({ conversation: 'C1', ts: slackTs(S - 60), from: party('U1ANA', 'Anna') }),
      {
        source: 'slack',
        type: 'profile',
        nativeKey: 'profile:U1ANA',
        teamId: TEAM,
        userId: 'U1ANA',
        handle: `slack:${TEAM}:U1ANA`,
        realName: 'Anna',
        displayName: null,
        jobTitle: null,
        email: null,
        phone: null,
        bot: false,
        deactivated: false,
        external: false,
        self: false,
        context: 'work',
        title: 'Anna',
        timestamp: null,
        body: '',
        bodyFormat: 'text',
        bodyStatus: 'source-empty',
      },
    ]);
    t.db
      .prepare("UPDATE slack_attachment_downloads SET state='downloaded',relative_path='x/deck.pdf',byte_count=?")
      .run(big);
    const account = statusAccounts(t.db).find((a) => a.source === 'slack')!;
    expect(accountStatusFacts(t.db, account)).toEqual({
      liveRecords: 3,
      records: 2,
      generation: account.generation,
      slackReclaim: { files: 1, bytes: big, suggest: true },
    });
  } finally {
    t.db.close();
    vi.useRealTimers();
  }
});
