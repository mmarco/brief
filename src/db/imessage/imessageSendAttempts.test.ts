import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import {
  acceptImessageBatch,
  authorizeImessageParts,
  claimImessagePart,
  settleImessagePart,
  expireImessageLaunchAuthorizations,
  getImessageBatch,
  imessagePreparedAuthorization,
  completeImessageDraftIfAccepted,
  expireImessageBatchAuthorizations,
} from './imessageSendAttempts';
import type { ImessageSendSnapshot } from '../../shared/web/imessageSend';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { listInboxSource } from '../source/sourceInspection';

describe('iMessage private send journal', () => {
  let db: Db;
  let accountId: string;
  let snapshot: ImessageSendSnapshot;
  beforeEach(() => {
    db = open(':memory:');
    accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
    snapshot = {
      accountId,
      draftId: 'draft-one',
      revision: 1,
      accountGeneration: 0,
      storeIdentity: 'fixture-store',
      target: { kind: 'direct', address: '+14155550123' },
      service: 'imessage',
      body: 'Hello',
      files: [],
    };
  });
  afterEach(() => db.close());

  it('accepts one immutable batch per account, draft, and revision', () => {
    const first = acceptImessageBatch(db, snapshot, 10);
    expect(acceptImessageBatch(db, snapshot, 11).id).toBe(first.id);
    expect(first.parts.map((part) => part.kind)).toEqual(['text']);
    expect(() => acceptImessageBatch(db, { ...snapshot, body: 'Changed' }, 12)).toThrow();
  });

  it('claims an authorization once and never replays after a crash', () => {
    const batch = acceptImessageBatch(db, snapshot, 10);
    const authorized = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 11);
    const part = authorized.parts[0]!;
    const authorizationId = imessagePreparedAuthorization(db, part.id)!;
    const binding = { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' };
    expect(claimImessagePart(db, part.id, authorizationId, binding, 12).id).toBe(part.id);
    expect(() => claimImessagePart(db, part.id, authorizationId, binding, 13)).toThrow();
    expireImessageLaunchAuthorizations(db, 12, 14);
    expect(getImessageBatch(db, accountId, batch.id)?.parts[0]?.state).toBe('uncertain');
    authorizeImessageParts(db, batch.id, 'send-remaining', 'request-two', 15);
    expect(imessagePreparedAuthorization(db, part.id)).toBeNull();
  });

  it('keeps acceptance distinct from observation', () => {
    const batch = acceptImessageBatch(db, snapshot, 10);
    const part = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 11).parts[0]!;
    claimImessagePart(
      db,
      part.id,
      imessagePreparedAuthorization(db, part.id)!,
      { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' },
      12,
    );
    expect(settleImessagePart(db, part.id, { kind: 'accepted' }, 13).state).toBe('accepted');
  });

  // Value: protects=an iMessage reply clears its chat only when Messages history shows it (spec "An iMessage part
  // that fails", D7); fails_when=acceptance alone clears the chat or writes a Done mark, or the observed Sent record
  // does not; seam=settleImessagePart + listInboxSource.
  it('leaves the chat in Needs your attention while accepted, and the observed Sent record moves it', () => {
    setDefaultLevels(db, { unknown: 'forward' }, 0);
    const message = (key: string, direction: 'incoming' | 'outgoing', timestamp: number) =>
      seedRecord(db, 'imessage', key, {
        accountKey: 'fixture:messages',
        edit: (p) => {
          if (p.source !== 'imessage') return;
          p.timestamp = timestamp;
          p.direction = direction;
          if (direction === 'outgoing')
            p.participants = [
              { role: 'sender', self: true, handle: null },
              { role: 'to', self: false, handle: { handle: '+15555550100', kind: 'phone', value: '+15555550100' } },
            ];
        },
      });
    const section = (bucket: 'attention' | 'caught-up') =>
      listInboxSource(db, { source: 'imessage', accountId, mode: 'prioritized', bucket, limit: 50 }).rows.map(
        (row) => row.id,
      );
    const incoming = message('incoming', 'incoming', Date.now() - 60_000);
    expect(section('attention')).toEqual([incoming.id]);
    const batch = acceptImessageBatch(db, snapshot, 10);
    const part = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 11).parts[0]!;
    claimImessagePart(
      db,
      part.id,
      imessagePreparedAuthorization(db, part.id)!,
      { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' },
      12,
    );
    expect(settleImessagePart(db, part.id, { kind: 'accepted' }, 13).state).toBe('accepted');
    // Accepted by Messages is not the user's turn: nothing clears, and no mark is written.
    expect(section('attention')).toEqual([incoming.id]);
    expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
    // Messages history shows the reply: the held Sent record clears the chat by the normal rule.
    message('reply', 'outgoing', Date.now());
    expect(section('attention')).toEqual([]);
    expect(section('caught-up')).toContain(incoming.id);
    expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
  });

  it('preserves a newer edit after the accepted revision finishes', () => {
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,body,revision,created_at,updated_at) VALUES(? ,?,'imessage','Hello',1,1,1)",
    ).run(snapshot.draftId, accountId);
    const batch = acceptImessageBatch(db, snapshot, 10);
    const part = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 11).parts[0]!;
    claimImessagePart(
      db,
      part.id,
      imessagePreparedAuthorization(db, part.id)!,
      { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' },
      12,
    );
    db.prepare("UPDATE chat_drafts SET body='Newer',revision=2 WHERE id=?").run(snapshot.draftId);
    settleImessagePart(db, part.id, { kind: 'accepted' }, 13);
    expect(completeImessageDraftIfAccepted(db, batch.id)).toBe(false);
    expect((db.prepare('SELECT body FROM chat_drafts WHERE id=?').get(snapshot.draftId) as { body: string }).body).toBe(
      'Newer',
    );
  });

  it('requires a new explicit request for an uncertain successor and expires untouched siblings', () => {
    snapshot.files = [{ id: 'a'.repeat(64), filename: 'photo.jpg', bytes: 16, sha256: 'b'.repeat(64) }];
    const batch = acceptImessageBatch(db, snapshot, 10);
    const authorized = authorizeImessageParts(db, batch.id, 'send-remaining', 'first-request', 11);
    const text = authorized.parts[0]!,
      file = authorized.parts[1]!;
    const firstAuth = imessagePreparedAuthorization(db, text.id)!;
    expect(imessagePreparedAuthorization(db, file.id)).toBeTruthy();
    claimImessagePart(db, text.id, firstAuth, { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' }, 12);
    settleImessagePart(db, text.id, { kind: 'uncertain', errorCode: 'lost-reply' }, 13);
    expireImessageBatchAuthorizations(db, batch.id, 14);
    expect(imessagePreparedAuthorization(db, file.id)).toBeNull();
    expect(() => authorizeImessageParts(db, batch.id, 'retry', 'retry-uncertain', 15, text.id)).toThrow();
    const repeated = authorizeImessageParts(db, batch.id, 'repeat-uncertain', 'repeat-confirmed', 16, text.id);
    const successor = repeated.parts.find((part) => part.predecessorId === text.id)!;
    expect(imessagePreparedAuthorization(db, successor.id)).toBeTruthy();
    expect(
      authorizeImessageParts(db, batch.id, 'repeat-uncertain', 'repeat-confirmed', 17, text.id).parts.filter(
        (part) => part.predecessorId === text.id,
      ),
    ).toHaveLength(1);
    expect(() => authorizeImessageParts(db, batch.id, 'cancel', 'repeat-confirmed', 18, file.id)).toThrow();
  });

  // REV-05 (complete-uat-ws08-compose-sending M02): Send remaining dispatches only parts proven unsent.
  const binding = (): { accountId: string; accountGeneration: number; storeIdentity: string } => ({
    accountId,
    accountGeneration: 0,
    storeIdentity: 'fixture-store',
  });
  const threeFiles = (): ImessageSendSnapshot['files'] =>
    ['a', 'c', 'e'].map((letter, index) => ({
      id: letter.repeat(64),
      filename: `photo-${index}.jpg`,
      bytes: 16,
      sha256: 'b'.repeat(64),
    }));
  const settle = (partId: string, at: number, outcome: Parameters<typeof settleImessagePart>[2]): void => {
    claimImessagePart(db, partId, imessagePreparedAuthorization(db, partId)!, binding(), at);
    settleImessagePart(db, partId, outcome, at + 1);
  };
  const authorizedIds = (batchId: string): string[] =>
    getImessageBatch(db, accountId, batchId)!
      .parts.filter((part) => imessagePreparedAuthorization(db, part.id))
      .map((part) => part.id);

  it('send-remaining authorizes only the never-attempted part beside accepted and uncertain parts', () => {
    snapshot.files = threeFiles().slice(0, 2);
    const batch = acceptImessageBatch(db, snapshot, 10);
    const [text, file, photo] = authorizeImessageParts(db, batch.id, 'send-remaining', 'first-send', 11).parts;
    settle(text!.id, 12, { kind: 'accepted' });
    settle(file!.id, 14, { kind: 'uncertain', errorCode: 'lost-reply' });
    expireImessageBatchAuthorizations(db, batch.id, 16);
    expect(authorizedIds(batch.id)).toEqual([]);
    const next = authorizeImessageParts(db, batch.id, 'send-remaining', 'send-remaining', 17);
    expect(next.parts.map((part) => [part.kind, part.state])).toEqual([
      ['text', 'accepted'],
      ['file', 'uncertain'],
      ['file', 'prepared'],
    ]);
    expect(authorizedIds(batch.id)).toEqual([photo!.id]);
    expect(next.parts.some((part) => part.predecessorId)).toBe(false);
  });

  it('send-remaining includes a failed-before-dispatch part and no uncertain part', () => {
    snapshot.files = threeFiles();
    const batch = acceptImessageBatch(db, snapshot, 10);
    const [text, failed, uncertain, untouched] = authorizeImessageParts(
      db,
      batch.id,
      'send-remaining',
      'first-send',
      11,
    ).parts;
    settle(text!.id, 12, { kind: 'accepted' });
    settle(failed!.id, 14, { kind: 'failed-before-dispatch', errorCode: 'imessage-send-preflight-failed' });
    settle(uncertain!.id, 16, { kind: 'uncertain', errorCode: 'lost-reply' });
    expireImessageBatchAuthorizations(db, batch.id, 18);
    authorizeImessageParts(db, batch.id, 'send-remaining', 'send-remaining', 19);
    expect(authorizedIds(batch.id)).toEqual([failed!.id, untouched!.id]);
    expect(imessagePreparedAuthorization(db, uncertain!.id)).toBeNull();
    expect(imessagePreparedAuthorization(db, text!.id)).toBeNull();
  });
});
