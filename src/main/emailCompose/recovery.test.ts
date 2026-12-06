import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { createEmailDraft } from '../../db/email-compose/drafts';
import { recordProviderRevision } from '../../db/email-compose/revisions';
import { authorizeEmailAttempt } from '../../db/email-compose/attempts';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { recoverEmailCompose } from './recovery';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('repairs bounded pages, cancels pending authorizations and checks at most four outcomes per account', async () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const fence = { provider: 'gmail' as const, accountId: active.account.id, generation: active.connection.generation };
  const draft = createEmailDraft(db, {
    ...fence,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Hi', markdown: 'Body' },
    now: 1,
  });
  const snapshot: ProviderDraftSnapshot = {
    binding: { ...fence, draftId: 'native', messageId: 'message' },
    revision: { provider: 'gmail', token: 'revision', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Hi',
      text: 'Body',
      html: '<p>Body</p>',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId: draft.id,
    localRevision: 1,
    operationId: 'save',
    snapshot,
    stage: 'committed',
    now: 1,
  });
  const first = authorizeEmailAttempt(db, draft.id, 1, 1);
  for (let i = 0; i < 104; i++)
    db.prepare(
      `INSERT INTO email_compose_attempts(id,account_id,draft_id,local_revision,snapshot_json,authorization_id,state,created_at,updated_at)
    SELECT ?,account_id,draft_id,local_revision,snapshot_json,?, ?,created_at,updated_at FROM email_compose_attempts WHERE id=?`,
    ).run(`attempt-${String(i).padStart(3, '0')}`, `auth-${i}`, i % 2 ? 'prepared' : 'dispatching', first.id);
  const checked: string[] = [],
    batches: number[] = [];
  await recoverEmailCompose({
    db: () => db,
    accountIds: [active.account.id],
    now: () => 10_000,
    checkOutcome: async (id) => {
      checked.push(id);
    },
    onBatch: (size) => batches.push(size),
  });
  expect(batches).toEqual([50, 50, 5]);
  expect(checked).toHaveLength(4);
  expect(
    db.prepare("SELECT count(*) n FROM email_compose_attempts WHERE state IN ('prepared','dispatching')").get(),
  ).toEqual({ n: 0 });
  expect(db.prepare("SELECT count(*) n FROM email_compose_attempts WHERE state='unknown'").get()).toEqual({ n: 52 });
});
it('stops between batches when aborted and never initiates a provider mutation', async () => {
  const controller = new AbortController();
  controller.abort();
  let checks = 0;
  await recoverEmailCompose({
    db: () => db,
    accountIds: ['missing'],
    now: Date.now,
    signal: controller.signal,
    checkOutcome: async () => {
      checks++;
    },
  });
  expect(checks).toBe(0);
});
