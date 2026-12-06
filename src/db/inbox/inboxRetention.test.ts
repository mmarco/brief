import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setMailStar } from './inboxMailStars';
import { publishWhatsappStarred } from '../whatsapp/whatsappStarred';
import { activateWhatsapp, createPairingStore } from '../whatsapp/whatsappAccounts';
import { chatReadJobAccounts, getChatReadJob, snapshotChatReadJob, snapshotInboxReadJob } from '../chat/chatReadJobs';
import { removeChatAccountState } from '../chat/chatRetention';
import { removeInboxAccountState } from './inboxRetention';
import { setMessageStar } from '../stars/messageStars';
import { catalogEntry, slackHarness } from '../testing/slack';
import { setConversationStarOptOut } from '../chat/chatLocalState';

let db: Db;
const now = Date.UTC(2026, 9, 12);
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const count = (table: string, accountId: string) =>
  db.prepare(`SELECT count(*) FROM ${table} WHERE account_id=?`).pluck().get(accountId);
const deleting = (accountId: string) =>
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(accountId);
const scope = (jobId: string) =>
  JSON.parse(db.prepare('SELECT scope_json FROM chat_mark_read_jobs WHERE id=?').pluck().get(jobId) as string);
/** A WhatsApp account bound to its pairing store, as 4.2's tests build it (the store epoch fences a publish). */
const whatsappAccount = () => {
  const store = createPairingStore(db, 1);
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  return { ...account, epoch: store.store_epoch };
};

it('Delete prunes a Gmail account out of an Inbox Mark all read job and keeps the other account', async () => {
  const mail = seedRecord(db, 'gmail', 'g1'),
    chat = seedRecord(db, 'imessage', 'm1');
  const job = snapshotInboxReadJob(
    db,
    { choice: { kind: 'all' }, accountIds: [mail.account_id, chat.account_id], recordIds: [mail.id, chat.id] },
    now,
  );
  db.prepare("UPDATE chat_mark_read_jobs SET state='paused' WHERE id=?").run(job.id);
  deleting(mail.account_id);
  await removeInboxAccountState(db, mail.account_id);
  expect(getChatReadJob(db, job.id)).toMatchObject({ state: 'paused', total: 2, processed: 1, skipped: 1 });
  expect(chatReadJobAccounts(db, job.id)).toEqual([chat.account_id]);
  expect(count('chat_mark_read_accounts', mail.account_id)).toBe(0);
  expect(count('chat_mark_read_records', mail.account_id)).toBe(0);
  expect(count('chat_mark_read_records', chat.account_id)).toBe(1);
  // The job stays an Inbox job: its scope is still the source choice, never rewritten as a Chat scope.
  expect(scope(job.id)).toEqual({ inbox: { kind: 'all' } });
});

it("a chat account's own Delete keeps a mixed Inbox job's scope an Inbox choice", async () => {
  const mail = seedRecord(db, 'gmail', 'g1'),
    chat = seedRecord(db, 'imessage', 'm1');
  const job = snapshotInboxReadJob(
    db,
    { choice: { kind: 'all' }, accountIds: [mail.account_id, chat.account_id], recordIds: [mail.id, chat.id] },
    now,
  );
  deleting(chat.account_id);
  await removeChatAccountState(db, chat.account_id);
  expect(chatReadJobAccounts(db, job.id)).toEqual([mail.account_id]);
  expect(scope(job.id)).toEqual({ inbox: { kind: 'all' } });
});

it('Delete drops an Inbox job whose only account goes, and rewrites a choice naming the deleted account', async () => {
  const first = seedRecord(db, 'gmail', 'g1', { accountKey: 'first@example.com' }),
    second = seedRecord(db, 'gmail', 'g2', { accountKey: 'second@example.com' });
  const own = snapshotInboxReadJob(
    db,
    {
      choice: { kind: 'source', source: 'gmail', accountId: first.account_id },
      accountIds: [first.account_id],
      recordIds: [first.id],
    },
    now,
  );
  // A job whose stored choice names the account but which still holds another account of that source
  // widens to the source; one left holding only another source's account falls back to All sources.
  const sameSource = snapshotInboxReadJob(
    db,
    {
      choice: { kind: 'source', source: 'gmail', accountId: first.account_id },
      accountIds: [first.account_id, second.account_id],
      recordIds: [first.id, second.id],
    },
    now,
  );
  const chat = seedRecord(db, 'imessage', 'm1');
  const otherSource = snapshotInboxReadJob(
    db,
    {
      choice: { kind: 'source', source: 'gmail', accountId: first.account_id },
      accountIds: [first.account_id, chat.account_id],
      recordIds: [first.id, chat.id],
    },
    now,
  );
  deleting(first.account_id);
  await removeInboxAccountState(db, first.account_id);
  expect(getChatReadJob(db, own.id)).toBeNull();
  expect(chatReadJobAccounts(db, sameSource.id)).toEqual([second.account_id]);
  expect(scope(sameSource.id)).toEqual({ inbox: { kind: 'source', source: 'gmail', accountId: null } });
  expect(chatReadJobAccounts(db, otherSource.id)).toEqual([chat.account_id]);
  expect(scope(otherSource.id)).toEqual({ inbox: { kind: 'all' } });
  for (const job of [sameSource, otherSource]) expect(JSON.stringify(scope(job.id))).not.toContain(first.account_id);
});

it('a Chat job keeps its Chat scope across a delete run through the Inbox stage', async () => {
  const first = seedRecord(db, 'imessage', 'a', { accountKey: 'first', edit: (p) => void (p.timestamp = now) }),
    second = seedRecord(db, 'imessage', 'b', { accountKey: 'second', edit: (p) => void (p.timestamp = now) });
  const job = snapshotChatReadJob(db, { sources: ['imessage'], accountIds: [] }, now);
  expect(chatReadJobAccounts(db, job.id)).toEqual([first.account_id, second.account_id].sort());
  deleting(first.account_id);
  await removeInboxAccountState(db, first.account_id);
  // The chat stage that follows finds nothing left to prune (idempotent).
  await removeChatAccountState(db, first.account_id);
  expect(chatReadJobAccounts(db, job.id)).toEqual([second.account_id]);
  expect(scope(job.id)).toEqual({ sources: ['imessage'], accountIds: [second.account_id] });
  expect(getChatReadJob(db, job.id)).toMatchObject({ total: 2, processed: 1, skipped: 1 });
});

it('removes Brief mail stars and WhatsApp starred facts only under the deletion fence', async () => {
  const mail = seedRecord(db, 'gmail', 'g1'),
    wa = whatsappAccount();
  setMailStar(db, { source: 'gmail', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } }, true);
  expect(
    publishWhatsappStarred(db, {
      accountId: wa.id,
      generation: wa.generation,
      storeEpoch: wa.epoch,
      rows: [{ chatJid: '14155552671@s.whatsapp.net', msgId: 'w1', starredAt: now }],
      now,
    }),
  ).toBe('published');
  await expect(removeInboxAccountState(db, mail.account_id)).rejects.toThrow('inbox-account-not-deleting');
  await expect(removeInboxAccountState(db, wa.id)).rejects.toThrow('inbox-account-not-deleting');
  expect(count('inbox_mail_stars', mail.account_id)).toBe(1);
  expect(count('whatsapp_starred_messages', wa.id)).toBe(1);
  expect(count('whatsapp_starred_state', wa.id)).toBe(1);
  for (const account of [mail.account_id, wa.id]) {
    deleting(account);
    await removeInboxAccountState(db, account);
  }
  expect(count('inbox_mail_stars', mail.account_id)).toBe(0);
  expect(count('whatsapp_starred_messages', wa.id)).toBe(0);
  expect(count('whatsapp_starred_state', wa.id)).toBe(0);
});

it("removes more than one batch of stars and leaves another account's stars", async () => {
  const mail = seedRecord(db, 'gmail', 'g1', { accountKey: 'first@example.com' }),
    other = seedRecord(db, 'gmail', 'g2', { accountKey: 'second@example.com' });
  const star = db.prepare(
    "INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at) VALUES(?,'gmail','native',?,1)",
  );
  for (let i = 0; i < 120; i++) star.run(mail.account_id, `thread-${i}`);
  star.run(other.account_id, 'thread-other');
  deleting(mail.account_id);
  await removeInboxAccountState(db, mail.account_id);
  expect(count('inbox_mail_stars', mail.account_id)).toBe(0);
  expect(count('inbox_mail_stars', other.account_id)).toBe(1);
});

// Value: protects=account Delete removes every exact-message star of the account and no other account's (message-stars
// D9); fails_when=removeInboxAccountState leaves message_stars rows; why_new=WS-03 3.3; seam=none
it('account Delete removes message stars', async () => {
  const a = seedRecord(db, 'slack', 's1'),
    b = seedRecord(db, 'gmail', 'g1');
  setMessageStar(db, a.id, true, false, now);
  setMessageStar(db, b.id, true, false, now);
  deleting(a.account_id);
  await removeInboxAccountState(db, a.account_id);
  expect(count('message_stars', a.account_id)).toBe(0);
  expect(count('message_stars', b.account_id)).toBe(1);
});

// Value: protects=a Slack conversation star opt-out is removed with its account's data by the real delete stage, and
// only under the deletion fence (inbox-filters "It SHALL be removed with its account's data when that is deleted";
// final review Important 1); fails_when=the stage relies on the source_accounts cascade, which production never runs;
// why_new=unify-inbox-stars final fix wave; seam=none
it('account Delete removes Slack conversation star opt-outs, and only that account', async () => {
  const a = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0A', self: 'U0ME' });
  const b = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0B', self: 'U0ME' });
  for (const h of [a, b])
    setConversationStarOptOut(db, { source: 'slack', accountId: h.account, nativeConversationId: 'C1' }, true, now);
  await expect(removeInboxAccountState(db, a.account)).rejects.toThrow('inbox-account-not-deleting');
  expect(count('conversation_star_opt_outs', a.account)).toBe(1);
  deleting(a.account);
  await removeInboxAccountState(db, a.account);
  expect(count('conversation_star_opt_outs', a.account)).toBe(0);
  expect(count('conversation_star_opt_outs', b.account)).toBe(1);
});
