import { afterEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { getSourceConnection } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { newMessageDestination } from './newMessageDestination';

let db: Db | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

const PEER = '14155552671@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

function account(source: 'whatsapp' | 'imessage' | 'slack'): { db: Db; accountId: string; generation: number } {
  db = open(':memory:');
  const accountId = activateAccount(db, source, `me-${source}`, null, `${source}-unavailable`).account.id;
  return { db, accountId, generation: getSourceConnection(db, accountId).generation };
}

function whatsappBatch(
  h: { db: Db; accountId: string; generation: number },
  parts: Array<{ state: string; nativeId?: string; kind?: 'text' | 'create-group'; result?: string }>,
  target: string | null = PEER,
  id = 'wa-batch',
  draftId = 'draft',
): void {
  h.db
    .prepare(
      `INSERT INTO whatsapp_send_batches
       (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,created_at)
       VALUES(?,?,?,1,'send','me@s.whatsapp.net',?,'binding',?,'{}',1)`,
    )
    .run(id, h.accountId, draftId, h.generation, target);
  parts.forEach((part, index) =>
    h.db
      .prepare(
        `INSERT INTO whatsapp_send_operations
         (id,batch_id,part_index,kind,request_digest,part_json,state,native_message_id,result_json,created_at,updated_at)
         VALUES(?,?,?,?,'digest','{}',?,?,?,1,1)`,
      )
      .run(
        `${id}-part-${index}`,
        id,
        index,
        part.kind ?? 'text',
        part.state,
        part.nativeId ?? null,
        part.result ?? null,
      ),
  );
}

function imessageBatch(
  h: { db: Db; accountId: string; generation: number },
  target: object,
  parts: Array<{ state: string; guid?: string }>,
): void {
  h.db
    .prepare(
      `INSERT INTO imessage_send_batches
       (id,account_id,draft_id,draft_revision,account_generation,store_identity,snapshot_json,snapshot_digest,body_digest,created_at)
       VALUES('im-batch',?,'draft',1,?,'store',?,'digest','digest',1)`,
    )
    .run(h.accountId, h.generation, JSON.stringify({ target, service: 'imessage', body: 'Hello', files: [] }));
  parts.forEach((part, index) =>
    h.db
      .prepare(
        `INSERT INTO imessage_send_parts (id,batch_id,part_index,kind,part_json,state,native_guid,created_at,updated_at)
         VALUES(?,'im-batch',?,'text','{}',?,?,1,1)`,
      )
      .run(`im-part-${index}`, index, part.state, part.guid ?? null),
  );
}

function slackAttempt(
  h: { db: Db; accountId: string; generation: number },
  id: string,
  state: string,
  receipt: object | null = null,
  predecessor: string | null = null,
): void {
  h.db
    .prepare(
      `INSERT INTO slack_send_attempts
       (id,account_id,team_id,self_id,generation,draft_id,draft_revision,predecessor_id,conversation_id,body,payload,
        payload_digest,client_message_id,state,receipt_json,created_at,updated_at)
       VALUES(?,?,'T1','U1',?,'draft',1,?,'D1','Hello','{}','digest',?,?,?,1,1)`,
    )
    .run(id, h.accountId, h.generation, predecessor, `client-${id}`, state, receipt ? JSON.stringify(receipt) : null);
}

const setState = (h: { db: Db }, table: string, id: string, state: string): void => {
  h.db.prepare(`UPDATE ${table} SET state=? WHERE id=?`).run(state, id);
};

it('WhatsApp is ready after the first acknowledged part with targetJid', () => {
  const h = account('whatsapp');
  whatsappBatch(h, [{ state: 'sending' }, { state: 'prepared' }]);
  const send = { source: 'whatsapp', accountId: h.accountId, draftId: 'draft', attemptId: 'wa-batch' } as const;
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });

  h.db
    .prepare(`UPDATE whatsapp_send_operations SET state='sent', native_message_id='wa-1' WHERE id=?`)
    .run('wa-batch-part-0');
  const conversation = { source: 'whatsapp', accountId: h.accountId, identity: { kind: 'native', id: PEER } };
  // Ready before the import: the conversation shows the send itself until the message arrives.
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'ready', conversation, recordId: null });

  const record = seedRecord(h.db, 'whatsapp', 'wa-1', { accountId: h.accountId });
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'ready', conversation, recordId: record.id });
  expect(newMessageDestination(h.db, { ...send, draftId: 'another-draft' })).toEqual({ state: 'stopped' });
});

it('WhatsApp follows a Retry of a part that failed before dispatch', () => {
  const h = account('whatsapp');
  whatsappBatch(h, [{ state: 'failed-before-dispatch' }]);
  const send = { source: 'whatsapp', accountId: h.accountId, draftId: 'draft', attemptId: 'wa-batch' } as const;
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'stopped' });

  // A Retry is a successor batch of its own; the New message send still names the original batch.
  const retry = (id: string, parent: string, ordinal: number, state: string): void => {
    whatsappBatch(h, [{ state }], PEER, id, `whatsapp-successor:${id}`);
    h.db
      .prepare(
        `INSERT INTO whatsapp_send_successors
         (successor_operation_id,successor_batch_id,account_id,root_operation_id,parent_operation_id,request_id,
          attempt_ordinal,origin_draft_id,origin_draft_revision,duplicate_risk_approved,created_at)
         VALUES(?,?,?,'wa-batch-part-0',?,?,?,'draft',1,0,2)`,
      )
      .run(`${id}-part-0`, id, h.accountId, parent, `request-${id}`, ordinal);
  };
  retry('wa-retry', 'wa-batch-part-0', 1, 'sending');
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });
  setState(h, 'whatsapp_send_operations', 'wa-retry-part-0', 'sent');
  expect(newMessageDestination(h.db, send)).toMatchObject({
    state: 'ready',
    conversation: { identity: { kind: 'native', id: PEER } },
  });

  // A draft reopened from Drafts names the retried batch; a later Retry of the same part still counts.
  setState(h, 'whatsapp_send_operations', 'wa-retry-part-0', 'failed-before-dispatch');
  const reopened = { ...send, attemptId: 'wa-retry' };
  expect(newMessageDestination(h.db, reopened)).toEqual({ state: 'stopped' });
  retry('wa-retry-2', 'wa-retry-part-0', 2, 'sent');
  expect(newMessageDestination(h.db, reopened)).toMatchObject({ state: 'ready' });
  expect(newMessageDestination(h.db, send)).toMatchObject({ state: 'ready' });
});

it('WhatsApp group creation stays in New message while the creation is uncertain, then opens the created group', () => {
  const h = account('whatsapp');
  whatsappBatch(h, [{ state: 'uncertain', kind: 'create-group' }, { state: 'prepared' }], null);
  const send = { source: 'whatsapp', accountId: h.accountId, draftId: 'draft', attemptId: 'wa-batch' } as const;
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });

  h.db
    .prepare(`UPDATE whatsapp_send_operations SET state='sent', result_json=? WHERE id='wa-batch-part-0'`)
    .run(JSON.stringify({ groupJid: GROUP, members: [] }));
  expect(newMessageDestination(h.db, send)).toEqual({
    state: 'ready',
    conversation: { source: 'whatsapp', accountId: h.accountId, identity: { kind: 'native', id: GROUP } },
    recordId: null,
  });
});

it('iMessage to an existing conversation is ready on acceptance', () => {
  const h = account('imessage');
  imessageBatch(h, { kind: 'conversation', guid: 'chat', rowId: 1 }, [{ state: 'dispatching' }]);
  const send = { source: 'imessage', accountId: h.accountId, draftId: 'draft', attemptId: 'im-batch' } as const;
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });

  setState(h, 'imessage_send_parts', 'im-part-0', 'accepted');
  const conversation = { source: 'imessage', accountId: h.accountId, identity: { kind: 'native', id: 'chat' } };
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'ready', conversation, recordId: null });

  h.db.prepare(`UPDATE imessage_send_parts SET state='observed', native_guid='im-1' WHERE id='im-part-0'`).run();
  const record = seedRecord(h.db, 'imessage', 'im-1', {
    accountId: h.accountId,
    edit(payload) {
      if (payload.source === 'imessage') payload.direction = 'outgoing';
    },
  });
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'ready', conversation, recordId: record.id });
});

it('iMessage to a new target waits', () => {
  const h = account('imessage');
  imessageBatch(h, { kind: 'direct', address: '+15555550100' }, [{ state: 'accepted' }]);
  const send = { source: 'imessage', accountId: h.accountId, draftId: 'draft', attemptId: 'im-batch' } as const;
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });

  // An uncertain part keeps New message waiting: a Check may still reveal the conversation.
  setState(h, 'imessage_send_parts', 'im-part-0', 'uncertain');
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });

  h.db.prepare(`UPDATE imessage_send_parts SET state='observed', native_guid='im-1' WHERE id='im-part-0'`).run();
  expect(newMessageDestination(h.db, send)).toEqual({ state: 'waiting' });
  const record = seedRecord(h.db, 'imessage', 'im-1', {
    accountId: h.accountId,
    edit(payload) {
      if (payload.source === 'imessage') payload.direction = 'outgoing';
    },
  });
  expect(newMessageDestination(h.db, send)).toMatchObject({
    state: 'ready',
    recordId: record.id,
    conversation: { source: 'imessage', accountId: h.accountId },
  });
});

it('every part failed before dispatch is stopped', () => {
  const wa = account('whatsapp');
  whatsappBatch(wa, [{ state: 'failed-before-dispatch' }, { state: 'cancelled' }]);
  const whatsapp = { source: 'whatsapp', accountId: wa.accountId, draftId: 'draft', attemptId: 'wa-batch' } as const;
  expect(newMessageDestination(wa.db, whatsapp)).toEqual({ state: 'stopped' });
  // A part that may still send keeps New message waiting for it.
  setState(wa, 'whatsapp_send_operations', 'wa-batch-part-1', 'prepared');
  expect(newMessageDestination(wa.db, whatsapp)).toEqual({ state: 'waiting' });
  wa.db.close();

  const im = account('imessage');
  imessageBatch(im, { kind: 'conversation', guid: 'chat', rowId: 1 }, [
    { state: 'failed-before-dispatch' },
    { state: 'cancelled' },
  ]);
  const imessage = { source: 'imessage', accountId: im.accountId, draftId: 'draft', attemptId: 'im-batch' } as const;
  expect(newMessageDestination(im.db, imessage)).toEqual({ state: 'stopped' });
  im.db.close();

  const sl = account('slack');
  slackAttempt(sl, 'attempt', 'rejected');
  const slack = { source: 'slack', accountId: sl.accountId, draftId: 'draft', attemptId: 'attempt' } as const;
  expect(newMessageDestination(sl.db, slack)).toEqual({ state: 'stopped' });
  // Retry is a successor attempt; the check follows it.
  slackAttempt(sl, 'retry', 'acknowledged', { conversationId: 'D1', ts: '1.000' }, 'attempt');
  expect(newMessageDestination(sl.db, slack)).toMatchObject({
    state: 'ready',
    conversation: { identity: { kind: 'native', id: 'D1' } },
  });
});

it('an uncertain dispatched part is ready', () => {
  const wa = account('whatsapp');
  whatsappBatch(wa, [{ state: 'uncertain' }, { state: 'prepared' }]);
  expect(
    newMessageDestination(wa.db, {
      source: 'whatsapp',
      accountId: wa.accountId,
      draftId: 'draft',
      attemptId: 'wa-batch',
    }),
  ).toEqual({
    state: 'ready',
    conversation: { source: 'whatsapp', accountId: wa.accountId, identity: { kind: 'native', id: PEER } },
    recordId: null,
  });
  wa.db.close();

  const im = account('imessage');
  imessageBatch(im, { kind: 'conversation', guid: 'chat', rowId: 1 }, [{ state: 'uncertain' }]);
  expect(
    newMessageDestination(im.db, {
      source: 'imessage',
      accountId: im.accountId,
      draftId: 'draft',
      attemptId: 'im-batch',
    }),
  ).toEqual({
    state: 'ready',
    conversation: { source: 'imessage', accountId: im.accountId, identity: { kind: 'native', id: 'chat' } },
    recordId: null,
  });
  im.db.close();

  const sl = account('slack');
  slackAttempt(sl, 'attempt', 'dispatching');
  const slack = { source: 'slack', accountId: sl.accountId, draftId: 'draft', attemptId: 'attempt' } as const;
  expect(newMessageDestination(sl.db, slack)).toEqual({ state: 'waiting' });
  setState(sl, 'slack_send_attempts', 'attempt', 'uncertain');
  expect(newMessageDestination(sl.db, slack)).toEqual({
    state: 'ready',
    conversation: { source: 'slack', accountId: sl.accountId, identity: { kind: 'native', id: 'D1' } },
    recordId: null,
  });
});

it('mail is unchanged: opens only the acquired message that matches the account and send receipt', () => {
  db = open(':memory:');
  const mail = db;
  const sent = (key: string, nativeId: string, accountKey: string, labels: string[]) =>
    seedRecord(mail, 'gmail', key, {
      accountKey,
      edit(payload) {
        if (payload.source === 'gmail') {
          payload.messageId = nativeId;
          payload.labels = labels;
        }
      },
    });
  const draft = sent('original', 'held-draft', 'me@example.test', ['DRAFT']);
  sent('other-owner', 'sent-id', 'other@example.test', ['SENT']);
  sent('unrelated', 'unrelated-id', 'me@example.test', ['SENT']);
  const accountId = draft.account_id;
  activateAccount(mail, 'gmail', 'me@example.test', null, 'gmail-unavailable');
  const generation = getSourceConnection(mail, accountId).generation;
  mail
    .prepare(
      `INSERT INTO email_compose_drafts
       (id,account_id,provider,generation,kind,revision,fields_json,state,created_at,updated_at)
       VALUES('draft',?,'gmail',?,'new',1,'{}','active',1,1)`,
    )
    .run(accountId, generation);
  const receipt = { kind: 'accepted', evidence: { nativeMessageId: 'sent-id', observedAt: 2 } };
  mail
    .prepare(
      `INSERT INTO email_compose_attempts
       (id,account_id,draft_id,local_revision,snapshot_json,authorization_id,state,outcome_json,created_at,updated_at)
       VALUES('attempt',?,'draft',1,'{}','auth','accepted',?,1,2)`,
    )
    .run(accountId, JSON.stringify(receipt));
  const attempt = { source: 'gmail', accountId, draftId: 'draft', attemptId: 'attempt' } as const;

  expect(newMessageDestination(mail, attempt)).toEqual({ state: 'waiting' });
  expect(newMessageDestination(mail, { ...attempt, draftId: 'another-draft' })).toEqual({ state: 'stopped' });
  const record = sent('exact-sent', 'sent-id', 'me@example.test', ['SENT']);
  expect(newMessageDestination(mail, attempt)).toMatchObject({ state: 'ready', recordId: record.id });
  mail.prepare('UPDATE email_compose_attempts SET state=?, outcome_json=NULL WHERE id=?').run('unknown', 'attempt');
  expect(newMessageDestination(mail, attempt)).toEqual({ state: 'stopped' });
});
