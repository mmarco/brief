/**
 * The exact-message star owner (complete-uat-ws03-chat-threads-stars D4–D6, D9): one row per starred record, its
 * sync state machine, the reconciliation fence and boot repair. Records come from the production repositories
 * (seedRecord, the Slack harness, the retention fixture), never hand-written source rows.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import {
  beginStarDispatch,
  effectiveMessageStarSql,
  failStarDispatch,
  finishStarDispatch,
  messageStarStates,
  observeProviderStar,
  repairInterruptedStars,
  setMessageStar,
} from './messageStars';
import { observeMessageSighting } from './messageStarLifecycle';

let db: Db;
let fixture: RetentionFixture | undefined;
beforeEach(() => (db = open(':memory:')));
afterEach(() => {
  db.close();
  fixture?.close();
  fixture = undefined;
});
const NOW = 1_800_000_000_000;
const row = (id: string, on: Db = db) =>
  on
    .prepare('SELECT starred,revision,sync,sent_revision,failure,confirmed_at FROM message_stars WHERE record_id=?')
    .get(id) as
    | {
        starred: number;
        revision: number;
        sync: string;
        sent_revision: number | null;
        failure: string | null;
        confirmed_at: number | null;
      }
    | undefined;
const state = (id: string, on: Db = db) => messageStarStates(on, [id])[0]!;
/** A Gmail message of a connected account (enabled: a disconnected one never dispatches). */
const gmail = (key: string, starred = false) => {
  const record = seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = starred ? ['STARRED', 'INBOX'] : ['INBOX'];
    },
  });
  setSourceEnabled(db, record.account_id, true);
  return record;
};
const effective = (id: string, source: 'gmail' | 'slack' | 'apple-mail' | 'whatsapp' | 'imessage') =>
  db
    .prepare(`SELECT ${effectiveMessageStarSql('@id', source)} v`)
    .pluck()
    .get({ id }) as number;
/** The effective star read in place over the caller's typed row (attentionSourceFacts' form). */
const effectiveTyped = (id: string, source: 'apple-mail' | 'whatsapp', table: string) =>
  db
    .prepare(`SELECT ${effectiveMessageStarSql('m.record_id', source, 'm')} v FROM ${table} m WHERE m.record_id=@id`)
    .pluck()
    .get({ id }) as number;

it('a missing Gmail star grant names its owning Google account for permission recovery', () => {
  const record = gmail('consent-account');
  setMessageStar(db, record.id, true, true, NOW, false);
  const key = db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(record.account_id);
  expect(state(record.id)).toMatchObject({ failure: 'consent', accountKey: key });
});

describe('local stars', () => {
  it('local star persists and unstar deletes the row', () => {
    const record = seedRecord(db, 'slack', 'local');
    expect(setMessageStar(db, record.id, true, false, NOW)).toEqual({ revision: 1, sync: 'local' });
    expect(row(record.id)).toMatchObject({ starred: 1, revision: 1, sync: 'local', failure: null });
    expect(state(record.id)).toEqual({
      recordId: record.id,
      starred: true,
      sync: 'local',
      failure: null,
      providerOrigin: null,
    });
    expect(effective(record.id, 'slack')).toBe(1);
    expect(setMessageStar(db, record.id, false, false, NOW + 1)).toMatchObject({ sync: 'local' });
    expect(row(record.id)).toBeUndefined();
    expect(state(record.id)).toMatchObject({ starred: false, sync: 'provider', failure: null });
    expect(effective(record.id, 'slack')).toBe(0);
  });

  it('equal native ids in two accounts are independent', () => {
    const first = slackHarness([catalogEntry('C1', 'channel')], db);
    const second = slackHarness([catalogEntry('C1', 'channel')], db, { team: 'T2SECOND', self: 'U9ME' });
    const message = slackMessage({ conversation: 'C1', ts: '1700000300.000001', from: party('U1') });
    first.send([message]);
    second.send([message]);
    const id = (account: string) =>
      db
        .prepare("SELECT record_id FROM slack_messages WHERE account_id=? AND ts='1700000300.000001'")
        .pluck()
        .get(account) as string;
    const [a, b] = [id(first.account), id(second.account)];
    expect(a).not.toBe(b);
    setMessageStar(db, a, true, false, NOW);
    expect(state(a).starred).toBe(true);
    expect(state(b).starred).toBe(false);
    expect(row(b)).toBeUndefined();
  });

  // unify-inbox-stars D2: on Apple Mail and WhatsApp the provider star is the effective star until a Brief choice.
  it('a flagged Apple Mail message is starred until a Brief-local unstar, which a source sighting keeps', () => {
    const record = seedRecord(db, 'apple-mail', 'flagged');
    db.prepare('UPDATE apple_mail_messages SET flagged=1 WHERE record_id=?').run(record.id);
    expect(row(record.id)).toBeUndefined();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'provider', providerOrigin: 'apple-mail' });
    expect(effective(record.id, 'apple-mail')).toBe(1);
    expect(effectiveTyped(record.id, 'apple-mail', 'apple_mail_messages')).toBe(1);
    expect(setMessageStar(db, record.id, false, false, NOW)).toMatchObject({ sync: 'local' });
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'local' });
    expect(state(record.id)).toMatchObject({ starred: false, sync: 'local', providerOrigin: 'apple-mail' });
    expect(effective(record.id, 'apple-mail')).toBe(0);
    expect(effectiveTyped(record.id, 'apple-mail', 'apple_mail_messages')).toBe(0);
    // A later Mail check sees the flag again: the Brief choice stays.
    observeMessageSighting(db, record.id, NOW + 10);
    observeProviderStar(db, record.id, true, NOW + 10);
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'local' });
    expect(setMessageStar(db, record.id, true, false, NOW + 20)).toMatchObject({ sync: 'local' });
    expect(row(record.id)).toMatchObject({ starred: 1, sync: 'local' });
    expect(effective(record.id, 'apple-mail')).toBe(1);
  });

  it('a WhatsApp starred message is starred until a Brief-local unstar', () => {
    const record = seedRecord(db, 'whatsapp', 'starred');
    db.prepare(
      'INSERT INTO whatsapp_starred_messages SELECT account_id,chat_jid,message_id,1 FROM whatsapp_messages WHERE record_id=?',
    ).run(record.id);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'provider', providerOrigin: 'whatsapp' });
    expect(effective(record.id, 'whatsapp')).toBe(1);
    setMessageStar(db, record.id, false, false, NOW);
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'local' });
    expect(effective(record.id, 'whatsapp')).toBe(0);
    observeMessageSighting(db, record.id, NOW + 10);
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'local' });
  });

  it('an unstar without a provider star deletes the row on Apple Mail, WhatsApp, Slack and Messages', () => {
    for (const source of ['apple-mail', 'whatsapp', 'slack', 'imessage'] as const) {
      const record = seedRecord(db, source, `plain-${source}`);
      setMessageStar(db, record.id, true, false, NOW);
      expect(effective(record.id, source)).toBe(1);
      setMessageStar(db, record.id, false, false, NOW + 1);
      expect(row(record.id)).toBeUndefined();
      expect(effective(record.id, source)).toBe(0);
      expect(state(record.id)).toMatchObject({ starred: false, sync: 'provider', providerOrigin: null });
    }
  });

  it('a local unstar of a provider-starred Gmail message keeps an unstarred row, so the provider column does not win', () => {
    const record = gmail('provider', true);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'provider', providerOrigin: 'gmail' });
    setMessageStar(db, record.id, false, false, NOW);
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'local' });
    expect(state(record.id)).toMatchObject({ starred: false, sync: 'local', providerOrigin: 'gmail' });
    expect(effective(record.id, 'gmail')).toBe(0);
  });
});

describe('native sync', () => {
  it('native source with grant starts saving; without grant is not-synced/consent', () => {
    const granted = gmail('granted'),
      missing = gmail('missing');
    expect(setMessageStar(db, granted.id, true, true, NOW, true)).toEqual({ revision: 1, sync: 'saving' });
    expect(state(granted.id)).toMatchObject({ starred: true, sync: 'saving', failure: null });
    expect(setMessageStar(db, missing.id, true, true, NOW, false)).toEqual({ revision: 1, sync: 'not-synced' });
    expect(state(missing.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'consent' });
    // Only a dispatchable row is handed to a writer.
    expect(beginStarDispatch(db, missing.id)).toBeNull();
    const message = db.prepare('SELECT message_id FROM gmail_messages WHERE record_id=?').pluck().get(granted.id);
    expect(beginStarDispatch(db, granted.id)).toEqual({
      recordId: granted.id,
      accountId: granted.account_id,
      source: 'gmail',
      nativeMessageId: message,
      revision: 1,
      starred: true,
    });
    expect(row(granted.id)).toMatchObject({ sent_revision: 1, sync: 'saving' });
  });

  it('newest revision wins: finish with an older revision leaves saving for one more write', () => {
    const record = gmail('toggle');
    setMessageStar(db, record.id, true, true, NOW, true);
    expect(beginStarDispatch(db, record.id)).toMatchObject({ revision: 1, starred: true });
    setMessageStar(db, record.id, false, true, NOW + 1, true);
    expect(finishStarDispatch(db, record.id, 1, NOW + 2)).toBe(true);
    expect(row(record.id)).toMatchObject({ starred: 0, revision: 2, sync: 'saving', sent_revision: 1 });
    expect(beginStarDispatch(db, record.id)).toMatchObject({ revision: 2, starred: false });
    expect(finishStarDispatch(db, record.id, 2, NOW + 3)).toBe(false);
    expect(row(record.id)).toMatchObject({ starred: 0, sync: 'synced', sent_revision: 2, confirmed_at: NOW + 3 });
    expect(state(record.id)).toMatchObject({ starred: false, sync: 'synced', failure: null });
  });

  it('a failed write keeps the choice as not-synced with its code; a stale result changes nothing', () => {
    const record = gmail('fail');
    setMessageStar(db, record.id, true, true, NOW, true);
    beginStarDispatch(db, record.id);
    failStarDispatch(db, record.id, 1, 'network', NOW + 1);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'network' });
    // A late success for the same write after the failure was recorded is no Synced.
    expect(finishStarDispatch(db, record.id, 1, NOW + 2)).toBe(false);
    expect(row(record.id)).toMatchObject({ sync: 'not-synced', failure: 'network' });
  });

  it('a retained disconnected account keeps its star and never dispatches', () => {
    const record = gmail('kept');
    setMessageStar(db, record.id, true, true, NOW, true);
    setSourceEnabled(db, record.account_id, false);
    expect(beginStarDispatch(db, record.id, NOW + 1)).toBeNull();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'consent' });
  });

  it('boot repair turns saving into not-synced/interrupted and returns the count', () => {
    const a = gmail('a'),
      b = gmail('b'),
      c = seedRecord(db, 'slack', 'c');
    setMessageStar(db, a.id, true, true, NOW, true);
    setMessageStar(db, b.id, false, true, NOW, true);
    setMessageStar(db, c.id, true, false, NOW);
    beginStarDispatch(db, a.id);
    expect(repairInterruptedStars(db, NOW + 5)).toBe(2);
    expect(state(a.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'interrupted' });
    expect(state(b.id)).toMatchObject({ starred: false, sync: 'not-synced', failure: 'interrupted' });
    expect(state(c.id)).toMatchObject({ starred: true, sync: 'local' });
    expect(repairInterruptedStars(db, NOW + 6)).toBe(0);
  });
});

describe('refusals', () => {
  it('refuses a record of an account pending deletion', () => {
    const record = gmail('removing');
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    expect(() => setMessageStar(db, record.id, true, false, NOW)).toThrow('inbox-account-removing');
    expect(row(record.id)).toBeUndefined();
  });

  it('refuses a missing target', () => {
    expect(() => setMessageStar(db, 'no-such-record', true, false, NOW)).toThrow('message-star-target-missing');
    // Only a mail or chat message takes a star.
    const note = seedRecord(db, 'apple-notes', 'note');
    expect(() => setMessageStar(db, note.id, true, false, NOW)).toThrow('message-star-target-missing');
  });

  it('retained source-deleted record only takes a local star', () => {
    fixture = createRetentionFixture('gmail', { now: () => NOW });
    fixture.deliver('a', 'kept');
    const id = fixture.recordId('a');
    fixture.proveDeletion('a');
    expect(fixture.status(id)?.state).toBe('deleted-at-source');
    expect(setMessageStar(fixture.db, id, true, true, NOW, true)).toEqual({ revision: 1, sync: 'local' });
    expect(state(id, fixture.db)).toMatchObject({ starred: true, sync: 'local' });
    expect(beginStarDispatch(fixture.db, id)).toBeNull();
  });
});

describe('observeProviderStar (design D6)', () => {
  it('pending choice survives an observation', () => {
    const saving = gmail('saving', true),
      failed = gmail('failed', true);
    setMessageStar(db, saving.id, false, true, NOW, true);
    setMessageStar(db, failed.id, false, true, NOW, false);
    observeProviderStar(db, saving.id, true, NOW + 10);
    observeProviderStar(db, failed.id, true, NOW + 10);
    expect(state(saving.id)).toMatchObject({ starred: false, sync: 'saving' });
    expect(state(failed.id)).toMatchObject({ starred: false, sync: 'not-synced', failure: 'consent' });
  });

  it('a check started before the write does not undo it', () => {
    const record = gmail('stale');
    setMessageStar(db, record.id, true, true, NOW, true);
    beginStarDispatch(db, record.id);
    finishStarDispatch(db, record.id, 1, NOW + 100);
    // A check that started before the confirmation commits the message without STARRED.
    observeProviderStar(db, record.id, false, NOW + 50);
    expect(row(record.id)).toMatchObject({ sync: 'synced', starred: 1 });
    expect(effective(record.id, 'gmail')).toBe(1);
    // One that started exactly at the confirmation is still stale.
    observeProviderStar(db, record.id, false, NOW + 100);
    expect(row(record.id)).toBeDefined();
  });

  it('a later check adopts a provider change and deletes the row', () => {
    const record = gmail('later');
    setMessageStar(db, record.id, true, true, NOW, true);
    beginStarDispatch(db, record.id);
    finishStarDispatch(db, record.id, 1, NOW + 100);
    observeProviderStar(db, record.id, false, NOW + 101);
    expect(row(record.id)).toBeUndefined();
    // The provider column is the truth again: the message was not starred there.
    expect(state(record.id)).toMatchObject({ starred: false, sync: 'provider' });
    expect(effective(record.id, 'gmail')).toBe(0);
  });

  it('never touches an Only in Brief row', () => {
    const record = seedRecord(db, 'slack', 'local-observed');
    setMessageStar(db, record.id, true, false, NOW);
    observeProviderStar(db, record.id, false, NOW + 1);
    expect(row(record.id)).toMatchObject({ sync: 'local', starred: 1 });
  });
});
