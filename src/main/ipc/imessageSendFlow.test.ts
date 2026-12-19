import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { getChatDraft, saveChatDraft } from '../../db/chat/chatDrafts';
import { claimImessagePart, settleImessagePart } from '../../db/imessage/imessageSendAttempts';
import type { ImessageExecutionContext, ImessageSendWork } from '../workers/imessageSendWorker';
import { inProcessReader } from './testing/reader';
import { createImessageSendIpc } from './imessageSend';
import { createChatIpc } from './chat';
import { requestConversationImport } from '../conversationImport';
vi.mock('electron', () => ({ app: { getAppPath: () => '/app', getPath: () => '/owned', isPackaged: true } }));
vi.mock('../conversationImport', () => ({ requestConversationImport: vi.fn() }));

let db: Db;
afterEach(() => {
  if (db?.open) db.close();
});
function setup() {
  db = open(':memory:');
  const accountId = seedRecord(db, 'imessage', 'held-message').account_id;
  db.prepare("UPDATE source_connections SET enabled=1,phase='idle' WHERE account_id=?").run(accountId);
  const generation = (
    db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(accountId) as { generation: number }
  ).generation;
  const context: ImessageExecutionContext = {
    region: 'US',
    accountId,
    accountGeneration: generation,
    storeIdentity: 'fixture:imsg-stub',
    chatDbPath: '/owned/chat.db',
    binaryPath: '/owned/stub',
    draftFileRoot: '/owned/private',
    fixture: true,
  };
  const events = vi.fn();
  const execute = vi.fn(async (work: ImessageSendWork) => {
    if (work.action !== 'execute') throw new Error('test-check-not-configured');
    claimImessagePart(db, work.partId, work.authorizationId, context, 5);
    return settleImessagePart(db, work.partId, { kind: 'accepted' }, 6);
  });
  const contextLookup = vi.fn(async () => context);
  const handlers = createImessageSendIpc({
    db: () => db,
    reader: () => inProcessReader(() => db),
    context: contextLookup,
    region: () => 'US',
    send: events,
    backfill: () => ({ imessageSend: execute, inspectImessageDraftFile: vi.fn() }),
    now: () => 4,
  });
  const chat = createChatIpc({
    db: () => db,
    reader: () => inProcessReader(() => db),
    send: events,
    announceSourceChange: vi.fn(),
    backfill: () => ({ chatMarkRead: vi.fn() }),
  });
  return { accountId, context, execute, handlers, events, contextLookup, chat };
}
async function draftFor(s: ReturnType<typeof setup>) {
  const initial = await s.handlers.imessageStartDraft(null as never, {
    accountId: s.accountId,
    address: '(415) 555-0102',
    service: 'sms',
  });
  return s.chat.saveChatDraft(null as never, {
    id: initial.id,
    revision: initial.revision,
    target: initial,
    body: 'Reviewed text',
  });
}
describe('Messages send main authorization flow', () => {
  it('rejects an existing conversation service changed after the visible preview', async () => {
    const s = setup();
    db.prepare("UPDATE imessage_chats SET service='imessage' WHERE account_id=? AND chat_guid='chat'").run(s.accountId);
    const draft = saveChatDraft(
      db,
      {
        revision: 0,
        target: {
          source: 'imessage',
          accountId: s.accountId,
          nativeConversationId: 'chat',
          parentId: null,
          recipients: [],
        },
        body: 'Reviewed as iMessage',
      },
      3,
    );
    db.prepare("UPDATE imessage_chats SET service='sms' WHERE account_id=? AND chat_guid='chat'").run(s.accountId);
    await expect(
      s.handlers.imessageSendAction(null as never, {
        action: 'accept',
        expectedService: 'imessage',
        draftId: draft.id,
        revision: draft.revision,
        requestId: 'old-preview',
      }),
    ).rejects.toThrow('imessage-preparation-changed');
    expect(s.execute).not.toHaveBeenCalled();
    expect(db.prepare('SELECT count(*) n FROM imessage_send_batches').get()).toEqual({ n: 0 });
    expect(getChatDraft(db, draft.id)?.body).toBe('Reviewed as iMessage');
  });
  it('does not broaden held direct approval to a renderer-supplied unknown recipient', async () => {
    const s = setup(),
      draft = await draftFor(s);
    const recipient = { ...draft.recipients[0]!, nativeId: '+14155559999', label: '+14155559999' };
    await expect(
      s.chat.saveChatDraft(null as never, {
        id: draft.id,
        revision: draft.revision,
        target: { ...draft, recipients: [recipient] },
        body: 'Changed destination',
        imessagePreparation: {
          ...draft.imessagePreparation!,
          draftRevision: draft.revision + 1,
          target: { kind: 'direct', address: recipient.nativeId },
          directApproved: true,
        },
      }),
    ).rejects.toThrow('chat-recipient-unavailable');
    expect(getChatDraft(db, draft.id)?.body).toBe('Reviewed text');
    expect(s.execute).not.toHaveBeenCalled();
  });
  it('fences a draft edit made while asynchronous store validation is pending', async () => {
    const s = setup(),
      draft = await draftFor(s);
    s.contextLookup.mockImplementationOnce(async () => {
      saveChatDraft(db, { id: draft.id, revision: draft.revision, target: draft, body: 'Edited during validation' }, 7);
      return s.context;
    });
    await expect(
      s.handlers.imessageSendAction(null as never, {
        action: 'accept',
        expectedService: 'sms',
        draftId: draft.id,
        revision: draft.revision,
        requestId: 'awaited',
      }),
    ).rejects.toThrow('chat-draft-conflict');
    expect(s.execute).not.toHaveBeenCalled();
    expect(getChatDraft(db, draft.id)?.body).toBe('Edited during validation');
    expect(db.prepare('SELECT count(*) n FROM imessage_send_batches').get()).toEqual({ n: 0 });
  });
  it('does not expose filesystem diagnostics through renderer effects', async () => {
    const s = setup();
    s.contextLookup.mockRejectedValueOnce(new Error('ENOENT /private/owned/chat.db'));
    await expect(
      s.handlers.imessageStartDraft(null as never, { accountId: s.accountId, address: '+14155550102', service: 'sms' }),
    ).rejects.toThrow('imessage-send-unavailable');
    expect(s.execute).not.toHaveBeenCalled();
  });
  it('saves an exact normalized direct target and sends one immutable revision', async () => {
    const s = setup(),
      draft = await draftFor(s);
    expect(draft.recipients[0]?.nativeId).toBe('+14155550102');
    const action = {
      action: 'accept' as const,
      expectedService: 'sms' as const,
      draftId: draft.id,
      revision: draft.revision,
      requestId: 'explicit-1',
    };
    const [first, second] = await Promise.all([
      s.handlers.imessageSendAction(null as never, action),
      s.handlers.imessageSendAction(null as never, action),
    ]);
    expect(first?.id).toBe(second?.id);
    expect(s.execute).toHaveBeenCalledOnce();
    expect(first?.parts[0]?.state).toBe('accepted');
    expect(getChatDraft(db, draft.id)).toBeNull();
    const repeat = await s.handlers.imessageSendAction(null as never, action);
    expect(repeat?.id).toBe(first?.id);
    expect(s.execute).toHaveBeenCalledOnce();
  });
  // Value: protects=a dispatched iMessage send imports at once through the ordinary check (messaging-polish D6);
  // fails_when=the send owner never asks, asks twice for one batch, or names another account or generation;
  // why_new=task 4.4; seam=requestConversationImport
  it('asks for an import of the conversation after the first dispatched part', async () => {
    vi.mocked(requestConversationImport).mockClear();
    const s = setup(),
      draft = await draftFor(s);
    await s.handlers.imessageSendAction(null as never, {
      action: 'accept',
      expectedService: 'sms',
      draftId: draft.id,
      revision: draft.revision,
      requestId: 'explicit-import',
    });
    expect(requestConversationImport).toHaveBeenCalledTimes(1);
    expect(requestConversationImport).toHaveBeenCalledWith({
      accountId: s.accountId,
      generation: s.context.accountGeneration,
      source: 'imessage',
      nativeConversationId: '+14155550102',
    });
  });
  it('rejects stale revisions without dispatching or losing newer edits', async () => {
    const s = setup(),
      draft = await draftFor(s);
    const changed = saveChatDraft(db, { id: draft.id, revision: draft.revision, target: draft, body: 'Newer text' }, 4);
    await expect(
      s.handlers.imessageSendAction(null as never, {
        action: 'accept',
        expectedService: 'sms',
        draftId: draft.id,
        revision: draft.revision,
        requestId: 'old',
      }),
    ).rejects.toThrow();
    expect(s.execute).not.toHaveBeenCalled();
    expect(getChatDraft(db, draft.id)?.revision).toBe(changed.revision);
    expect(getChatDraft(db, draft.id)?.body).toBe('Newer text');
  });
  it('a history read does not authorize sending and retained reads remain available', async () => {
    const s = setup(),
      draft = await draftFor(s);
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(s.accountId);
    expect(await s.handlers.imessageBatches(null as never, { accountId: s.accountId, draftId: draft.id })).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(s.execute).not.toHaveBeenCalled();
  });
});
