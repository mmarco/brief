// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBriefForTests } from './brief';
import { useWhatsappSend } from './useWhatsappSend';

describe('useWhatsappSend', () => {
  let host: HTMLDivElement;
  let root: Root;
  let current: ReturnType<typeof useWhatsappSend>;
  let draftId: string | null = 'draft';
  let accountId = 'account';
  const action = vi.fn();
  const list = vi.fn();
  const batch = vi.fn();
  const listener = vi.fn();

  function Probe(): null {
    current = useWhatsappSend(draftId, accountId);
    return null;
  }

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    draftId = 'draft';
    accountId = 'account';
    action.mockReset().mockResolvedValue({ state: 'accepted', batch: { id: 'batch', operations: [] } });
    list.mockReset().mockResolvedValue({ rows: [], nextCursor: null });
    batch.mockReset().mockResolvedValue(null);
    listener.mockReset().mockReturnValue(() => {});
    setBriefForTests({
      whatsappBatches: list,
      whatsappBatch: batch,
      whatsappSendAction: action,
      onWhatsappSendChanged: listener,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(Probe)));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    setBriefForTests(null);
    vi.unstubAllGlobals();
  });

  it('starts one explicit acceptance for duplicate clicks and never acts on mount', async () => {
    expect(action).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.all([current.send(3), current.send(3)]);
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]?.[0]).toMatchObject({ action: 'accept', draftId: 'draft', revision: 3 });
  });

  it('keeps event-held batches and actions on the current draft, including after a stale scope callback', async () => {
    const own = {
      id: 'batch-own',
      accountId: 'account',
      draftId: 'draft',
      revision: 3,
      operations: [{ id: 'own-operation' }],
    };
    const other = { id: 'batch-other', accountId: 'account', draftId: 'other-draft', revision: 4, operations: [] };
    list.mockResolvedValue({ rows: [own], nextCursor: null });
    batch.mockResolvedValue(other);
    const oldListener = listener.mock.calls[0]?.[0] as (change: { accountId: string; batchId: string }) => void;
    await act(async () => oldListener({ accountId: 'account', batchId: 'batch-other' }));
    expect(current.batches.map((row) => row.id)).toEqual(['batch-own']);
    expect(list).toHaveBeenLastCalledWith({ accountId: 'account', draftId: 'draft', limit: 50 });
    expect(action).not.toHaveBeenCalled();
    await act(async () => {
      await current.retry(current.batches[0]!.operations[0]!.id, current.batches[0]!.revision);
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]?.[0]).toMatchObject({ action: 'retry', operationId: 'own-operation' });

    accountId = 'new-account';
    draftId = 'new-draft';
    list.mockResolvedValue({ rows: [], nextCursor: null });
    await act(async () => root.render(createElement(Probe)));
    list.mockImplementation(({ accountId: requestedAccount }: { accountId: string }) =>
      Promise.resolve({ rows: requestedAccount === 'account' ? [own] : [], nextCursor: null }),
    );
    const readsBeforeStaleEvent = list.mock.calls.length;
    await act(async () => oldListener({ accountId: 'account', batchId: 'batch-other' }));
    expect(current.batches).toEqual([]);
    expect(list).toHaveBeenCalledTimes(readsBeforeStaleEvent);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('recovers a held batch by account when its origin draft is missing', async () => {
    draftId = null;
    list.mockResolvedValue({ rows: [], nextCursor: null });
    batch.mockResolvedValue({ id: 'batch-held', accountId: 'account', draftId: 'missing', operations: [] });
    await act(async () => root.render(createElement(Probe)));
    const onChanged = listener.mock.lastCall?.[0] as (change: { accountId: string; batchId: string }) => void;
    await act(async () => onChanged({ accountId: 'account', batchId: 'batch-held' }));
    expect(current.batches.map((row) => row.id)).toEqual(['batch-held']);
    expect(list).toHaveBeenLastCalledWith({ accountId: 'account', limit: 50 });
  });

  it('evicts private status after the account read fence rejects a late Delete result', async () => {
    list.mockResolvedValue({
      rows: [{ id: 'held', accountId: 'account', draftId: 'draft', operations: [] }],
      nextCursor: null,
    });
    await act(async () => current.refresh());
    expect(current.batches.map((row) => row.id)).toEqual(['held']);
    list.mockRejectedValue(new Error('chat-account-removing'));
    await act(async () => current.refresh());
    expect(current.batches).toEqual([]);
  });

  it('does not apply a stale rejected status read to a newly selected account', async () => {
    let rejectOld!: (cause: Error) => void;
    const oldRead = new Promise<never>((_, reject) => {
      rejectOld = reject;
    });
    list.mockImplementation(({ accountId: requested }: { accountId: string }) =>
      requested === 'account'
        ? oldRead
        : Promise.resolve({
            rows: [{ id: 'new-held', accountId: 'new-account', draftId: 'new-draft', operations: [] }],
            nextCursor: null,
          }),
    );
    let pending!: Promise<void>;
    await act(async () => {
      pending = current.refresh();
    });
    accountId = 'new-account';
    draftId = 'new-draft';
    await act(async () => root.render(createElement(Probe)));
    expect(current.batches.map((row) => row.id)).toEqual(['new-held']);
    await act(async () => {
      rejectOld(new Error('chat-account-removing'));
      await pending;
    });
    expect(current.batches.map((row) => row.id)).toEqual(['new-held']);
    expect(current.error).toBe('');
  });

  // Value: protects=a WhatsApp action that the live test send guard refused names the guard and its reason;
  // fails_when=the raw IPC message shows; why_new=add-personal-test-profiles 7.4; seam=useWhatsappSend perform catch
  it('names a live test guard refusal of a delivery action', async () => {
    action.mockRejectedValueOnce(
      new Error("Error invoking remote method 'whatsappSendAction': Error: live-test-send-limit"),
    );
    await act(async () => {
      await current.send(3).catch(() => undefined);
    });
    expect(current.error).toBe(
      'The live test guard refused this send: this run reached its send limit. Your text stays in Brief.',
    );
  });
});
