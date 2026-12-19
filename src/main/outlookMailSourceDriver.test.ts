import { beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../db';
import { activateOutlookMail } from '../db/outlook-mail/outlookMailAccounts';
import { saveOutlookDeltaLink } from '../db/outlook-mail/outlookMailFolders';
import { beginStarDispatch, finishStarDispatch, setMessageStar } from '../db/stars/messageStars';
import { fakeMailbox, fakeOwa, type FakeMailbox } from '../connectors/outlook-mail/testing/fakeOwa';
import type { OutlookMailSourceClient } from '../connectors/outlook-mail/source-client';
import { runOutlookMailSource } from './outlookMailSourceDriver';

const NOW = Date.UTC(2026, 11, 6);
const DAY = 86_400_000;
const ADDRESS = 'me@outlook.com';
let db: Db;
let account: ReturnType<typeof activateOutlookMail>;
let box: FakeMailbox;

beforeEach(() => {
  db = open(':memory:');
  account = activateOutlookMail(db, `tenant:${ADDRESS}`, ADDRESS, NOW - 365 * DAY);
  box = fakeMailbox();
  box.add('inbox', 'in-1', NOW - 3 * DAY);
  box.add('inbox', 'in-2', NOW - 2 * DAY);
  box.add('inbox', 'in-3', NOW - DAY);
  box.add('sentitems', 'sent-1', NOW - DAY);
  box.add('archive', 'arch-1', NOW - 10 * DAY);
  box.add('junkemail', 'junk-1', NOW - DAY);
});

const run = (
  client: OutlookMailSourceClient = fakeOwa(box),
  o: { maxCommittedPages?: number; now?: () => number } = {},
) =>
  runOutlookMailSource(db, client, account, {
    address: ADDRESS,
    workDomains: [],
    signal: new AbortController().signal,
    now: () => NOW,
    step: 'metadata',
    ...o,
  });

const live = (): string[] =>
  (
    db
      .prepare("SELECT native_key k FROM source_records WHERE account_id=? AND state='live' ORDER BY k")
      .all(account.id) as Array<{ k: string }>
  ).map((r) => r.k);
const records = (): number =>
  db.prepare('SELECT count(*) FROM source_records WHERE account_id=?').pluck().get(account.id) as number;
/** The calls of the next run only. */
const callsOf = async (fn: () => Promise<unknown>): Promise<string[]> => {
  const before = box.calls.length;
  await fn();
  return box.calls.slice(before);
};
const INBOX = 'AQMk-0-inbox';

describe('Outlook Mail conversation walk (add-browser-session-sources 7.3)', () => {
  it('imports every held folder within the window and skips junk', async () => {
    const r = await run();
    expect(r.accountOutcomes?.[0]).toMatchObject({ state: 'completed' });
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
  });

  it('resumes an interrupted first walk after its last committed page, with no message stored twice', async () => {
    box.pageSize = 1;
    const first = await run(fakeOwa(box), { maxCommittedPages: 3 });
    expect(first.yielded).toBe(true);
    const partial = live();
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(5);
    const resumed = await callsOf(() => run());
    // The resumed run continues the walk where it stopped, not from the newest conversation of Inbox.
    expect(resumed.find((c) => c.startsWith(`conversationPage ${INBOX}`))).not.toBe(`conversationPage ${INBOX} start`);
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
    expect(records()).toBe(5);
  });

  it('updates a quiet Inbox flag on the next check even while another folder rotates', async () => {
    await run();
    for (const isRead of [true, false]) {
      const m = box.messages.get('in-2')!;
      box.messages.set('in-2', { ...m, isRead });
      await run();
      expect(
        db.prepare("select provider_unread from outlook_mail_messages where message_id='in-2'").pluck().get(),
      ).toBe(Number(!isRead));
    }
  });
  it('reads no conversation items of a quiet folder and writes no record for it', async () => {
    await run();
    const before = records();
    const calls = await callsOf(() => run());
    const inboxConversations = ['conv-in-1', 'conv-in-2', 'conv-in-3'];
    for (const call of calls.filter((c) => c.startsWith('conversationItems')))
      for (const id of inboxConversations) expect(call.split(' ')[1]!.split(',')).not.toContain(id);
    expect(calls).toContain(`conversationPage ${INBOX} start`);
    expect(records()).toBe(before);
  });

  it('reads only the conversations with new activity after the catch-up point', async () => {
    await run();
    box.add('inbox', 'in-4', NOW - 60_000);
    const calls = await callsOf(() => run());
    const reads = calls.filter((c) => c.startsWith('conversationItems')).map((c) => c.split(' ')[1]);
    expect(reads).toContain('conv-in-4');
    expect(reads.join(',')).not.toContain('conv-in-1');
    expect(live()).toContain('in-4');
  });

  it('imports a new conversation listed before the saved point at the same delivery time', async () => {
    await run();
    box.add('inbox', 'in-0', NOW - DAY);
    await run();
    expect(live()).toContain('in-0');
  });

  it('re-walks a folder whose catch-up point is no longer listed and deletes nothing on absence', async () => {
    await run();
    // The point's conversation leaves the listing, but the message still exists.
    box.forgetSilently('in-3');
    const calls = await callsOf(() => run());
    expect(calls.filter((c) => c === `conversationPage ${INBOX} start`)).toHaveLength(2);
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
  });

  it('deletes only on the answer of Outlook that the message no longer exists', async () => {
    await run();
    box.destroy('in-3');
    box.failMessages.add('in-2');
    box.forgetSilently('in-2');
    await run();
    // in-3 is gone for good: Outlook answered. in-2 failed to read: it stays and is read again later.
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'sent-1']);
    box.failMessages.delete('in-2');
    await run();
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'sent-1']);
  });

  // Review 14.1, finding 4: the Outlook web app's ids change with a move (the real app answered the same ids with and
  // without `Prefer: IdType="ImmutableId"`, 2026-12-07). A moved message keeps its record and its key.
  const messageIdOf = (key: string): string | undefined =>
    db
      .prepare(
        'SELECT m.message_id FROM outlook_mail_messages m JOIN source_records r ON r.id=m.record_id WHERE r.native_key=?',
      )
      .pluck()
      .get(key) as string | undefined;

  it('keeps the record and its key when a move gives a held message a new id (the walk finds it first)', async () => {
    await run();
    const before = records();
    box.moveWithNewId('in-2', 'archive', 'in-2-moved');
    await run();
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
    expect(records()).toBe(before);
    expect(messageIdOf('in-2')).toBe('in-2-moved');
  });

  it('keeps the record and its key when a move gives a held message a new id (the verification finds it first)', async () => {
    await run();
    const before = records();
    // The new folder is not walked: only the Internet Message-ID search finds the message.
    box.moveWithNewId('in-2', 'archive', 'in-2-moved');
    box.forgetSilently('in-2-moved');
    // The checks reconcile 1 held folder in full each time, in turn: within a few checks the Inbox's turn comes.
    const checks = async () => {
      for (let i = 0; i < 8; i++) await run();
    };
    await checks();
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
    expect(records()).toBe(before);
    expect(messageIdOf('in-2')).toBe('in-2-moved');
    // Deleted for good: the search finds it nowhere, so the record is deleted.
    box.destroy('in-2-moved');
    await checks();
    expect(live()).toEqual(['arch-1', 'in-1', 'in-3', 'sent-1']);
  });

  it('verifies a folder that an earlier run walked with 1 folder read for each 25 held messages', async () => {
    // A relaunch keeps the walk's checkpoint but not the ids that the walk found: the verification of a large folder
    // must not read each held message again (3 paced reads each), or it takes hours on a real mailbox.
    for (let i = 0; i < 60; i++) box.add('inbox', `bulk-${String(i).padStart(2, '0')}`, NOW - 5 * DAY + i * 60_000);
    box.pageSize = 100;
    let committed = 0;
    // Stop each run after 1 committed page, until the walk reaches the verification.
    for (let i = 0; i < 40; i++) {
      await run(fakeOwa(box), { maxCommittedPages: 1 });
      committed++;
      const phase = db
        .prepare("SELECT json_extract(checkpoint_json,'$.phase') FROM source_checkpoints WHERE account_id=?")
        .pluck()
        .get(account.id);
      if (phase === 'verify') break;
    }
    expect(committed).toBeLessThan(40);
    box.destroy('bulk-07');
    const calls = await callsOf(() => run());
    expect(calls.filter((c) => c.startsWith('message '))).toEqual([]);
    expect(calls.filter((c) => c.startsWith('attachments '))).toEqual([]);
    // 63 held Inbox messages in 3 reads, and 1 read for each other held folder that the walk covered in full (2).
    const folderReads = calls.filter((c) => c.startsWith('messageFolder'));
    expect(folderReads.length).toBeLessThanOrEqual(5);
    for (const read of folderReads) expect(read.split(' ')[1]!.split(',').length).toBeLessThanOrEqual(25);
    // The verification still deletes on Outlook's answer only, and keeps every other message.
    expect(live()).not.toContain('bulk-07');
    expect(live()).toContain('bulk-08');
    expect(live()).toContain('in-3');
  });

  it('ignores a folder link that the earlier Graph path stored and walks that folder again', async () => {
    await run();
    const before = records();
    saveOutlookDeltaLink(db, account.id, INBOX, 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta');
    const calls = await callsOf(() => run());
    expect(calls).toContain(`conversationPage ${INBOX} start`);
    expect(live()).toEqual(['arch-1', 'in-1', 'in-2', 'in-3', 'sent-1']);
    expect(records()).toBe(before);
  });

  // Value: protects=D6 end to end through the driver: the run's start fences the flag it reads against a star write
  // confirmed after it; fails_when=the driver does not hand its start to ingestion, or takes it after the reads;
  // why_new=complete-uat-ws03-chat-threads-stars 5.3; seam=the fake mailbox's flag
  it('fences a flag it reads against a star write confirmed after its check started', async () => {
    await run();
    const recordId = db
      .prepare("SELECT record_id FROM outlook_mail_messages WHERE message_id='in-2'")
      .pluck()
      .get() as string;
    const star = () => db.prepare('SELECT sync FROM message_stars WHERE record_id=?').pluck().get(recordId);
    setMessageStar(db, recordId, true, true, NOW, true);
    beginStarDispatch(db, recordId, NOW);
    finishStarDispatch(db, recordId, 1, NOW + 100);
    // The message changes in Outlook (still unflagged).
    const changed = () => {
      const m = box.messages.get('in-2')!;
      box.messages.set('in-2', { ...m, changeKey: `${m.changeKey}+` });
    };
    // The checks reconcile 1 held folder in full each time, in turn: within a few checks the Inbox's turn comes.
    const checks = async (at: number) => {
      for (let i = 0; i < 8; i++) await run(fakeOwa(box), { now: () => at });
    };
    // Checks that started before the confirmation keep the star.
    changed();
    await checks(NOW + 50);
    expect(star()).toBe('synced');
    // Checks that started after it make Outlook's flag the truth again.
    changed();
    await checks(NOW + 200);
    expect(star()).toBeUndefined();
  });

  it('saves a committed folder link at its next start when a crash lost it (D143)', async () => {
    const crash = runOutlookMailSource(db, fakeOwa(box), account, {
      address: ADDRESS,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      afterAccept: async (envelope, committed) => {
        if (committed && (envelope.checkpoint as { saved?: unknown } | null)?.saved) throw new Error('crash');
      },
    });
    await expect(crash).rejects.toThrow('crash');
    const link = (): unknown =>
      db.prepare('SELECT delta_link FROM outlook_mail_folders WHERE folder_id=?').pluck().get(INBOX);
    // The crash came between the commit and the link's write.
    db.prepare('UPDATE outlook_mail_folders SET delta_link=NULL WHERE folder_id=?').run(INBOX);
    let atFirstPage: unknown = 'not reached';
    await runOutlookMailSource(db, fakeOwa(box), account, {
      address: ADDRESS,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      // Before any envelope of this run is accepted, the start of the run has already restored the link.
      beforeAccept: async () => {
        if (atFirstPage === 'not reached') atFirstPage = link();
      },
    });
    expect(atFirstPage).toEqual(expect.stringMatching(/^owa:/));
  });

  it('refuses a second concurrent run for the same account', async () => {
    const a = run();
    await expect(run()).rejects.toThrow('outlook-mail-import-already-running');
    await a;
  });
});

// Value: protects=automatic recovery; fails_when=quiet items remain empty; why_new=unchanged revision; seam=driver
it('repairs an empty held item without a preview change and preserves it on a truncated replay', async () => {
  const msg = box.messages.get('arch-1')!;
  const original = msg.body;
  msg.body = { contentType: 'text', content: '' };
  await run();
  const body = () => db.prepare("SELECT body FROM outlook_mail_messages WHERE message_id='arch-1'").pluck().get();
  expect(body()).toBe('');
  msg.body = original;
  await run();
  expect(body()).toBe(original.content);
  msg.bodyEvidence = 'truncated';
  msg.body = { contentType: 'text', content: 'partial' };
  await run();
  expect(body()).toBe(original.content);
});

// Value: protects=atomic repair; fails_when=a delayed correction overwrites a newer local revision; why_new=repair race; seam=commit barrier
it('refuses a repair if the local revision changes at the commit barrier', async () => {
  const m = box.messages.get('arch-1')!;
  const original = m.body;
  m.body = { contentType: 'text', content: '' };
  await run();
  m.body = original;
  const conflict = () => db.prepare("UPDATE source_records SET revision=revision+1 WHERE native_key='arch-1'").run();
  await expect(
    runOutlookMailSource(db, fakeOwa(box), account, {
      address: ADDRESS,
      workDomains: [],
      signal: new AbortController().signal,
      now: () => NOW,
      step: 'metadata',
      beforeAccept: async (e) => {
        if (e.type === 'batch' && e.mutations.some((x) => x.type === 'upsert' && x.payload.nativeKey === 'arch-1'))
          conflict();
      },
    }),
  ).rejects.toThrow('stale-outlook-mail-request');
  expect(db.prepare("SELECT body FROM outlook_mail_messages WHERE message_id='arch-1'").pluck().get()).toBe('');
});

it('allows the file worker beside metadata but refuses a duplicate metadata walk', async () => {
  const walk = run();
  try {
    await expect(run()).rejects.toThrow('outlook-mail-import-already-running');
    const files = await runOutlookMailSource(db, fakeOwa(box), account, {
      address: ADDRESS,
      workDomains: [],
      signal: new AbortController().signal,
      step: 'files',
    });
    expect(files.contentSeen).toBe(0);
  } finally {
    await walk;
  }
});
