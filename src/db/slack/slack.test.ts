import { describe, expect, it } from 'vitest';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload, fixtureSlackTs } from '../../index/testing/sourceFixture';
import { initialSlackDownload, slackRepository, SLACK_FILE_NOT_DOWNLOADABLE } from './slack';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { documentText } from '../rag/indexer';
import { slackMessageKey, type SourceEnvelope, type SourceMutation, type SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'slack',
  repository: () => slackRepository,
  payload: (key) => fixturePayload(key, 'slack'),
  nativeKey: (key) => slackMessageKey('D1', fixtureSlackTs(key)),
});

type Payload = SourcePayloads['slack'];
const T = 'T0FIXTURE';
const party = (userId: string, name: string | null) => ({ userId, value: `slack:${T}:${userId}`, name, bot: false });
const ANA = party('U1ANA', 'Ana'),
  ME = party('U0ME', null);
function msg(ts: string, over: Partial<Payload> = {}): Payload {
  return {
    ...(fixturePayload('x', 'slack') as Payload),
    nativeKey: slackMessageKey('C1', ts),
    conversationId: 'C1',
    ts,
    conversation: { kind: 'channel', name: '#design', members: [] },
    participants: [{ role: 'sender', self: false, party: ANA }],
    ...over,
  } as Payload;
}
const profile = (over: Partial<Payload> = {}): Payload =>
  ({
    source: 'slack',
    type: 'profile',
    nativeKey: 'profile:U1ANA',
    teamId: T,
    userId: 'U1ANA',
    handle: `slack:${T}:U1ANA`,
    realName: 'Anna Lopez',
    displayName: 'anna',
    jobTitle: 'Designer',
    email: 'anna@example.com',
    phone: '+14155551234',
    bot: false,
    deactivated: false,
    external: false,
    self: false,
    context: 'work',
    title: 'Anna Lopez',
    timestamp: null,
    body: 'Designer',
    bodyFormat: 'text',
    bodyStatus: 'ok',
    ...over,
  }) as Payload;

function setup() {
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'slack', `slack:${T}:U0ME`).id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'slack-v1');
  const ingest = new SourceIngestion(db, { slack: slackRepository }, { limits: { records: 100, bytes: 1_000_000 } });
  let sequence = 0;
  const send = (mutations: SourceMutation[]): void => {
    ingest.accept(
      {
        contractVersion: 1,
        source: 'slack',
        accountId: account,
        streamId: 'slack-v1',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: `b${sequence}`,
        sequence,
        checkpoint: sequence,
        type: 'batch',
        terminal: false,
        mutations,
      } as SourceEnvelope,
      'available',
    );
    sequence++;
  };
  const record = (key: string) => readSourceRecords(db, account, [key]).get(key)!;
  return { db, account, send, record };
}
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const file = (key: string, downloadable = true) => ({
  key,
  name: 'a.png',
  title: 'A',
  mimeType: 'image/png',
  size: 8,
  mode: downloadable ? 'hosted' : 'external',
  downloadable,
  externalUrl: downloadable ? null : 'https://docs.google.com/document/d/abc/edit',
});

describe('Slack repository', () => {
  it('round-trips a channel message with files and reactions, and a profile card', () => {
    const t = setup();
    try {
      const m = msg('1700000100.000100', {
        attachments: [file('F1'), file('F2', false)],
        reactions: [{ emoji: 'tada', count: 2, self: true, users: [`slack:${T}:U0ME`, `slack:${T}:U1ANA`] }],
        threadTs: '1700000100.000100',
        replyCount: 3,
        mentionsSelf: true,
        deepLink: 'https://acme.slack.com/archives/C1/p1700000100000100',
      } as Partial<Payload>);
      t.send([
        { type: 'upsert', payload: m },
        { type: 'upsert', payload: profile() },
      ]);
      expect(slackRepository.readStored(t.db, t.record(m.nativeKey))?.payload).toEqual(m);
      expect(slackRepository.readStored(t.db, t.record('profile:U1ANA'))?.payload).toEqual(profile());
      expect(count(t.db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='pending'")).toBe(1);
      expect(
        count(
          t.db,
          "SELECT count(*) n FROM slack_attachment_downloads WHERE state='unavailable' AND error_code=?",
          SLACK_FILE_NOT_DOWNLOADABLE,
        ),
      ).toBe(1);
    } finally {
      t.db.close();
    }
  });

  // Value: protects=an edit makes one revision and stores its edit time, an unchanged re-delivery none; fails_when=edits are dropped or every re-delivery revises; why_new=the edit time was read through slackHeldMessages, removed as dead code; seam=none
  it('makes a revision for an edit and none for an unchanged re-delivery', () => {
    const t = setup();
    try {
      const m = msg('1700000100.000100');
      t.send([{ type: 'upsert', payload: m }]);
      const first = t.record(m.nativeKey).revision;
      t.send([{ type: 'upsert', payload: m }]);
      expect(t.record(m.nativeKey).revision).toBe(first);
      t.send([{ type: 'upsert', payload: { ...m, body: 'hello, edited', editedAt: 1700000200000 } as Payload }]);
      expect(t.record(m.nativeKey).revision).toBe(first + 1);
      expect(
        t.db.prepare('SELECT edited_at FROM slack_messages WHERE record_id=?').pluck().get(t.record(m.nativeKey).id),
      ).toBe(1700000200000);
    } finally {
      t.db.close();
    }
  });

  it('reads out retrieval text and handle parties for messages and card identifiers for profiles', () => {
    const t = setup();
    try {
      const dm = msg('1700000300.000100', {
        conversationId: 'D1',
        nativeKey: slackMessageKey('D1', '1700000300.000100'),
        conversation: { kind: 'im', name: 'Ana', members: [ANA] },
        participants: [
          { role: 'sender', self: false, party: ANA },
          { role: 'to', self: true, party: ME },
        ],
        body: 'lunch?',
      } as Partial<Payload>);
      t.send([
        { type: 'upsert', payload: dm },
        { type: 'upsert', payload: profile() },
      ]);
      const read = readRetrievalSource(t.db, t.record(dm.nativeKey))!;
      expect(read.context).toBe('work');
      expect(read.metadata).toMatchObject({
        source: 'slack',
        record: 'message',
        chatKind: 'im',
        threadRole: 'none',
        participants: [
          { role: 'sender', kind: 'handle', value: `slack:${T}:U1ANA`, name: 'Ana', self: false },
          { role: 'to', kind: 'handle', value: `slack:${T}:U0ME`, self: true },
        ],
      });
      expect(documentText(read)).toContain('lunch?');
      const card = readRetrievalSource(t.db, t.record('profile:U1ANA'))!;
      expect(card.metadata).toMatchObject({
        source: 'slack',
        record: 'profile',
        displayName: 'Anna Lopez',
        identifiers: [
          { kind: 'handle', value: `slack:${T}:U1ANA` },
          { kind: 'email', value: 'anna@example.com' },
          { kind: 'phone', value: '+14155551234' },
        ],
      });
    } finally {
      t.db.close();
    }
  });

  it('starts a download only for a file with bytes', () => {
    expect(initialSlackDownload({ downloadable: true, size: 24_999_999 })).toEqual({
      state: 'pending',
      error_code: null,
    });
    expect(initialSlackDownload({ downloadable: true, size: 25_000_000 })).toEqual({
      state: 'on-demand',
      error_code: null,
    });
    expect(initialSlackDownload({ downloadable: true, size: null })).toEqual({ state: 'on-demand', error_code: null });
    expect(initialSlackDownload({ downloadable: false, size: 1 })).toEqual({
      state: 'unavailable',
      error_code: SLACK_FILE_NOT_DOWNLOADABLE,
    });
  });
});
