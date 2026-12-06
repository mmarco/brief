import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { ensureSourceAccount } from '../../db/source/sourceAccounts';
import {
  acceptImessageBatch,
  authorizeImessageParts,
  getImessagePart,
  imessagePreparedAuthorization,
} from '../../db/imessage/imessageSendAttempts';
import { recoverImessageLaunch, runImessageSendWorker, type ImessageExecutionContext } from './imessageSendWorker';
import { ImsgRpcError } from '../../connectors/imessage/imsg-client';
import { ImessageSendClient } from '../../connectors/imessage/send-client';

let db: Db;
afterEach(() => db?.close());

function setup() {
  db = open(':memory:');
  const accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
  db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
  const context: ImessageExecutionContext = {
    accountId,
    accountGeneration: 0,
    storeIdentity: 'fixture-store',
    chatDbPath: '/fixture/chat.db',
    binaryPath: '/fixture/imsg',
    draftFileRoot: '/fixture/files',
    fixture: true,
    region: 'US',
  };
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
    10,
  );
  const authorized = authorizeImessageParts(db, batch.id, 'send-remaining', 'request-one', 11).parts[0]!;
  return { context, partId: authorized.id, authorizationId: imessagePreparedAuthorization(db, authorized.id)! };
}

describe('runImessageSendWorker', () => {
  it('claims durably before exactly one native request and saves acknowledgement', async () => {
    const { context, partId, authorizationId } = setup();
    const sendPart = vi.fn(async () => {
      expect(getImessagePart(db, partId)?.state).toBe('dispatching');
      return { accepted: true as const, nativeGuid: null, nativeRowId: null };
    });
    const result = await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, {
      validateStore: vi.fn(async () => {}),
      validateTarget: vi.fn(async () => {}),
      createClient: () => ({ sendPart, close: vi.fn(async () => {}), start: () => undefined }),
      now: () => 20,
    });
    expect(sendPart).toHaveBeenCalledTimes(1);
    expect(result.state).toBe('accepted');
    expect(getImessagePart(db, partId)?.state).toBe('accepted');
  });

  it('keeps a lost response uncertain and never sends during Check', async () => {
    const { context, partId, authorizationId } = setup();
    const sendPart = vi.fn(async () => {
      throw new Error('reply lost');
    });
    const options = {
      validateStore: vi.fn(async () => {}),
      validateTarget: vi.fn(async () => {}),
      createClient: () => ({ sendPart, close: vi.fn(async () => {}), start: () => undefined }),
      now: () => 20,
    };
    const result = await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, options);
    expect(result.state).toBe('uncertain');
    await runImessageSendWorker(db, { action: 'check', partId }, context, options);
    expect(sendPart).toHaveBeenCalledTimes(1);
  });

  it('settles a claimed preflight failure without dispatch and rejects duplicate execution', async () => {
    const { context, partId, authorizationId } = setup();
    const sendPart = vi.fn(async () => ({ accepted: true as const, nativeGuid: null, nativeRowId: null }));
    const validateStore = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('store replaced'));
    const options = {
      validateStore,
      validateTarget: vi.fn(async () => {}),
      createClient: () => ({ sendPart, close: vi.fn(async () => {}), start: () => undefined }),
      now: () => 20,
    };
    const result = await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, options);
    expect(result.state).toBe('failed-before-dispatch');
    expect(sendPart).not.toHaveBeenCalled();
    await expect(
      runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, {
        ...options,
        validateStore: vi.fn(async () => {}),
      }),
    ).rejects.toThrow();
    expect(sendPart).not.toHaveBeenCalled();
  });

  it('expires launch-held authorization without dispatching during recovery', async () => {
    const { context, partId } = setup();
    const sendPart = vi.fn();
    await recoverImessageLaunch(
      db,
      context,
      { cutoff: 20, highWater: 20, batchLimit: 50, checksPerAccount: 4 },
      {
        validateStore: vi.fn(async () => {}),
        createClient: () => ({ sendPart, close: vi.fn(async () => {}), start: () => undefined }),
        now: () => 21,
      },
    );
    expect(sendPart).not.toHaveBeenCalled();
    expect(getImessagePart(db, partId)?.state).toBe('prepared');
    expect(imessagePreparedAuthorization(db, partId)).toBeNull();
  });

  it('caps launch recovery at four read-only native checks for an account', async () => {
    const { context, partId, authorizationId } = setup();
    const sendPart = vi.fn(async () => ({ accepted: true as const, nativeGuid: 'FX-RECOVER-0', nativeRowId: null }));
    const execute = (id: string, authorization: string) =>
      runImessageSendWorker(db, { action: 'execute', partId: id, authorizationId: authorization }, context, {
        validateStore: vi.fn(async () => {}),
        validateTarget: vi.fn(async () => {}),
        now: () => 20,
        createClient: () => ({ start: () => undefined, close: vi.fn(async () => {}), sendPart }),
      });
    await execute(partId, authorizationId);
    for (let index = 1; index < 5; index++) {
      const batch = acceptImessageBatch(
        db,
        {
          accountId: context.accountId,
          draftId: `draft-${index}`,
          revision: 1,
          accountGeneration: 0,
          storeIdentity: context.storeIdentity,
          target: { kind: 'direct', address: '+14155550123' },
          service: 'imessage',
          body: `Hello ${index}`,
          files: [],
        },
        10 + index,
      );
      const part = authorizeImessageParts(db, batch.id, 'send-remaining', `request-${index}`, 15).parts[0]!;
      sendPart.mockResolvedValueOnce({ accepted: true, nativeGuid: `FX-RECOVER-${index}`, nativeRowId: null });
      await execute(part.id, imessagePreparedAuthorization(db, part.id)!);
    }
    const read = vi.fn(async () => ({ chats: [] }));
    const result = await recoverImessageLaunch(
      db,
      context,
      { cutoff: 0, highWater: 100, batchLimit: 50, checksPerAccount: 4 },
      {
        validateStore: vi.fn(async () => {}),
        now: () => 101,
        createReadClient: () => ({ request: read, kill: vi.fn(async () => {}) }),
      },
    );
    expect(result.checks).toBe(4);
    expect(read).toHaveBeenCalledTimes(4);
    expect(sendPart).toHaveBeenCalledTimes(5);
  });

  it('refuses a later file part when a reviewed group changes members under the same GUID', async () => {
    db = open(':memory:');
    const accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
    const context: ImessageExecutionContext = {
      accountId,
      accountGeneration: 0,
      storeIdentity: 'fixture-store',
      chatDbPath: '/fixture/chat.db',
      binaryPath: '/fixture/imsg',
      draftFileRoot: '/fixture/files',
      fixture: true,
      region: 'US',
    };
    const target = {
      kind: 'conversation' as const,
      guid: 'iMessage;+;family',
      rowId: 7,
      isGroup: true,
      members: [
        { handle: '+14155550123', kind: 'phone' as const, value: '+14155550123' },
        { handle: 'sue@example.com', kind: 'email' as const, value: 'sue@example.com' },
      ],
    };
    const batch = acceptImessageBatch(
      db,
      {
        accountId,
        draftId: 'group-draft',
        revision: 1,
        accountGeneration: 0,
        storeIdentity: 'fixture-store',
        target,
        service: 'imessage',
        body: 'Hello group',
        files: [{ id: 'file-one', filename: 'note.txt', bytes: 4, sha256: 'a'.repeat(64) }],
      },
      10,
    );
    const parts = authorizeImessageParts(db, batch.id, 'send-remaining', 'group-request', 11).parts;
    const sendPart = vi.fn(async () => ({ accepted: true as const, nativeGuid: null, nativeRowId: null }));
    let currentMembers = ['+14155550123', 'sue@example.com'];
    const options = {
      validateStore: vi.fn(async () => {}),
      readChats: vi.fn(async () => [
        {
          id: 7,
          guid: target.guid,
          identifier: 'family',
          name: 'Family',
          service: 'iMessage',
          lastMessageAt: 1,
          participants: currentMembers,
          isGroup: true,
        },
      ]),
      verifyFile: vi.fn(async () => '/verified/note.txt'),
      createClient: () => ({ sendPart, close: vi.fn(async () => {}), start: () => undefined }),
      now: () => 20,
    };
    await runImessageSendWorker(
      db,
      { action: 'execute', partId: parts[0]!.id, authorizationId: imessagePreparedAuthorization(db, parts[0]!.id)! },
      context,
      options,
    );
    expect(sendPart).toHaveBeenCalledTimes(1);
    currentMembers = ['+14155550123', 'new@example.com'];
    await expect(
      runImessageSendWorker(
        db,
        { action: 'execute', partId: parts[1]!.id, authorizationId: imessagePreparedAuthorization(db, parts[1]!.id)! },
        context,
        options,
      ),
    ).rejects.toThrow('imessage-send-target-changed');
    expect(sendPart).toHaveBeenCalledTimes(1);
    expect(getImessagePart(db, parts[1]!.id)?.state).toBe('prepared');
  });

  it('checks native ambiguity even when ordinary acquisition has imported only one candidate', async () => {
    const { context, partId, authorizationId } = setup();
    await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, {
      validateStore: vi.fn(async () => {}),
      validateTarget: vi.fn(async () => {}),
      now: () => 20,
      createClient: () => ({
        start: () => undefined,
        close: vi.fn(async () => {}),
        sendPart: vi.fn(async () => ({ accepted: true as const, nativeGuid: 'FX-SEND-0001', nativeRowId: 5001 })),
      }),
    });
    const chat = {
      id: 7,
      guid: 'iMessage;-;+14155550123',
      identifier: '+14155550123',
      name: '+14155550123',
      service: 'iMessage',
      last_message_at: '2026-10-17T12:00:00.000Z',
      participants: ['+14155550123'],
      is_group: false,
    };
    const row = {
      id: 5001,
      chat_id: 7,
      guid: 'FX-SEND-0001',
      sender: '+14155550123',
      is_from_me: true,
      text: 'Hello',
      created_at: '2026-10-17T12:00:00.000Z',
      attachments: [],
      reactions: [],
      destination_caller_id: 'me@icloud.example',
      chat_guid: chat.guid,
      chat_identifier: chat.identifier,
      chat_name: chat.name,
      participants: chat.participants,
      is_group: false,
    };
    const freshDuplicate = { ...row, id: 5002, guid: 'FX-SEND-0002' };
    const oldDuplicate = { ...row, id: 4000, guid: 'FX-OLD-0001', created_at: '1970-01-01T00:00:00.010Z' };
    let messages = [row, freshDuplicate];
    await publishExactImessageNativeMessage(
      db,
      { id: context.accountId, key: '', generation: context.accountGeneration },
      validateImsgChats({ chats: [chat] })[0]!,
      validateImsgMessages({ messages: [row] }, chat.id)[0]!,
      { region: context.region, signal: new AbortController().signal },
    );
    const request = vi.fn(async (method: string) => (method === 'chats.list' ? { chats: [chat] } : { messages }));
    const errors: unknown[] = [];
    const check = () =>
      runImessageSendWorker(db, { action: 'check', partId }, context, {
        validateStore: vi.fn(async () => {}),
        now: () => Date.parse(row.created_at),
        createReadClient: () => ({ request, kill: vi.fn(async () => {}) }),
        onNativeCheckError: (error) => errors.push(error),
      });
    expect((await check()).state).toBe('accepted');
    expect(db.prepare('SELECT COUNT(*) n FROM imessage_messages WHERE account_id=?').get(context.accountId)).toEqual({
      n: 1,
    });
    messages = [row, oldDuplicate];
    const checked = await check();
    expect(request).toHaveBeenCalledWith('messages.history', {
      chat_id: 7,
      start: new Date(20).toISOString(),
      limit: 50,
      attachments: true,
    });
    expect(errors).toEqual([]);
    expect(
      db
        .prepare("SELECT COUNT(*) n FROM imessage_messages WHERE account_id=? AND guid='FX-SEND-0001'")
        .get(context.accountId),
    ).toEqual({ n: 1 });
    expect(checked.state).toBe('observed');
  });

  it('keeps a returned GUID accepted when native content or direct-chat identity is ambiguous', async () => {
    const { context, partId, authorizationId } = setup();
    await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, {
      validateStore: vi.fn(async () => {}),
      validateTarget: vi.fn(async () => {}),
      now: () => 20,
      createClient: () => ({
        start: () => undefined,
        close: vi.fn(async () => {}),
        sendPart: vi.fn(async () => ({ accepted: true as const, nativeGuid: 'FX-SEND-0001', nativeRowId: 5001 })),
      }),
    });
    const chat = {
      id: 7,
      guid: 'iMessage;-;+14155550123',
      identifier: '+14155550123',
      name: 'Person',
      service: 'iMessage',
      last_message_at: '2026-10-17T12:00:00.000Z',
      participants: ['+14155550123'],
      is_group: false,
    };
    const row = {
      id: 5001,
      chat_id: 7,
      guid: 'FX-SEND-0001',
      sender: '+14155550123',
      is_from_me: true,
      text: 'Wrong body',
      created_at: '2026-10-17T12:00:00.000Z',
      attachments: [],
      reactions: [],
      chat_guid: chat.guid,
      chat_identifier: chat.identifier,
      chat_name: chat.name,
      participants: chat.participants,
      is_group: false,
    };
    const check = (chats: unknown[]) =>
      runImessageSendWorker(db, { action: 'check', partId }, context, {
        validateStore: vi.fn(async () => {}),
        createReadClient: () => ({
          request: vi.fn(async (method: string) => (method === 'chats.list' ? { chats } : { messages: [row] })),
          kill: vi.fn(async () => {}),
        }),
      });
    expect((await check([chat])).state).toBe('accepted');
    row.text = 'Hello';
    expect((await check([chat, { ...chat, id: 8, guid: 'iMessage;-;alias' }])).state).toBe('accepted');
    expect(db.prepare('SELECT COUNT(*) n FROM imessage_messages WHERE account_id=?').get(context.accountId)).toEqual({
      n: 0,
    });
  });
});
import { publishExactImessageNativeMessage } from '../imessageSourceDriver';
import { validateImsgChats, validateImsgMessages } from '../../connectors/imessage/source-mapper';

describe('Messages Automation denial (WS-08 D6)', () => {
  // The pinned imsg v0.8.1's reply when macOS refuses its Apple event (docs/sources/imessage.md, "Automation denial").
  const denied = () =>
    new ImsgRpcError(
      -32603,
      'Internal error',
      'AppleScript failed: 18:68: execution error: Not authorized to send Apple events to Messages. (-1743)',
    );

  function twoPartSetup() {
    db = open(':memory:');
    const accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
    const context: ImessageExecutionContext = {
      accountId,
      accountGeneration: 0,
      storeIdentity: 'fixture-store',
      chatDbPath: '/fixture/chat.db',
      binaryPath: '/fixture/imsg',
      draftFileRoot: '/fixture/files',
      fixture: true,
      region: 'US',
    };
    const batch = acceptImessageBatch(
      db,
      {
        accountId,
        draftId: 'denied-draft',
        revision: 1,
        accountGeneration: 0,
        storeIdentity: 'fixture-store',
        target: { kind: 'direct', address: '+14155550123' },
        service: 'imessage',
        body: 'Hello',
        files: [{ id: 'file-one', filename: 'note.txt', bytes: 4, sha256: 'a'.repeat(64) }],
      },
      10,
    );
    const parts = authorizeImessageParts(db, batch.id, 'send-remaining', 'denied-request', 11).parts;
    expect(parts).toHaveLength(2);
    return { context, batchId: batch.id, parts: parts.map((part) => part.id) };
  }

  /** The real send client over a fake helper port: each call answers with the next outcome. */
  function helper(outcomes: Array<'accept' | 'deny'>) {
    const request = vi.fn(async () => {
      const outcome = outcomes.shift();
      if (outcome === 'deny') throw denied();
      if (outcome === 'accept') return { ok: true, transport: 'applescript' };
      throw new Error('unexpected send');
    });
    return {
      request,
      options: {
        validateStore: vi.fn(async () => {}),
        validateTarget: vi.fn(async () => {}),
        verifyFile: vi.fn(async () => '/verified/note.txt'),
        createClient: () => new ImessageSendClient({ request, kill: vi.fn(async () => {}) }),
        now: () => 20,
      },
    };
  }

  /** Main's execution rule (`src/main/ipc/imessageSend.ts` `execute`): parts in order, stopping at the first unaccepted. */
  async function executeBatch(
    partIds: string[],
    context: ImessageExecutionContext,
    options: ReturnType<typeof helper>['options'],
  ) {
    for (const partId of partIds) {
      const authorizationId = imessagePreparedAuthorization(db, partId);
      if (!authorizationId) continue;
      const result = await runImessageSendWorker(db, { action: 'execute', partId, authorizationId }, context, options);
      if (result.state !== 'accepted' && result.state !== 'observed') break;
    }
  }

  it('denial settles Not sent and later parts stay unsent', async () => {
    const { context, batchId, parts } = twoPartSetup();
    const first = helper(['deny', 'accept']);
    await executeBatch(parts, context, first.options);
    expect(first.request).toHaveBeenCalledTimes(1);
    expect(getImessagePart(db, parts[0]!)).toMatchObject({
      state: 'failed-before-dispatch',
      errorCode: 'imessage-automation-denied',
    });
    expect(getImessagePart(db, parts[1]!)?.state).toBe('prepared');

    // Access granted afterwards sends nothing on its own: the denied part holds no authorization.
    expect(imessagePreparedAuthorization(db, parts[0]!)).toBeNull();
    // Send remaining picks up the denied part and the later one, in order, once each.
    authorizeImessageParts(db, batchId, 'send-remaining', 'after-grant', 30);
    const second = helper(['accept', 'accept']);
    await executeBatch(parts, context, second.options);
    expect(second.request).toHaveBeenCalledTimes(2);
    expect(getImessagePart(db, parts[0]!)?.state).toBe('accepted');
    expect(getImessagePart(db, parts[1]!)?.state).toBe('accepted');
  });

  it('denial on part 2 leaves part 1 accepted', async () => {
    const { context, parts } = twoPartSetup();
    const run = helper(['accept', 'deny']);
    await executeBatch(parts, context, run.options);
    expect(run.request).toHaveBeenCalledTimes(2);
    expect(getImessagePart(db, parts[0]!)?.state).toBe('accepted');
    expect(getImessagePart(db, parts[1]!)).toMatchObject({
      state: 'failed-before-dispatch',
      errorCode: 'imessage-automation-denied',
    });
  });

  it('a helper failure after handoff without -1743 stays uncertain', async () => {
    const { context, parts } = twoPartSetup();
    const request = vi.fn(async () => {
      throw new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: Not authorized to send Apple events to Messages.',
      );
    });
    await executeBatch(parts, context, {
      ...helper([]).options,
      createClient: () => new ImessageSendClient({ request, kill: vi.fn(async () => {}) }),
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(getImessagePart(db, parts[0]!)).toMatchObject({
      state: 'uncertain',
      errorCode: 'imessage-send-response-lost',
    });
    expect(getImessagePart(db, parts[1]!)?.state).toBe('prepared');
  });
});
