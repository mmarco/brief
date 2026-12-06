import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { emailComposeReads } from './emailComposeReads';
import type { MailProvider } from '../../shared/web/emailCompose';

let db: Db;
let accountId: string;
let generation: number;

beforeEach(() => {
  db = open(':memory:');
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'test-account-unavailable');
  accountId = active.account.id;
  generation = active.connection.generation;
});
afterEach(() => db.close());

type Row = {
  id: string;
  kind: 'new' | 'reply' | 'reply-all' | 'forward' | 'draft';
  parent: string | null;
  updatedAt: number;
  state?: 'active' | 'discarded' | 'sent';
  account?: string;
  provider?: MailProvider;
  generation?: number;
};
function insert(row: Row): void {
  db.prepare(
    `INSERT INTO email_compose_drafts(id,account_id,provider,generation,kind,parent_record_id,revision,fields_json,state,created_at,updated_at)
    VALUES(?,?,?,?,?,?,1,?,?,?,?)`,
  ).run(
    row.id,
    row.account ?? accountId,
    row.provider ?? 'gmail',
    row.generation ?? generation,
    row.kind,
    row.parent,
    JSON.stringify({ to: 'ana@example.test', cc: '', bcc: '', subject: 'Re: Plans', markdown: 'Private body' }),
    row.state ?? 'active',
    1,
    row.updatedAt,
  );
}
const read = (recordIds: string[], source: MailProvider = 'gmail', account = accountId) =>
  emailComposeReads.threadReplyDrafts(db, { source, accountId: account, recordIds });

describe('threadReplyDrafts', () => {
  it('lists active reply, reply-all and forward drafts of the thread, newest first', () => {
    insert({ id: 'reply', kind: 'reply', parent: 'gmail:m1', updatedAt: 10 });
    insert({ id: 'reply-all', kind: 'reply-all', parent: 'gmail:m2', updatedAt: 30 });
    insert({ id: 'forward', kind: 'forward', parent: 'gmail:m1', updatedAt: 20 });
    insert({ id: 'other-thread', kind: 'reply', parent: 'gmail:elsewhere', updatedAt: 40 });
    expect(read(['gmail:m1', 'gmail:m2'])).toEqual([
      { draftId: 'reply-all', kind: 'reply-all', parentRecordId: 'gmail:m2', updatedAt: 30 },
      { draftId: 'forward', kind: 'forward', parentRecordId: 'gmail:m1', updatedAt: 20 },
      { draftId: 'reply', kind: 'reply', parentRecordId: 'gmail:m1', updatedAt: 10 },
    ]);
    expect(read(['gmail:none'])).toEqual([]);
  });

  it('skips sent, discarded, new and draft kinds', () => {
    insert({ id: 'sent', kind: 'reply', parent: 'gmail:m1', updatedAt: 10, state: 'sent' });
    insert({ id: 'discarded', kind: 'forward', parent: 'gmail:m1', updatedAt: 20, state: 'discarded' });
    insert({ id: 'new', kind: 'new', parent: 'gmail:m1', updatedAt: 30 });
    insert({ id: 'draft', kind: 'draft', parent: 'gmail:m1', updatedAt: 40 });
    insert({ id: 'kept', kind: 'reply', parent: 'gmail:m1', updatedAt: 5 });
    expect(read(['gmail:m1']).map((row) => row.draftId)).toEqual(['kept']);
  });

  it('skips a draft whose send was confirmed', () => {
    insert({ id: 'confirmed', kind: 'reply', parent: 'gmail:m1', updatedAt: 20 });
    insert({ id: 'open', kind: 'reply-all', parent: 'gmail:m1', updatedAt: 10 });
    const attempt = db.prepare(
      `INSERT INTO email_compose_attempts(id,account_id,draft_id,local_revision,snapshot_json,authorization_id,state,created_at,updated_at)
      VALUES(?,?,?,1,'{}',?,?,1,1)`,
    );
    attempt.run('a-confirmed', accountId, 'confirmed', 'auth-confirmed', 'sent-confirmed');
    attempt.run('a-not-sent', accountId, 'open', 'auth-not-sent', 'not-sent');
    expect(read(['gmail:m1']).map((row) => row.draftId)).toEqual(['open']);
  });

  it('skips other accounts, providers and stale generations', () => {
    const other = activateAccount(db, 'gmail', 'other@example.test', null, 'test-account-unavailable');
    insert({
      id: 'other-account',
      kind: 'reply',
      parent: 'gmail:m1',
      updatedAt: 10,
      account: other.account.id,
      generation: other.connection.generation,
    });
    insert({ id: 'other-provider', kind: 'reply', parent: 'gmail:m1', updatedAt: 20, provider: 'outlook-mail' });
    insert({ id: 'stale', kind: 'reply', parent: 'gmail:m1', updatedAt: 30, generation: generation - 1 });
    insert({ id: 'current', kind: 'reply', parent: 'gmail:m1', updatedAt: 5 });
    expect(read(['gmail:m1']).map((row) => row.draftId)).toEqual(['current']);
    // The account is a Gmail account: a row filed under another provider never answers for it.
    expect(read(['gmail:m1'], 'outlook-mail')).toEqual([]);
    db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(accountId);
    expect(read(['gmail:m1'])).toEqual([]);
  });

  it('returns ids and times only, no fields_json', () => {
    insert({ id: 'reply', kind: 'reply', parent: 'gmail:m1', updatedAt: 10 });
    const [row] = read(['gmail:m1']);
    expect(Object.keys(row!).sort()).toEqual(['draftId', 'kind', 'parentRecordId', 'updatedAt']);
    expect(JSON.stringify(row)).not.toMatch(/Private body|Re: Plans|ana@example/);
  });
});
