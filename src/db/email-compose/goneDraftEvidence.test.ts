import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { createEmailDraft, discardPrivateEmailDraft } from './drafts';
import { beginEmailOperation, finishEmailOperation } from './operations';
import { recordProviderRevision } from './revisions';
import { gmailDraftMessagesGone } from './goneDraftEvidence';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

function snapshot(accountId: string, generation: number, messageId: string): ProviderDraftSnapshot {
  return {
    binding: { provider: 'gmail', accountId, generation, draftId: 'native-draft', messageId },
    revision: { provider: 'gmail', token: messageId, semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Plan',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
}

/** A Gmail draft that Brief saved twice (2 message ids) and then discarded, with the given discard outcome. */
function draftOf(accountId: string, generation: number, discard: 'confirmed' | 'unknown' | 'none') {
  const draft = createEmailDraft(db, {
    accountId,
    provider: 'gmail',
    generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Plan', markdown: 'Hello' },
    now: 100,
  });
  for (const [operationId, messageId] of [
    ['save-1', `${draft.id}-m1`],
    ['save-2', `${draft.id}-m2`],
  ] as const)
    recordProviderRevision(db, {
      draftId: draft.id,
      localRevision: 1,
      operationId,
      snapshot: snapshot(accountId, generation, messageId),
      stage: 'committed',
      now: 101,
    });
  if (discard !== 'none') {
    const operation = beginEmailOperation(db, draft.id, 1, 'discard', 102);
    finishEmailOperation(db, operation.id, discard === 'confirmed' ? 'settled' : 'unknown', 103);
    if (discard === 'confirmed') discardPrivateEmailDraft(db, draft.id, 103);
  }
  return draft;
}
const held = (accountId: string, key: string, label = 'DRAFT') =>
  seedRecord(db, 'gmail', key, {
    accountId,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = [label];
    },
  });

it('names the held Gmail draft messages that Brief replaced or whose draft it deleted, and nothing else', () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const account = active.account.id,
    generation = active.connection.generation;
  const discarded = draftOf(account, generation, 'confirmed');
  const uncertain = draftOf(account, generation, 'unknown');
  const kept = draftOf(account, generation, 'none');
  // The row the import holds of each draft's last message, and of the discarded draft's earlier message.
  held(account, `${discarded.id}-m1`);
  held(account, `${discarded.id}-m2`);
  held(account, `${uncertain.id}-m2`);
  held(account, `${kept.id}-m2`);
  expect(gmailDraftMessagesGone(db, account)).toEqual([`${discarded.id}-m1`, `${discarded.id}-m2`]);
  // A later read of the same Gmail draft showed another message: the earlier message was replaced, discard or not.
  held(account, `${kept.id}-m1`);
  held(account, `${uncertain.id}-m1`);
  expect(gmailDraftMessagesGone(db, account)).toEqual(
    [`${discarded.id}-m1`, `${discarded.id}-m2`, `${kept.id}-m1`, `${uncertain.id}-m1`].sort(),
  );
  for (const key of [`${kept.id}-m1`, `${uncertain.id}-m1`])
    db.prepare("UPDATE source_records SET state='deleted' WHERE native_key=?").run(key);

  // A record that is no Gmail draft (it was sent), a record deleted already, and another account's draft stay out.
  const sent = draftOf(account, generation, 'confirmed');
  held(account, `${sent.id}-m2`, 'SENT');
  const gone = held(account, `${discarded.id}-m1`);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
  const other = activateAccount(db, 'gmail', 'other@example.test', null, 'unavailable');
  const elsewhere = draftOf(other.account.id, other.connection.generation, 'confirmed');
  held(account, `${elsewhere.id}-m2`);
  expect(gmailDraftMessagesGone(db, account)).toEqual([`${discarded.id}-m2`]);
});
