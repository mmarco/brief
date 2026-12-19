import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import {
  acceptImessageBatch,
  authorizeImessageParts,
  claimImessagePart,
  imessagePreparedAuthorization,
  settleImessagePart,
} from './imessageSendAttempts';
import { findObservedImessagePartIdentity, listImessageBatches } from './imessageSendReads';

describe('private Messages batch reads', () => {
  let db: Db;
  let accountId: string;
  beforeEach(() => {
    db = open(':memory:');
    accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
  });
  afterEach(() => db.close());

  it('pages only this account in stable descending order', () => {
    for (let i = 0; i < 3; i++)
      acceptImessageBatch(
        db,
        {
          accountId,
          draftId: `draft-${i}`,
          revision: 1,
          accountGeneration: 0,
          storeIdentity: 'fixture-store',
          target: { kind: 'direct', address: '+14155550123' },
          service: 'imessage',
          body: `${i}`,
          files: [],
        },
        i + 1,
      );
    const first = listImessageBatches(db, { accountId, limit: 2 });
    expect(first.items.map((item) => item.draftId)).toEqual(['draft-2', 'draft-1']);
    expect(first.nextCursor).toBeTruthy();
    expect(
      listImessageBatches(db, { accountId, limit: 2, cursor: first.nextCursor! }).items.map((item) => item.draftId),
    ).toEqual(['draft-0']);
    expect(() => listImessageBatches(db, { accountId, limit: 51 })).toThrow();
  });

  it('a direct batch belongs to the direct conversation of its one other handle on the same service', () => {
    const direct = (draftId: string, address: string, service: 'imessage' | 'sms') =>
      acceptImessageBatch(
        db,
        {
          accountId,
          draftId,
          revision: 1,
          accountGeneration: 0,
          storeIdentity: 'fixture-store',
          target: { kind: 'direct', address },
          service,
          body: 'Hi',
          files: [],
        },
        1,
      );
    direct('to-ana', '+14155550123', 'imessage');
    direct('to-ana-sms', '+14155550123', 'sms');
    direct('to-bo', '+14155550999', 'imessage');
    const chat = (guid: string, isGroup: number, service: string, members: string[]) => {
      db.prepare(
        'INSERT INTO imessage_chats(account_id,chat_guid,row_id,identifier,display_name,is_group,service) VALUES(?,?,1,?,?,?,?)',
      ).run(accountId, guid, guid, '', isGroup, service);
      members.forEach((value, ordinal) =>
        db
          .prepare(
            "INSERT INTO imessage_chat_members(account_id,chat_guid,ordinal,handle,kind,value) VALUES(?,?,?,?,'phone',?)",
          )
          .run(accountId, guid, ordinal, value, value),
      );
    };
    chat('iMessage;-;+14155550123', 0, 'iMessage', ['+14155550123']);
    chat('iMessage;+;pair', 1, 'iMessage', ['+14155550123']);
    chat('iMessage;-;two', 0, 'iMessage', ['+14155550123', '+14155550999']);
    const drafts = (conversationGuid: string) =>
      listImessageBatches(db, { accountId, conversationGuid, limit: 50 }).items.map((item) => item.draftId);
    expect(drafts('iMessage;-;+14155550123')).toEqual(['to-ana']);
    expect(drafts('iMessage;+;pair')).toEqual([]);
    expect(drafts('iMessage;-;two')).toEqual([]);
  });

  it('links only an acquired outgoing GUID with exact destination, service and post-claim time', () => {
    const batch = acceptImessageBatch(
      db,
      {
        accountId,
        draftId: 'draft-one',
        revision: 1,
        accountGeneration: 0,
        storeIdentity: 'fixture-store',
        target: { kind: 'direct', address: '+14155550123' },
        service: 'imessage',
        body: 'Hello',
        files: [],
      },
      1,
    );
    const part = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 2).parts[0]!;
    claimImessagePart(
      db,
      part.id,
      imessagePreparedAuthorization(db, part.id)!,
      { accountId, accountGeneration: 0, storeIdentity: 'fixture-store' },
      12,
    );
    settleImessagePart(db, part.id, { kind: 'accepted', nativeGuid: 'guid-1', nativeRowId: 99 }, 13);
    db.prepare(
      "INSERT INTO imessage_chats(account_id,chat_guid,row_id,identifier,display_name,is_group,service) VALUES(?, 'chat-1',1,'+14155550123','',0,'imessage')",
    ).run(accountId);
    db.prepare(
      "INSERT INTO imessage_chat_members(account_id,chat_guid,ordinal,handle,kind,value) VALUES(?,'chat-1',0,'+14155550123','phone','+14155550123')",
    ).run(accountId);
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES('record-1',?,'guid-1','message',1,'hash',1,'hash','live')",
    ).run(accountId);
    db.prepare(
      `INSERT INTO imessage_messages
      (record_id,account_id,guid,row_id,chat_guid,timestamp,direction,service,context,body,body_format,
       body_status,normalized_body,normalized_preview,normalized_status)
      VALUES('record-1',?,'guid-1',99,'chat-1',10,'outgoing','imessage','personal','Hello','text','ok','Hello','Hello','ok')`,
    ).run(accountId);
    expect(findObservedImessagePartIdentity(db, part.id)).toBeNull();
    db.prepare("UPDATE imessage_messages SET timestamp=12,service='sms' WHERE record_id='record-1'").run();
    expect(findObservedImessagePartIdentity(db, part.id)).toBeNull();
    db.prepare("UPDATE imessage_messages SET service='iMessage',direction='incoming' WHERE record_id='record-1'").run();
    expect(findObservedImessagePartIdentity(db, part.id)).toBeNull();
    db.prepare(
      "UPDATE imessage_messages SET direction='outgoing',chat_guid='wrong-chat' WHERE record_id='record-1'",
    ).run();
    expect(findObservedImessagePartIdentity(db, part.id)).toBeNull();
    db.prepare("UPDATE imessage_messages SET chat_guid='chat-1' WHERE record_id='record-1'").run();
    expect(findObservedImessagePartIdentity(db, part.id)).toEqual({ recordId: 'record-1', guid: 'guid-1' });
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES('record-2',?,'guid-2','message',1,'hash',1,'hash','live')",
    ).run(accountId);
    db.prepare(
      `INSERT INTO imessage_messages
      (record_id,account_id,guid,row_id,chat_guid,timestamp,direction,service,context,body,body_format,
       body_status,normalized_body,normalized_preview,normalized_status)
      VALUES('record-2',?,'guid-2',100,'chat-1',11,'outgoing','iMessage','personal','Hello','text','ok','Hello','Hello','ok')`,
    ).run(accountId);
    expect(findObservedImessagePartIdentity(db, part.id)).toEqual({ recordId: 'record-1', guid: 'guid-1' });
    db.prepare("UPDATE imessage_messages SET timestamp=13 WHERE record_id='record-2'").run();
    expect(findObservedImessagePartIdentity(db, part.id)).toBeNull();
  });
});
