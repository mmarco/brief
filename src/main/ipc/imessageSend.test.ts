import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { getChatDraft, saveChatDraft } from '../../db/chat/chatDrafts';
import { installOrdinaryLiveGuard, installTestLiveGuard } from '../testing/liveTestGuard';
import {
  claimImessagePart,
  getImessageBatch,
  getImessagePart,
  markImessageObserved,
  settleImessagePart,
} from '../../db/imessage/imessageSendAttempts';
import type { ImessageExecutionContext, ImessageSendWork } from '../workers/imessageSendWorker';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { BACKGROUND_READ_REQUEST_NAMES } from '../../shared/web/ipc/channels';
import { READS } from '../workers/reader-protocol';
import { inProcessReader } from './testing/reader';
import { createImessageSendIpc } from './imessageSend';
vi.mock('electron', () => ({ app: { getAppPath: () => '/app', getPath: () => '/owned', isPackaged: true } }));

const requests = REQUESTS as Record<
  string,
  { execution: string; args: { safeParse(value: unknown): { success: boolean } } }
>;
describe('iMessage send IPC authority', () => {
  it('declares explicit effects with strict bounded identity-only arguments', () => {
    expect(requests.imessageStartDraft?.execution).toBe('effect');
    expect(requests.imessageSendAction?.execution).toBe('effect');
    expect(requests.openImessageInMessages?.execution).toBe('effect');
    const input = { accountId: 'account', address: '+14155550102', service: 'sms' };
    expect(requests.imessageStartDraft?.args.safeParse([input]).success).toBe(true);
    expect(requests.imessageStartDraft?.args.safeParse([{ ...input, path: '/private/chat.db' }]).success).toBe(false);
    expect(requests.imessageStartDraft?.args.safeParse([{ ...input, service: 'auto' }]).success).toBe(false);
    expect(
      requests.imessageSendAction?.args.safeParse([
        { action: 'accept', draftId: 'draft', revision: 1, requestId: 'request', expectedService: 'imessage' },
      ]).success,
    ).toBe(true);
    expect(
      requests.imessageSendAction?.args.safeParse([
        { action: 'check', accountId: 'account', batchId: 'batch', partId: 'part', bytes: [1] },
      ]).success,
    ).toBe(false);
    expect(
      requests.openImessageInMessages?.args.safeParse([{ kind: 'reply', recordId: 'record', url: 'sms:untrusted' }])
        .success,
    ).toBe(false);
    expect(requests.openImessageInMessages?.args.safeParse([{ kind: 'reply', recordId: 'record' }]).success).toBe(true);
  });

  it('places only status reads in the independent readonly reader lanes', () => {
    for (const [name, read] of [
      ['imessageBatch', 'getImessageBatch'],
      ['imessageBatches', 'listImessageBatches'],
    ] as const) {
      expect(requests[name]?.execution).toBe('reader');
      expect(read in READS).toBe(true);
      expect((BACKGROUND_READ_REQUEST_NAMES as readonly string[]).includes(name)).toBe(true);
    }
    expect((BACKGROUND_READ_REQUEST_NAMES as readonly string[]).includes('imessageSendAction')).toBe(false);
    expect((BACKGROUND_READ_REQUEST_NAMES as readonly string[]).includes('openImessageInMessages')).toBe(false);
  });
});

describe('iMessage repeat of uncertain work (complete-uat-ws08-compose-sending D7)', () => {
  let db: Db;
  afterEach(() => {
    if (db?.open) db.close();
  });
  // One accepted single-part batch whose dispatch ended uncertain (a lost helper reply).
  async function uncertainBatch() {
    db = open(':memory:');
    const accountId = seedRecord(db, 'imessage', 'held-message').account_id;
    db.prepare("UPDATE source_connections SET enabled=1,phase='idle' WHERE account_id=?").run(accountId);
    const { generation } = db
      .prepare('SELECT generation FROM source_connections WHERE account_id=?')
      .get(accountId) as { generation: number };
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
    const execute = vi.fn(async (work: ImessageSendWork) => {
      if (work.action !== 'execute') throw new Error('test-check-not-configured');
      claimImessagePart(db, work.partId, work.authorizationId, context, 5);
      return settleImessagePart(db, work.partId, { kind: 'uncertain', errorCode: 'lost-reply' }, 6);
    });
    const handlers = createImessageSendIpc({
      db: () => db,
      reader: () => inProcessReader(() => db),
      context: vi.fn(async () => context),
      region: () => 'US',
      send: vi.fn(),
      backfill: () => ({ imessageSend: execute, inspectImessageDraftFile: vi.fn() }),
      now: () => 4,
    });
    const started = await handlers.imessageStartDraft(null as never, {
      accountId,
      address: '(415) 555-0102',
      service: 'sms',
    });
    const draft = saveChatDraft(
      db,
      { id: started.id, revision: started.revision, target: started, body: 'Reviewed text' },
      4,
    );
    const batch = await handlers.imessageSendAction(null as never, {
      action: 'accept',
      expectedService: 'sms',
      draftId: draft.id,
      revision: draft.revision,
      requestId: 'explicit-1',
    });
    const part = batch!.parts[0]!;
    expect(part.state).toBe('uncertain');
    expect(execute).toHaveBeenCalledOnce();
    return { accountId, batch: batch!, part, execute, handlers };
  }

  it('repeat without approval creates no successor', async () => {
    const s = await uncertainBatch();
    const repeat = {
      action: 'repeat-uncertain' as const,
      accountId: s.accountId,
      batchId: s.batch.id,
      revision: s.batch.revision,
      requestId: 'repeat-1',
      partId: s.part.id,
    };
    // Whatever the window sends: the field missing, or anything but true.
    for (const unapproved of [repeat, { ...repeat, duplicateRiskApproved: false }]) {
      await expect(s.handlers.imessageSendAction(null as never, unapproved as never)).rejects.toThrow(
        'imessage-send-risk-unapproved',
      );
    }
    const after = getImessageBatch(db, s.accountId, s.batch.id)!;
    expect(after.parts).toHaveLength(1);
    expect(after.parts.some((part) => part.predecessorId === s.part.id)).toBe(false);
    expect(after.revision).toBe(s.batch.revision);
    expect(s.execute).toHaveBeenCalledOnce();

    // The acknowledged repeat is what authorizes one successor.
    const approved = await s.handlers.imessageSendAction(null as never, { ...repeat, duplicateRiskApproved: true });
    expect(approved!.parts.filter((part) => part.predecessorId === s.part.id)).toHaveLength(1);
    expect(s.execute).toHaveBeenCalledTimes(2);
  });
});

describe('iMessage confirmation soon after the send (confirm-sends-soon-after-send)', () => {
  let db: Db;
  afterEach(() => {
    if (db?.open) db.close();
  });
  // One single-part text batch that Messages accepts with `nativeGuid`; the check finds it once `inHistory` is set.
  async function acceptedBatch(nativeGuid: string | null) {
    db = open(':memory:');
    const accountId = seedRecord(db, 'imessage', 'held-message').account_id;
    db.prepare("UPDATE source_connections SET enabled=1,phase='idle' WHERE account_id=?").run(accountId);
    const { generation } = db
      .prepare('SELECT generation FROM source_connections WHERE account_id=?')
      .get(accountId) as { generation: number };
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
    const history = { inHistory: false };
    const work = vi.fn(async (input: ImessageSendWork) => {
      if (input.action === 'execute') {
        claimImessagePart(db, input.partId, input.authorizationId, context, 5);
        return settleImessagePart(db, input.partId, { kind: 'accepted', nativeGuid, nativeRowId: 41 }, 6);
      }
      if (input.action !== 'check') throw new Error('test-work-not-configured');
      const part = getImessagePart(db, input.partId)!;
      return history.inHistory && part.nativeGuid ? markImessageObserved(db, part.id, part.nativeGuid, 7) : part;
    });
    const scheduled: Array<{ accountId: string; check: () => Promise<boolean> }> = [];
    const send = vi.fn();
    const handlers = createImessageSendIpc({
      db: () => db,
      reader: () => inProcessReader(() => db),
      context: vi.fn(async () => context),
      region: () => 'US',
      send,
      backfill: () => ({ imessageSend: work, inspectImessageDraftFile: vi.fn() }),
      confirmAccepted: (id, check) => scheduled.push({ accountId: id, check }),
      now: () => 4,
    });
    const started = await handlers.imessageStartDraft(null as never, {
      accountId,
      address: '(415) 555-0102',
      service: 'sms',
    });
    const draft = saveChatDraft(
      db,
      { id: started.id, revision: started.revision, target: started, body: 'Reviewed text' },
      4,
    );
    const batch = (await handlers.imessageSendAction(null as never, {
      action: 'accept',
      expectedService: 'sms',
      draftId: draft.id,
      revision: draft.revision,
      requestId: 'explicit-1',
    }))!;
    expect(batch.parts[0]!.state).toBe('accepted');
    work.mockClear();
    send.mockClear();
    return { accountId, batch, part: batch.parts[0]!, work, send, history, scheduled };
  }

  it('schedules the exact identity check after acceptance and settles once the part is in history', async () => {
    // Value: protects=an accepted part moves to "In message history" through the same check and change announcement
    // as the user's Check; fails_when=nothing is scheduled, the check uses another rule, or the renderer is not told;
    // why_new=confirm-sends-soon-after-send 3.1; seam=ImessageSendIpcDeps.confirmAccepted
    const s = await acceptedBatch('native-guid-1');
    expect(s.scheduled).toHaveLength(1);
    expect(s.scheduled[0]!.accountId).toBe(s.accountId);
    const check = s.scheduled[0]!.check;

    expect(await check()).toBe(false);
    expect(s.work).toHaveBeenCalledOnce();
    expect(s.work.mock.calls[0]![0]).toEqual({ action: 'check', partId: s.part.id });
    expect(s.send).toHaveBeenCalledWith('onImessageSendChanged', { accountId: s.accountId, batchId: s.batch.id });
    expect(getImessagePart(db, s.part.id)!.state).toBe('accepted');

    s.history.inHistory = true;
    expect(await check()).toBe(true);
    expect(getImessagePart(db, s.part.id)!.state).toBe('observed');
    expect(s.work).toHaveBeenCalledTimes(2);
    expect(s.work.mock.calls.every(([input]) => input.action === 'check')).toBe(true);
  });

  it('schedules nothing for an accepted part without a native identity', async () => {
    // Value: protects=a part Messages accepted without a native identity stays accepted awaiting history and is not
    // checked; fails_when=a schedule polls a part no exact check can ever confirm; why_new=confirm-sends-soon-after-send
    // 3.1; seam=ImessageSendIpcDeps.confirmAccepted
    const s = await acceptedBatch(null);
    expect(s.scheduled).toHaveLength(0);
    expect(getImessagePart(db, s.part.id)!.state).toBe('accepted');
  });

  it('ends the schedule without a check once the account is disabled', async () => {
    // Value: protects=no Messages read runs for a disabled account; fails_when=a scheduled check still reads history
    // after the user turned the account off; why_new=confirm-sends-soon-after-send 3.1; seam=scheduled check guard
    const s = await acceptedBatch('native-guid-1');
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(s.accountId);
    expect(await s.scheduled[0]!.check()).toBe(true);
    expect(s.work).not.toHaveBeenCalled();
    expect(getImessagePart(db, s.part.id)!.state).toBe('accepted');
  });
});

describe('the live test send guard (add-personal-test-profiles task 7.3)', () => {
  let db: Db;
  let remove = (): void => {};
  afterEach(() => {
    remove();
    if (db?.open) db.close();
  });
  /** A saved direct draft to (415) 555-0102 and its accept action; `accept(id)` sends it with request `id`. */
  async function prepared() {
    db = open(':memory:');
    const accountId = seedRecord(db, 'imessage', 'held-message').account_id;
    db.prepare("UPDATE source_connections SET enabled=1,phase='idle' WHERE account_id=?").run(accountId);
    const { generation } = db
      .prepare('SELECT generation FROM source_connections WHERE account_id=?')
      .get(accountId) as { generation: number };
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
    const work = vi.fn(async (input: ImessageSendWork) => {
      if (input.action !== 'execute') throw new Error('test-work-not-configured');
      claimImessagePart(db, input.partId, input.authorizationId, context, 5);
      return settleImessagePart(db, input.partId, { kind: 'accepted', nativeGuid: null, nativeRowId: 41 }, 6);
    });
    const handlers = createImessageSendIpc({
      db: () => db,
      reader: () => inProcessReader(() => db),
      context: vi.fn(async () => context),
      region: () => 'US',
      send: vi.fn(),
      backfill: () => ({ imessageSend: work, inspectImessageDraftFile: vi.fn() }),
      now: () => 4,
    });
    const started = await handlers.imessageStartDraft(null as never, {
      accountId,
      address: '(415) 555-0102',
      service: 'sms',
    });
    const draft = saveChatDraft(
      db,
      { id: started.id, revision: started.revision, target: started, body: 'Reviewed text' },
      4,
    );
    const accept = (requestId: string) =>
      handlers.imessageSendAction(null as never, {
        action: 'accept',
        expectedService: 'sms',
        draftId: draft.id,
        revision: draft.revision,
        requestId,
      });
    return { accept, work, draft };
  }
  const batches = (): number => db.prepare('SELECT count(*) FROM imessage_send_batches').pluck().get() as number;

  it('refuses a recipient outside the allowlist before any batch is recorded, and keeps the draft', async () => {
    remove = installTestLiveGuard([{ role: 'phone', sourceKind: 'imessage', value: '+1 202 555 0142' }]);
    const s = await prepared();
    await expect(s.accept('explicit-1')).rejects.toThrow('live-test-recipient-refused');
    expect(s.work).not.toHaveBeenCalled();
    expect(batches()).toBe(0);
    expect(getChatDraft(db, s.draft.id)?.body).toBe('Reviewed text');
  });

  it('dispatches the same draft revision once the recipient is allowlisted after a refusal', async () => {
    remove = installTestLiveGuard([{ role: 'phone', sourceKind: 'imessage', value: '+1 202 555 0142' }]);
    const s = await prepared();
    await expect(s.accept('explicit-1')).rejects.toThrow('live-test-recipient-refused');
    remove();
    remove = installTestLiveGuard([{ role: 'phone', sourceKind: 'imessage', value: '415.555.0102' }]);
    expect((await s.accept('explicit-2'))!.parts[0]!.state).toBe('accepted');
    expect(s.work).toHaveBeenCalledOnce();
  });

  it('dispatches as before under the guard of an ordinary profile', async () => {
    const ordinary = installOrdinaryLiveGuard();
    remove = ordinary.remove;
    const s = await prepared();
    expect((await s.accept('explicit-1'))!.parts[0]!.state).toBe('accepted');
    expect(s.work).toHaveBeenCalledOnce();
    expect(ordinary.lines).toEqual([]);
  });
});
