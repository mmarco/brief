import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { prepareImessageDirectDraft, imessageSendSnapshot, convertImessageReplyDraft } from './imessageSendSnapshot';
import { saveChatDraft } from '../chat/chatDrafts';

describe('iMessage draft preparation', () => {
  let db: Db;
  let accountId: string;
  const binding = { accountGeneration: 0, storeIdentity: 'fixture-store' };
  beforeEach(() => {
    db = open(':memory:');
    accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
  });
  afterEach(() => db.close());

  it('saves a typed direct recipient without making it a known Contact', () => {
    const draft = prepareImessageDirectDraft(
      db,
      { accountId, address: ' TEST@EXAMPLE.COM ', service: 'imessage' },
      { ...binding, accountId },
      1,
    );
    expect(draft.recipients[0]?.nativeId).toBe('test@example.com');
    expect(draft.imessagePreparation?.target).toEqual({ kind: 'direct', address: 'test@example.com' });
    const updated = saveChatDraft(db, { id: draft.id, revision: draft.revision, target: draft, body: 'Hello' }, 2);
    expect(imessageSendSnapshot(db, updated.id, updated.revision, { ...binding, accountId }, [])?.body).toBe('Hello');
  });

  it('rejects a stale draft revision before freezing', () => {
    const draft = prepareImessageDirectDraft(
      db,
      { accountId, address: '+14155550123', service: 'sms' },
      { ...binding, accountId },
      1,
    );
    expect(() => imessageSendSnapshot(db, draft.id, draft.revision + 1, { ...binding, accountId }, [])).toThrow(
      'chat-draft-conflict',
    );
  });

  it('converts a legacy parent only through an explicit new revision', () => {
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES(? ,?,'imessage','chat-guid','parent-guid','text',1,1,1)",
    ).run('legacy', accountId);
    const converted = convertImessageReplyDraft(db, 'legacy', 1, 2);
    expect(converted.parentId).toBeNull();
    expect(converted.revision).toBe(2);
  });

  it('freezes acquired groupness and native/normalized members into the immutable snapshot', () => {
    db.prepare(
      "INSERT INTO imessage_chats(account_id,chat_guid,row_id,identifier,display_name,is_group,service) VALUES(?,'iMessage;+;family',7,'family','Family',1,'iMessage')",
    ).run(accountId);
    db.prepare(
      "INSERT INTO imessage_chat_members(account_id,chat_guid,ordinal,handle,kind,value) VALUES(?,'iMessage;+;family',0,'(415) 555-0123','phone','+14155550123'),(?,'iMessage;+;family',1,'sue@example.com','email','sue@example.com')",
    ).run(accountId, accountId);
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('group-draft',?,'imessage','iMessage;+;family',NULL,'Hi family',1,1,1)",
    ).run(accountId);
    const snapshot = imessageSendSnapshot(db, 'group-draft', 1, { ...binding, accountId }, []);
    expect(snapshot.service).toBe('imessage');
    expect(snapshot.target).toEqual({
      kind: 'conversation',
      guid: 'iMessage;+;family',
      rowId: 7,
      isGroup: true,
      members: [
        { handle: '(415) 555-0123', kind: 'phone', value: '+14155550123' },
        { handle: 'sue@example.com', kind: 'email', value: 'sue@example.com' },
      ],
    });
  });
});
