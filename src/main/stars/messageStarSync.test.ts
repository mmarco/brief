/**
 * Main's star dispatch (complete-uat-ws03-chat-threads-stars D5) over a real profile in memory and a fake StarWriter:
 * one write in flight per record, newest choice wins with one more write, fixed failure codes, account removal, no
 * dispatch without a writer, and boot repair that never sends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import {
  messageStarStates,
  repairInterruptedStars,
  setMessageStar,
  type StarTarget,
} from '../../db/stars/messageStars';
import type { StarFailure } from '../../shared/web/messageStars';
import { MessageStarSync, type StarWriter } from './messageStarSync';
import { setConversationStar } from '../../db/inbox/conversationStar';
import { gmailStarSyncGranted, gmailStarWriter, type GmailStarDeps } from './gmailStars';
import {
  outlookStarSyncGranted,
  outlookStarTokenFailure,
  outlookStarWriter,
  type OutlookStarDeps,
} from './outlookStars';
import { upsertMicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import { MicrosoftAuthError } from '../microsoft/authPort';
import { MicrosoftSignInCancelledError } from '../microsoft/microsoftConnection';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
const NOW = 1_800_000_000_000;

const gmail = (key: string) => {
  const record = seedRecord(db, 'gmail', key);
  setSourceEnabled(db, record.account_id, true);
  return record;
};
const state = (id: string) => messageStarStates(db, [id])[0]!;

type Result = { ok: true } | { ok: false; failure: StarFailure };
/** A writer whose writes settle only when the test says so. */
function heldWriter() {
  const calls: Array<{ target: StarTarget; starred: boolean; signal: AbortSignal; settle: (r: Result) => void }> = [];
  let inFlight = 0,
    most = 0;
  const writer: StarWriter = {
    write: (target, starred, signal) =>
      new Promise<Result>((resolve) => {
        inFlight++;
        most = Math.max(most, inFlight);
        calls.push({
          target,
          starred,
          signal,
          settle: (r) => {
            inFlight--;
            resolve(r);
          },
        });
      }),
  };
  return { writer, calls, most: () => most };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};
const sync = (writer: StarWriter | null, announce = vi.fn()) =>
  new MessageStarSync({
    db: () => db,
    writers: writer ? { gmail: writer } : {},
    granted: () => true,
    announce,
    now: () => NOW + 100,
  });

describe('MessageStarSync', () => {
  it('one write in flight per record; the newest choice is sent once more', async () => {
    const record = gmail('toggle');
    const held = heldWriter(),
      announce = vi.fn();
    const s = sync(held.writer, announce);
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await flush();
    expect(held.calls).toHaveLength(1);
    // Unstar and star again while the first write is in flight: no second write starts.
    setMessageStar(db, record.id, false, true, NOW + 1, true);
    s.enqueue(record.id);
    setMessageStar(db, record.id, true, true, NOW + 2, true);
    s.enqueue(record.id);
    await flush();
    expect(held.calls).toHaveLength(1);
    held.calls[0]!.settle({ ok: true });
    await flush();
    // One more write, for the newest choice (revision 3, starred).
    expect(held.calls).toHaveLength(2);
    expect(held.calls[1]).toMatchObject({ starred: true, target: { recordId: record.id, source: 'gmail' } });
    expect(state(record.id).sync).toBe('saving');
    held.calls[1]!.settle({ ok: true });
    await s.idle();
    expect(held.calls).toHaveLength(2);
    expect(held.most()).toBe(1);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'synced', failure: null });
    expect(announce).toHaveBeenCalledWith([record.account_id]);
  });

  // Value: protects=rows that the conversation star owner committed dispatch through the same entry point, one write
  // per message, with no second provider path (unify-inbox-stars D4); fails_when=enqueue only sends rows that
  // setMessageStar wrote; why_new=unify-inbox-stars 3.2; seam=writer
  it('dispatches each saving row of a conversation Remove star once', async () => {
    const records = ['c1', 'c2'].map((key, i) =>
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.labels = ['STARRED', 'INBOX'];
            p.threadId = 'T1';
            p.timestamp = 100 + i;
          }
        },
      }),
    );
    setSourceEnabled(db, records[0]!.account_id, true);
    const write = vi.fn<StarWriter['write']>(async () => ({ ok: true }));
    const s = sync({ write });
    const { dispatch } = setConversationStar(
      db,
      { source: 'gmail', accountId: records[0]!.account_id, identity: { kind: 'native', id: 'T1' } },
      false,
      NOW,
      true,
    );
    for (const id of dispatch) s.enqueue(id);
    await s.idle();
    expect(write.mock.calls.map(([target, starred]) => [target.recordId, starred]).sort()).toEqual(
      records.map((r) => [r.id, false]).sort(),
    );
    for (const r of records) expect(state(r.id)).toMatchObject({ starred: false, sync: 'synced' });
  });

  // Value: protects=a Remove star over many starred messages sends at most 4 provider writes at once per account, and the
  // rest wait and then send; another account is not held back and an account that starts deletion meanwhile sends
  // nothing more (unify-inbox-stars review Minor 2); fails_when=enqueue starts every write at once; why_new=
  // unify-inbox-stars fix round 1; seam=writer
  it('sends at most 4 writes at once per account; the rest wait, then send', async () => {
    const records = Array.from({ length: 6 }, (_, i) => gmail(`many-${i}`));
    const other = seedRecord(db, 'gmail', 'other-account', { accountKey: 'second' });
    setSourceEnabled(db, other.account_id, true);
    const held = heldWriter();
    const s = sync(held.writer);
    for (const r of [...records, other]) {
      setMessageStar(db, r.id, true, true, NOW, true);
      s.enqueue(r.id);
    }
    await flush();
    // 4 of the first account and the one of the second account.
    expect(held.calls.map((c) => c.target.accountId).filter((a) => a === records[0]!.account_id)).toHaveLength(4);
    expect(held.calls.some((c) => c.target.recordId === other.id)).toBe(true);
    for (const call of [...held.calls]) call.settle({ ok: true });
    await flush();
    expect(held.calls).toHaveLength(7);
    for (const call of held.calls.slice(5)) call.settle({ ok: true });
    await s.idle();
    for (const r of [...records, other]) expect(state(r.id)).toMatchObject({ starred: true, sync: 'synced' });
    expect(held.most()).toBe(5);
  });

  // Value: protects=a write that waits for its account slot reads the choice only after the wait, so a choice changed
  // meanwhile goes out once with its newest value, and nothing is stamped as sent before it is sent (final review Minor
  // 2); fails_when=beginStarDispatch runs before the wait; why_new=unify-inbox-stars final fix wave; seam=writer
  it('a write waiting for its slot sends only the newest choice, once', async () => {
    const busy = Array.from({ length: 4 }, (_, i) => gmail(`busy-${i}`));
    const late = gmail('late');
    const held = heldWriter();
    const s = sync(held.writer);
    for (const r of busy) {
      setMessageStar(db, r.id, true, true, NOW, true);
      s.enqueue(r.id);
    }
    setMessageStar(db, late.id, true, true, NOW, true);
    s.enqueue(late.id);
    await flush();
    expect(held.calls).toHaveLength(4);
    const sent = () => db.prepare('SELECT sent_revision FROM message_stars WHERE record_id=?').pluck().get(late.id);
    expect(sent()).toBeNull();
    setMessageStar(db, late.id, false, true, NOW + 1, true);
    s.enqueue(late.id);
    for (const call of held.calls) call.settle({ ok: true });
    await flush();
    const lateCalls = () => held.calls.filter((c) => c.target.recordId === late.id);
    expect(lateCalls().map((c) => c.starred)).toEqual([false]);
    lateCalls()[0]!.settle({ ok: true });
    await s.idle();
    expect(lateCalls()).toHaveLength(1);
    expect(state(late.id)).toMatchObject({ starred: false, sync: 'synced' });
  });

  it('a write waiting for its account slot ends removing, unsent, when the account starts deletion', async () => {
    const records = Array.from({ length: 5 }, (_, i) => gmail(`wait-${i}`));
    const held = heldWriter();
    const s = sync(held.writer);
    for (const r of records) {
      setMessageStar(db, r.id, false, true, NOW, true);
      s.enqueue(r.id);
    }
    await flush();
    expect(held.calls).toHaveLength(4);
    const waiting = records.find((r) => !held.calls.some((c) => c.target.recordId === r.id))!;
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(waiting.account_id);
    s.abortAccount(waiting.account_id);
    for (const call of held.calls) call.settle({ ok: true });
    await s.idle();
    expect(held.calls).toHaveLength(4);
    expect(state(waiting.id)).toMatchObject({ sync: 'not-synced', failure: 'removing' });
  });

  it('failure keeps the choice as not-synced with its code', async () => {
    const record = gmail('fails');
    const writer: StarWriter = { write: vi.fn(async () => ({ ok: false, failure: 'network' }) as const) };
    const s = sync(writer);
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await s.idle();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'network' });
    // Nothing retries by itself.
    await flush();
    expect(writer.write).toHaveBeenCalledTimes(1);
  });

  it('an account removing aborts and records removing', async () => {
    const record = gmail('removing');
    const held = heldWriter();
    const s = sync(held.writer);
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await flush();
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    s.abortAccount(record.account_id);
    expect(held.calls[0]!.signal.aborted).toBe(true);
    // Even a success reported after the abort is no success.
    held.calls[0]!.settle({ ok: true });
    await s.idle();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'removing' });
  });

  it('a success reported after the account started deletion is no success', async () => {
    const record = gmail('late');
    const held = heldWriter();
    const s = sync(held.writer);
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await flush();
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    held.calls[0]!.settle({ ok: true });
    await s.idle();
    expect(state(record.id)).toMatchObject({ sync: 'not-synced', failure: 'removing' });
  });

  it('no writer for a local source means no dispatch', async () => {
    const held = heldWriter();
    const s = sync(held.writer);
    const local = seedRecord(db, 'slack', 'local');
    setMessageStar(db, local.id, true, false, NOW);
    s.enqueue(local.id);
    await s.idle();
    expect(held.calls).toHaveLength(0);
    expect(state(local.id)).toMatchObject({ starred: true, sync: 'local' });
    // A native choice whose source has no registered writer is refused, never sent.
    const record = gmail('no-writer');
    setMessageStar(db, record.id, true, true, NOW, true);
    const bare = sync(null);
    bare.enqueue(record.id);
    await bare.idle();
    expect(state(record.id)).toMatchObject({ sync: 'not-synced', failure: 'refused' });
  });

  it('rechecks the grant before every dispatch', async () => {
    const record = gmail('revoked');
    const held = heldWriter();
    const s = new MessageStarSync({
      db: () => db,
      writers: { gmail: held.writer },
      granted: () => false,
      announce: vi.fn(),
      now: () => NOW,
    });
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await s.idle();
    expect(held.calls).toHaveLength(0);
    expect(state(record.id)).toMatchObject({ sync: 'not-synced', failure: 'consent' });
  });

  // Value: protects=a db write the runner cannot commit (writeWithoutHolding gave up, an I/O error) never leaves a star
  // Saving… forever with no Retry, and never sends the provider write again; fails_when=the runner's catch only logs,
  // or records `network` for a write whose provider outcome is unknown; why_new=WS-03 review finding 2; seam=a db whose
  // chosen transactions throw
  describe('a db write that throws', () => {
    /** The real db, except that the transactions numbered in `failing` (1-based, in call order) throw. */
    const failingDb = (failing: number[]) => {
      let calls = 0;
      return new Proxy(db, {
        get(target, prop) {
          if (prop === 'transaction') {
            calls++;
            if (failing.includes(calls))
              return () => ({
                immediate: () => {
                  throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' });
                },
              });
          }
          const value = Reflect.get(target, prop, target) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    };
    const throwing = (failing: number[], writer: StarWriter) => {
      const proxy = failingDb(failing);
      return new MessageStarSync({
        db: () => proxy,
        writers: { gmail: writer },
        granted: () => true,
        announce: vi.fn(),
        now: () => NOW + 100,
        recoveryDelaysMs: [0, 0, 0],
      });
    };

    it('a confirmation that cannot be recorded ends interrupted, and the write is never sent again', async () => {
      const record = gmail('finish-throws');
      const writer: StarWriter = { write: vi.fn(async () => ({ ok: true }) as const) };
      const s = throwing([2], writer);
      setMessageStar(db, record.id, true, true, NOW, true);
      s.enqueue(record.id);
      await s.idle();
      expect(writer.write).toHaveBeenCalledTimes(1);
      expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'interrupted' });
    });

    it('a dispatch that cannot begin sends nothing and ends interrupted', async () => {
      const record = gmail('begin-throws');
      const writer: StarWriter = { write: vi.fn(async () => ({ ok: true }) as const) };
      const s = throwing([1], writer);
      setMessageStar(db, record.id, true, true, NOW, true);
      s.enqueue(record.id);
      await s.idle();
      expect(writer.write).not.toHaveBeenCalled();
      expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'interrupted' });
    });

    it('a provider failure that cannot be recorded at first keeps its own code, retried a bounded number of times', async () => {
      const record = gmail('fail-throws');
      const writer: StarWriter = { write: vi.fn(async () => ({ ok: false, failure: 'network' }) as const) };
      // The failure's own write and the first recovery attempt throw; the second recovery attempt records it.
      const s = throwing([2, 3], writer);
      setMessageStar(db, record.id, true, true, NOW, true);
      s.enqueue(record.id);
      await s.idle();
      expect(writer.write).toHaveBeenCalledTimes(1);
      expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'network' });
    });

    it('gives up after its bounded attempts; boot repair still ends the row interrupted', async () => {
      const record = gmail('always-throws');
      const writer: StarWriter = { write: vi.fn(async () => ({ ok: true }) as const) };
      const s = throwing([2, 3, 4, 5, 6, 7, 8], writer);
      setMessageStar(db, record.id, true, true, NOW, true);
      s.enqueue(record.id);
      await s.idle();
      expect(writer.write).toHaveBeenCalledTimes(1);
      expect(state(record.id).sync).toBe('saving');
      expect(repairInterruptedStars(db, NOW + 1)).toBe(1);
    });
  });

  it('boot repair never dispatches', async () => {
    const record = gmail('interrupted');
    setMessageStar(db, record.id, true, true, NOW, true);
    expect(repairInterruptedStars(db, NOW + 1)).toBe(1);
    const held = heldWriter();
    const s = sync(held.writer);
    // Constructing the sync sends nothing; even an enqueue finds no saving choice.
    await flush();
    s.enqueue(record.id);
    await s.idle();
    expect(held.calls).toHaveLength(0);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'interrupted' });
  });
});

describe('Gmail star sync (complete-uat-ws03-chat-threads-stars D7)', () => {
  const keyOf = (accountId: string) =>
    db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(accountId) as string;

  it('gmail dispatches through the registered writer when granted', async () => {
    const record = gmail('granted');
    const key = keyOf(record.account_id);
    const writes: Array<{ key: string; nativeMessageId: string; starred: boolean }> = [];
    const deps: GmailStarDeps = {
      db: () => db,
      granted: (k) => new Set(k === key ? (['gmail', 'gmailCompose', 'gmailModify'] as const) : []),
      writer: (k) => ({
        write: async (target, starred) => {
          writes.push({ key: k, nativeMessageId: target.nativeMessageId, starred });
          return { ok: true };
        },
      }),
    };
    expect(gmailStarSyncGranted(deps, record.account_id)).toBe(true);
    const s = new MessageStarSync({
      db: () => db,
      writers: { gmail: gmailStarWriter(deps) },
      granted: (accountId, source) => source === 'gmail' && gmailStarSyncGranted(deps, accountId),
      announce: vi.fn(),
      now: () => NOW + 100,
    });
    setMessageStar(db, record.id, true, true, NOW, s.granted(record.account_id, 'gmail'));
    s.enqueue(record.id);
    await s.idle();
    const messageId = db.prepare('SELECT message_id FROM gmail_messages WHERE record_id=?').pluck().get(record.id);
    expect(writes).toEqual([{ key, nativeMessageId: messageId, starred: true }]);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'synced' });
  });

  it('read and compose alone are not the star-sync grant; a missing credential is consent', async () => {
    const record = gmail('no-modify');
    const deps: GmailStarDeps = {
      db: () => db,
      granted: () => new Set(['gmail', 'gmailCompose'] as const),
      writer: () => {
        throw new Error('reconnect-needed');
      },
    };
    expect(gmailStarSyncGranted(deps, record.account_id)).toBe(false);
    // Not a Google account: never granted.
    expect(gmailStarSyncGranted(deps, 'nope')).toBe(false);
    // Granted when asked, but the credential is gone by the time it writes: consent, nothing sent.
    const s = new MessageStarSync({
      db: () => db,
      writers: { gmail: gmailStarWriter(deps) },
      granted: () => true,
      announce: vi.fn(),
      now: () => NOW + 100,
    });
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await s.idle();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'consent' });
  });
});

// Value: protects=Outlook's stars reach Graph only through the registered writer for an account whose Microsoft
// credential allows star sync, with the account's own sign-in and the Graph message id; fails_when=Outlook dispatches
// without the grant, to another account, or a missing credential claims anything but consent;
// why_new=complete-uat-ws03-chat-threads-stars 5.3; seam=the writer factory
describe('Outlook star sync (complete-uat-ws03-chat-threads-stars D7)', () => {
  const outlook = (key: string) => {
    const record = seedRecord(db, 'outlook-mail', key);
    setSourceEnabled(db, record.account_id, true);
    const accountKey = db
      .prepare('SELECT account_key FROM source_accounts WHERE id=?')
      .pluck()
      .get(record.account_id) as string;
    upsertMicrosoftAccount(
      db,
      {
        key: accountKey,
        address: 'fixture-user@outlook.com',
        tenantId: '9188040d-6c67-4c5b-b112-36a304b66dad',
        type: 'personal',
        tenantDomain: null,
        homeAccountId: 'home',
      },
      [],
      1,
    );
    return { record, accountKey };
  };

  it('outlook dispatches through the registered writer when granted', async () => {
    const { record, accountKey } = outlook('granted');
    const writes: Array<{ key: string; nativeMessageId: string; starred: boolean }> = [];
    const deps: OutlookStarDeps = {
      db: () => db,
      granted: (key) => key === accountKey,
      writer: (account) => ({
        write: async (target, starred) => {
          writes.push({ key: account.key, nativeMessageId: target.nativeMessageId, starred });
          return { ok: true };
        },
      }),
    };
    expect(outlookStarSyncGranted(deps, record.account_id)).toBe(true);
    const s = new MessageStarSync({
      db: () => db,
      writers: { 'outlook-mail': outlookStarWriter(deps) },
      granted: (accountId, source) => source === 'outlook-mail' && outlookStarSyncGranted(deps, accountId),
      announce: vi.fn(),
      now: () => NOW + 100,
    });
    setMessageStar(db, record.id, true, true, NOW, s.granted(record.account_id, 'outlook-mail'));
    s.enqueue(record.id);
    await s.idle();
    const messageId = db
      .prepare('SELECT message_id FROM outlook_mail_messages WHERE record_id=?')
      .pluck()
      .get(record.id);
    expect(writes).toEqual([{ key: accountKey, nativeMessageId: messageId, starred: true }]);
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'synced' });
  });

  it('without the grant nothing is sent; a credential gone by write time is consent', async () => {
    const { record } = outlook('no-grant');
    const deps: OutlookStarDeps = {
      db: () => db,
      granted: () => false,
      writer: () => {
        throw new Error('no_tokens_found');
      },
    };
    expect(outlookStarSyncGranted(deps, record.account_id)).toBe(false);
    expect(outlookStarSyncGranted({ ...deps, granted: () => true }, 'nope')).toBe(false);
    const s = new MessageStarSync({
      db: () => db,
      writers: { 'outlook-mail': outlookStarWriter(deps) },
      granted: () => true,
      announce: vi.fn(),
      now: () => NOW + 100,
    });
    setMessageStar(db, record.id, true, true, NOW, true);
    s.enqueue(record.id);
    await s.idle();
    expect(state(record.id)).toMatchObject({ starred: true, sync: 'not-synced', failure: 'consent' });
  });

  it("maps a star write's token failures: refusals and a lost credential are consent, the rest network", () => {
    expect(outlookStarTokenFailure(new MicrosoftAuthError('AADSTS65001'))).toBe('consent');
    expect(outlookStarTokenFailure(new MicrosoftAuthError('invalid_grant'))).toBe('consent');
    expect(outlookStarTokenFailure(new MicrosoftAuthError('access_denied'))).toBe('consent');
    expect(outlookStarTokenFailure(new MicrosoftAuthError('no_tokens_found'))).toBe('consent');
    expect(outlookStarTokenFailure(new MicrosoftSignInCancelledError())).toBe('consent');
    expect(outlookStarTokenFailure(new MicrosoftAuthError('server_error'))).toBe('network');
    expect(outlookStarTokenFailure(new TypeError('fetch failed'))).toBe('network');
  });
});
