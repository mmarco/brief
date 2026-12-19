// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImessageBatch } from '../../../shared/web/imessageSend';
import type { SlackSendAttempt } from '../../../shared/web/slackSend';
import type { WhatsappBatch, WhatsappOperation } from '../../../shared/web/whatsappSend';
import { setBriefForTests } from './brief';
import {
  dismissConversationSend,
  placeConversationSends,
  useConversationSends,
  useDraftSends,
  type ConversationSend,
  type ConversationSendRef,
  type DraftSendRef,
} from './useConversationSends';

const JID = 'peer@s.whatsapp.net';
const op = (id: string, partIndex: number, state: WhatsappOperation['state'], extra: Partial<WhatsappOperation> = {}) =>
  ({
    id,
    batchId: 'batch',
    partIndex,
    kind: 'text',
    requestDigest: 'a'.repeat(64),
    state,
    nativeMessageId: state === 'sent' ? `native-${id}` : null,
    errorCode: null,
    synchronizationPending: false,
    ...extra,
  }) satisfies WhatsappOperation;
const waBatch = (id: string, createdAt: number, operations: WhatsappOperation[], targetJid = JID): WhatsappBatch => ({
  id,
  draftId: 'draft',
  revision: 2,
  accountId: 'wa',
  targetJid,
  createdAt,
  operations: operations.map((part) => ({ ...part, batchId: id })),
});

describe('useConversationSends', () => {
  let host: HTMLDivElement;
  let root: Root;
  let current: ConversationSend[] = [];
  let ref: ConversationSendRef = { source: 'whatsapp', accountId: 'wa', nativeConversationId: JID };
  const whatsappBatches = vi.fn();
  const imessageBatches = vi.fn();
  const slackSendAttempts = vi.fn();
  const dismissedChatSends = vi.fn();
  const chatDraft = vi.fn();
  const listeners: Record<string, Array<(change: { accountId: string }) => void>> = {};
  const listen = (name: string) =>
    vi.fn((callback: (change: { accountId: string }) => void) => {
      (listeners[name] ??= []).push(callback);
      return () => {};
    });

  let draftRef: DraftSendRef = { source: 'whatsapp', accountId: 'wa', draftId: 'draft' };
  function Probe(): null {
    current = useConversationSends(ref);
    return null;
  }
  function DraftProbe(): null {
    current = useDraftSends(draftRef);
    return null;
  }
  async function mountDraft(next: DraftSendRef): Promise<void> {
    draftRef = next;
    await act(async () => root.render(createElement(DraftProbe)));
    for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
  }
  async function mount(next: ConversationSendRef): Promise<void> {
    ref = next;
    await act(async () => root.render(createElement(Probe)));
    for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    current = [];
    for (const key of Object.keys(listeners)) delete listeners[key];
    whatsappBatches.mockReset().mockResolvedValue({ rows: [], nextCursor: null });
    imessageBatches.mockReset().mockResolvedValue({ items: [], nextCursor: null });
    slackSendAttempts.mockReset().mockResolvedValue({ items: [], nextCursor: null });
    dismissedChatSends.mockReset().mockResolvedValue([]);
    // No draft by default: a part blocks nothing, so dismissal and upgrade rows hide it as before.
    chatDraft.mockReset().mockResolvedValue(null);
    setBriefForTests({
      whatsappBatches,
      imessageBatches,
      slackSendAttempts,
      dismissedChatSends,
      chatDraft,
      onWhatsappSendChanged: listen('whatsapp'),
      onImessageSendChanged: listen('imessage'),
      onSlackSendChanged: listen('slack'),
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    setBriefForTests(null);
    vi.unstubAllGlobals();
  });

  it('parts sort by dispatch time', async () => {
    // Main lists the newest batch first; the conversation reads oldest first, parts in their batch order.
    whatsappBatches.mockResolvedValue({
      rows: [
        waBatch('later', 200, [op('later-text', 0, 'sent'), op('later-file', 1, 'uncertain', { kind: 'file' })]),
        waBatch('earlier', 100, [op('earlier-text', 0, 'sent')]),
      ],
      nextCursor: null,
    });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.dispatchedAt, send.state])).toEqual([
      ['earlier-text', 100, 'sent'],
      ['later-text', 200, 'sent'],
      ['later-file', 200, 'uncertain'],
    ]);
    expect(whatsappBatches).toHaveBeenCalledWith({ accountId: 'wa', targetJid: JID, limit: 50 });
    expect(current[0]).toMatchObject({
      source: 'whatsapp',
      batchId: 'earlier',
      revision: 2,
      nativeMessageId: 'native-earlier-text',
      service: null,
    });
  });

  it('a part from another conversation is absent', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [
        waBatch('mine', 100, [op('mine-text', 0, 'sent')]),
        waBatch('theirs', 150, [op('theirs-text', 0, 'uncertain')], 'other@s.whatsapp.net'),
        // A group creation has no conversation yet: it is never a message of this one.
        { ...waBatch('group', 160, [op('create', 0, 'uncertain', { kind: 'create-group' })]), targetJid: null },
      ],
      nextCursor: null,
    });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => send.partId)).toEqual(['mine-text']);
  });

  it('a started batch with no part sent shows its waiting parts with Send remaining on the last', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [waBatch('held', 100, [op('text', 0, 'waiting'), op('file', 1, 'prepared', { kind: 'file' })])],
      nextCursor: null,
    });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.state, send.remaining])).toEqual([
      ['text', 'waiting', 'none'],
      ['file', 'waiting', 'ready'],
    ]);
  });

  it('an interrupted batch shows Send remaining under its last sent part, and waits for a check when a part is uncertain', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [
        waBatch('stopped', 100, [op('text', 0, 'sent'), op('file', 1, 'prepared', { kind: 'file' })]),
        waBatch('unsure', 200, [op('u-text', 0, 'uncertain'), op('u-file', 1, 'prepared', { kind: 'file' })]),
        waBatch('running', 300, [op('r-text', 0, 'sending'), op('r-file', 1, 'prepared', { kind: 'file' })]),
      ],
      nextCursor: null,
    });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.remaining])).toEqual([
      ['text', 'ready'],
      ['u-text', 'after-check'],
      // A batch that is still sending offers no Send remaining.
      ['r-text', 'none'],
    ]);
  });

  it('reads Messages batches of the conversation and names the service', async () => {
    const part = {
      id: 'p1',
      batchId: 'm1',
      index: 0,
      kind: 'text' as const,
      state: 'accepted' as const,
      predecessorId: null,
      nativeGuid: 'guid-1',
      nativeRowId: null,
      errorCode: null,
      file: null,
      createdAt: 50,
      updatedAt: 50,
    };
    const batch: ImessageBatch = {
      id: 'm1',
      accountId: 'im',
      draftId: 'draft',
      revision: 3,
      service: 'sms',
      target: { kind: 'conversation', guid: 'SMS;-;+14155550100', rowId: 1 },
      body: 'Hi',
      files: [],
      createdAt: 50,
      parts: [
        part,
        { ...part, id: 'p2', index: 1, kind: 'file', state: 'uncertain', nativeGuid: null },
        { ...part, id: 'p3', index: 2, kind: 'file', state: 'prepared', nativeGuid: null },
      ],
    };
    imessageBatches.mockResolvedValue({ items: [batch], nextCursor: null });
    await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'SMS;-;+14155550100' });
    expect(imessageBatches).toHaveBeenCalledWith({
      accountId: 'im',
      conversationGuid: 'SMS;-;+14155550100',
      limit: 50,
    });
    // Messages never waits on an uncertain part: Send remaining stays available for the never-attempted part.
    expect(current.map((send) => [send.partId, send.state, send.service, send.remaining])).toEqual([
      ['p1', 'sent', 'SMS', 'none'],
      ['p2', 'uncertain', 'SMS', 'ready'],
    ]);
    expect(current[0]?.nativeMessageId).toBe('guid-1');
  });

  it('reads Slack attempts of the conversation, with Cancel before send for one not yet sent', async () => {
    const attempt = {
      id: 'a1',
      accountId: 'sl',
      generation: 1,
      teamId: 'T',
      selfId: 'U',
      draftId: 'draft',
      draftRevision: 4,
      predecessorId: null,
      nativeConversationId: 'C1',
      parentId: null,
      body: 'Hi',
      composition: null,
      payload: '{}',
      payloadDigest: 'd',
      clientMessageId: 'c',
      state: 'acknowledged',
      error: null,
      retryAfter: null,
      receipt: { teamId: 'T', selfId: 'U', conversationId: 'C1', threadTs: null, ts: '1.0001', clientMessageId: 'c' },
      published: false,
      createdAt: 10,
      updatedAt: 10,
    } satisfies SlackSendAttempt;
    slackSendAttempts.mockResolvedValue({
      items: [
        { ...attempt, id: 'a2', state: 'waiting', receipt: null, createdAt: 20 },
        attempt,
        { ...attempt, id: 'thread', parentId: '0.9', createdAt: 15 },
        { ...attempt, id: 'other', nativeConversationId: 'C2', createdAt: 16 },
      ],
      nextCursor: null,
    });
    await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1' });
    expect(slackSendAttempts).toHaveBeenCalledWith({ accountId: 'sl', conversationId: 'C1', limit: 50 });
    expect(current.map((send) => [send.partId, send.state, send.nativeMessageId, send.syncPending])).toEqual([
      ['a1', 'sent', '1.0001', true],
      ['a2', 'waiting', null, false],
    ]);
    expect(current[0]).toMatchObject({ batchId: 'a1', revision: 4, draftId: 'draft' });
  });

  it('a Slack thread reads only the replies sent to that thread (I2)', async () => {
    const attempt = (id: string, parentId: string | null): SlackSendAttempt => ({
      id,
      accountId: 'sl',
      generation: 1,
      teamId: 'T',
      selfId: 'U',
      draftId: `draft-${id}`,
      draftRevision: 1,
      predecessorId: null,
      nativeConversationId: 'C1',
      parentId,
      body: 'Hi',
      composition: null,
      payload: '{}',
      payloadDigest: 'd',
      clientMessageId: 'c',
      state: 'uncertain',
      error: null,
      retryAfter: null,
      receipt: null,
      published: false,
      createdAt: 10,
      updatedAt: 10,
    });
    slackSendAttempts.mockResolvedValue({
      items: [attempt('main', null), attempt('in-thread', '0.9'), attempt('other-thread', '0.8')],
      nextCursor: null,
    });
    await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1', parentId: '0.9' });
    expect(current.map((send) => send.partId)).toEqual(['in-thread']);
    await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1' });
    expect(current.map((send) => send.partId)).toEqual(['main']);
  });

  it('after Retry, the rest of the batch keeps Send remaining, and it waits until the retried part is sent', async () => {
    const original = waBatch('original', 100, [
      op('text', 0, 'failed-before-dispatch'),
      op('file', 1, 'prepared', { kind: 'file' }),
    ]);
    const successor = (state: WhatsappOperation['state']) =>
      waBatch('successor', 150, [
        op('text-2', 0, state, { lineage: { rootOperationId: 'text', parentOperationId: 'text', attemptOrdinal: 1 } }),
      ]);
    whatsappBatches.mockResolvedValue({ rows: [successor('sending'), original], nextCursor: null });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    // The replaced part never left Brief: its successor replaces it. The file shows with the batch's controls.
    expect(current.map((send) => [send.partId, send.state, send.superseded, send.remaining])).toEqual([
      ['file', 'waiting', false, 'after-check'],
      ['text-2', 'sending', false, 'none'],
    ]);
    whatsappBatches.mockResolvedValue({ rows: [successor('sent'), original], nextCursor: null });
    await act(async () => {
      for (const callback of listeners.whatsapp ?? []) callback({ accountId: 'wa' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current.map((send) => [send.partId, send.remaining])).toEqual([
      ['file', 'ready'],
      ['text-2', 'none'],
    ]);
  });

  it('after Send again, Send remaining stays under the last part that was not replaced', async () => {
    const original = waBatch('original', 100, [
      op('text', 0, 'sent'),
      op('file', 1, 'uncertain', { kind: 'file' }),
      op('file-2', 2, 'prepared', { kind: 'file' }),
    ]);
    const successor = waBatch('successor', 150, [
      op('file-again', 0, 'sent', {
        kind: 'file',
        lineage: { rootOperationId: 'file', parentOperationId: 'file', attemptOrdinal: 1 },
      }),
    ]);
    whatsappBatches.mockResolvedValue({ rows: [successor, original], nextCursor: null });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.state, send.superseded, send.remaining])).toEqual([
      ['text', 'sent', false, 'ready'],
      // An uncertain part that was sent again stays visible: it may have arrived.
      ['file', 'uncertain', true, 'none'],
      ['file-again', 'sent', false, 'none'],
    ]);
  });

  it('a Messages part replaced by Retry leaves the conversation and the rest stays resumable', async () => {
    const part = {
      id: 'p1',
      batchId: 'm1',
      index: 0,
      kind: 'text' as const,
      state: 'failed-before-dispatch' as const,
      predecessorId: null,
      nativeGuid: null,
      nativeRowId: null,
      errorCode: 'imessage-send-preflight-failed',
      file: null,
      createdAt: 50,
      updatedAt: 50,
    };
    imessageBatches.mockResolvedValue({
      items: [
        {
          id: 'm1',
          accountId: 'im',
          draftId: 'draft',
          revision: 3,
          service: 'imessage',
          target: { kind: 'conversation', guid: 'chat', rowId: 1 },
          body: 'Hi',
          files: [],
          createdAt: 50,
          parts: [
            part,
            { ...part, id: 'p2', index: 1, kind: 'file', state: 'prepared', errorCode: null },
            { ...part, id: 'p1-again', predecessorId: 'p1', state: 'uncertain', errorCode: null, createdAt: 60 },
          ],
        } satisfies ImessageBatch,
      ],
      nextCursor: null,
    });
    await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'chat' });
    expect(current.map((send) => [send.partId, send.state, send.remaining])).toEqual([
      ['p1-again', 'uncertain', 'ready'],
    ]);
  });

  it('a Messages send to a new direct recipient shows in the conversation that main matched to it', async () => {
    imessageBatches.mockResolvedValue({
      items: [
        {
          id: 'direct',
          accountId: 'im',
          draftId: 'draft',
          revision: 1,
          service: 'sms',
          target: { kind: 'direct', address: '+14155550100' },
          body: 'Hi',
          files: [],
          createdAt: 5,
          parts: [
            {
              id: 'direct-text',
              batchId: 'direct',
              index: 0,
              kind: 'text',
              state: 'uncertain',
              predecessorId: null,
              nativeGuid: null,
              nativeRowId: null,
              errorCode: null,
              file: null,
              createdAt: 5,
              updatedAt: 5,
            },
          ],
        } satisfies ImessageBatch,
      ],
      nextCursor: null,
    });
    await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'SMS;-;+14155550100' });
    expect(current.map((send) => [send.partId, send.state, send.service])).toEqual([
      ['direct-text', 'uncertain', 'SMS'],
    ]);
  });

  it('a draft reads the parts of its own sends, with group creation and its result', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [
        {
          ...waBatch('group', 100, [
            op('create', 0, 'uncertain', { kind: 'create-group', userSelectedGroupJid: null, groupResult: null }),
          ]),
          targetJid: null,
        },
        { ...waBatch('other', 90, [op('other-text', 0, 'uncertain')]), draftId: 'other-draft' },
      ],
      nextCursor: null,
    });
    await mountDraft({ source: 'whatsapp', accountId: 'wa', draftId: 'draft' });
    expect(whatsappBatches).toHaveBeenCalledWith({ accountId: 'wa', draftId: 'draft', limit: 50 });
    expect(current.map((send) => [send.partId, send.kind, send.state])).toEqual([
      ['create', 'create-group', 'uncertain'],
    ]);
    expect(current[0]?.group).toEqual({ result: null, userSelectedGroupJid: null });
  });

  it('a dismissed part leaves the conversation and the draft', async () => {
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    // Nothing to show asks nothing about dismissals.
    expect(dismissedChatSends).not.toHaveBeenCalled();
    whatsappBatches.mockResolvedValue({
      rows: [waBatch('b', 100, [op('t1', 0, 'sent'), op('t2', 1, 'uncertain')])],
      nextCursor: null,
    });
    dismissedChatSends.mockResolvedValue([{ operationId: 't2', reason: 'user' }]);
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: 'other@s.whatsapp.net' });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(dismissedChatSends).toHaveBeenLastCalledWith({ source: 'whatsapp', operationIds: ['t1', 't2'] });
    expect(current.map((send) => [send.partId, send.state, send.batchUnsent])).toEqual([['t1', 'sent', false]]);
    await mountDraft({ source: 'whatsapp', accountId: 'wa', draftId: 'draft' });
    expect(current.map((send) => send.partId)).toEqual(['t1']);
  });

  it('marks the parts of a batch that still has unsent parts', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [
        waBatch('held', 100, [op('text', 0, 'uncertain'), op('file', 1, 'waiting', { kind: 'file' })]),
        waBatch('done', 200, [op('d-text', 0, 'uncertain'), op('d-file', 1, 'cancelled', { kind: 'file' })]),
      ],
      nextCursor: null,
    });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.remaining, send.batchUnsent])).toEqual([
      ['text', 'after-check', true],
      ['d-text', 'none', false],
    ]);
  });

  it("a part dismissed earlier that carries its batch's remaining work stays shown, so the controls stay reachable", async () => {
    whatsappBatches.mockResolvedValue({
      rows: [waBatch('b', 100, [op('t1', 0, 'uncertain'), op('f', 1, 'prepared', { kind: 'file' })])],
      nextCursor: null,
    });
    dismissedChatSends.mockResolvedValue([{ operationId: 't1', reason: 'user' }]);
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => [send.partId, send.remaining])).toEqual([['t1', 'after-check']]);
  });

  it('a send from before the update stays hidden, even with remaining work', async () => {
    whatsappBatches.mockResolvedValue({
      rows: [waBatch('old', 100, [op('t1', 0, 'uncertain'), op('f', 1, 'prepared', { kind: 'file' })])],
      nextCursor: null,
    });
    dismissedChatSends.mockResolvedValue([{ operationId: 't1', reason: 'upgrade' }]);
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current).toEqual([]);
  });

  it('reads again after a part is dismissed', async () => {
    whatsappBatches.mockResolvedValue({ rows: [waBatch('b', 100, [op('t1', 0, 'uncertain')])], nextCursor: null });
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current.map((send) => send.partId)).toEqual(['t1']);
    const dismissChatSend = vi.fn(async () => undefined);
    setBriefForTests({
      whatsappBatches,
      dismissedChatSends,
      chatDraft,
      dismissChatSend,
      onWhatsappSendChanged: listen('whatsapp'),
    });
    dismissedChatSends.mockResolvedValue([{ operationId: 't1', reason: 'user' }]);
    await act(async () => dismissConversationSend(current[0]!));
    for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
    expect(dismissChatSend).toHaveBeenCalledWith({ source: 'whatsapp', operationId: 't1' });
    expect(current).toEqual([]);
  });

  describe('a part that blocks its live draft never hides (I1)', () => {
    const draft = (source: string, revision: number) => ({ id: 'draft', source, revision });
    const slackAttempt = (state: SlackSendAttempt['state'], draftRevision: number): SlackSendAttempt => ({
      id: 'a1',
      accountId: 'sl',
      generation: 1,
      teamId: 'T',
      selfId: 'U',
      draftId: 'draft',
      draftRevision,
      predecessorId: null,
      nativeConversationId: 'C1',
      parentId: null,
      body: 'Hi',
      composition: null,
      payload: '{}',
      payloadDigest: 'd',
      clientMessageId: 'c',
      state,
      error: state === 'rejected' ? 'slack-send-rejected' : null,
      retryAfter: null,
      receipt: null,
      published: false,
      createdAt: 10,
      updatedAt: 10,
    });
    const imBatch = (state: ImessageBatch['parts'][number]['state'], revision: number): ImessageBatch => ({
      id: 'm1',
      accountId: 'im',
      draftId: 'draft',
      revision,
      service: 'imessage',
      target: { kind: 'conversation', guid: 'chat', rowId: 1 },
      body: 'Hi',
      files: [],
      createdAt: 50,
      parts: [
        {
          id: 'p1',
          batchId: 'm1',
          index: 0,
          kind: 'text',
          state,
          predecessorId: null,
          nativeGuid: null,
          nativeRowId: null,
          errorCode: state === 'failed-before-dispatch' ? 'imessage-send-preflight-failed' : null,
          file: null,
          createdAt: 50,
          updatedAt: 50,
        },
      ],
    });

    it('Slack: a dismissed uncertain attempt shows while its draft exists, at any revision, then hides', async () => {
      // Main refuses every new send from a draft with an uncertain attempt, whatever its revision.
      slackSendAttempts.mockResolvedValue({ items: [slackAttempt('uncertain', 1)], nextCursor: null });
      dismissedChatSends.mockResolvedValue([{ operationId: 'a1', reason: 'user' }]);
      chatDraft.mockResolvedValue(draft('slack', 5));
      await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1' });
      expect(chatDraft).toHaveBeenCalledWith('draft');
      expect(current.map((send) => [send.partId, send.state, send.blocksDraft])).toEqual([['a1', 'uncertain', true]]);
      chatDraft.mockResolvedValue(null);
      await act(async () => {
        for (const callback of listeners.slack ?? []) callback({ accountId: 'sl' });
        for (let i = 0; i < 4; i++) await Promise.resolve();
      });
      expect(current).toEqual([]);
    });

    it("Slack: a rejected attempt from before the update shows while it is on its draft's current revision", async () => {
      slackSendAttempts.mockResolvedValue({ items: [slackAttempt('rejected', 3)], nextCursor: null });
      dismissedChatSends.mockResolvedValue([{ operationId: 'a1', reason: 'upgrade' }]);
      chatDraft.mockResolvedValue(draft('slack', 3));
      await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1' });
      expect(current.map((send) => [send.partId, send.state, send.blocksDraft])).toEqual([['a1', 'not-sent', true]]);
      // An edited draft sends as a new revision: the old rejection no longer blocks it.
      chatDraft.mockResolvedValue(draft('slack', 4));
      await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C2' });
      await mount({ source: 'slack', accountId: 'sl', nativeConversationId: 'C1' });
      expect(current).toEqual([]);
    });

    it("WhatsApp: an upgrade row is ignored for an uncertain part on its draft's current revision", async () => {
      whatsappBatches.mockResolvedValue({ rows: [waBatch('old', 100, [op('t1', 0, 'uncertain')])], nextCursor: null });
      dismissedChatSends.mockResolvedValue([{ operationId: 't1', reason: 'upgrade' }]);
      chatDraft.mockResolvedValue(draft('whatsapp', 2));
      await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
      expect(current.map((send) => [send.partId, send.blocksDraft])).toEqual([['t1', true]]);
      // An edit gives a new revision, which Send no longer refuses: hiding applies again.
      chatDraft.mockResolvedValue(draft('whatsapp', 3));
      await mountDraft({ source: 'whatsapp', accountId: 'wa', draftId: 'draft' });
      expect(current).toEqual([]);
    });

    it('Messages: a dismissed uncertain or not sent part shows while it blocks its draft', async () => {
      imessageBatches.mockResolvedValue({ items: [imBatch('uncertain', 4)], nextCursor: null });
      dismissedChatSends.mockResolvedValue([{ operationId: 'p1', reason: 'user' }]);
      chatDraft.mockResolvedValue(draft('imessage', 4));
      await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'chat' });
      expect(current.map((send) => [send.partId, send.state, send.blocksDraft])).toEqual([['p1', 'uncertain', true]]);
      imessageBatches.mockResolvedValue({ items: [imBatch('failed-before-dispatch', 4)], nextCursor: null });
      await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'other' });
      await mount({ source: 'imessage', accountId: 'im', nativeConversationId: 'chat' });
      expect(current.map((send) => [send.partId, send.state, send.blocksDraft])).toEqual([['p1', 'not-sent', true]]);
    });

    it('a part that is sent, or a draft read that fails, behaves safely', async () => {
      whatsappBatches.mockResolvedValue({
        rows: [waBatch('b', 100, [op('t1', 0, 'sent'), op('t2', 1, 'uncertain')])],
        nextCursor: null,
      });
      dismissedChatSends.mockResolvedValue([{ operationId: 't2', reason: 'user' }]);
      // Brief cannot tell whether the draft is blocked: the part stays reachable and offers no Dismiss.
      chatDraft.mockRejectedValue(new Error('read failed'));
      await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
      expect(current.map((send) => [send.partId, send.blocksDraft])).toEqual([
        ['t1', false],
        ['t2', true],
      ]);
    });
  });

  it('reads again when the send store of its account changes', async () => {
    await mount({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    expect(current).toEqual([]);
    whatsappBatches.mockResolvedValue({ rows: [waBatch('new', 100, [op('t', 0, 'sending')])], nextCursor: null });
    await act(async () => {
      for (const callback of listeners.whatsapp ?? []) callback({ accountId: 'other' });
      await Promise.resolve();
    });
    expect(current).toEqual([]);
    await act(async () => {
      for (const callback of listeners.whatsapp ?? []) callback({ accountId: 'wa' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(current.map((send) => send.state)).toEqual(['sending']);
  });
});

describe('placeConversationSends', () => {
  const send = (
    partId: string,
    state: ConversationSend['state'],
    nativeMessageId: string | null,
  ): ConversationSend => ({
    partId,
    source: 'whatsapp',
    dispatchedAt: 1,
    nativeMessageId,
    state,
    service: null,
    batchId: 'batch',
    revision: 1,
    accountId: 'wa',
    draftId: 'draft',
    kind: 'text',
    text: null,
    filename: null,
    errorCode: null,
    superseded: false,
    remaining: 'none',
    batchUnsent: false,
    syncPending: false,
    blocksDraft: false,
  });

  it('a sent part with a matching imported record attaches to the record', () => {
    const sent = send('p1', 'sent', 'native-1');
    const placed = placeConversationSends([sent], [{ id: 'record-1', nativeId: 'native-1' }]);
    expect(placed.pending).toEqual([]);
    expect(placed.attached.get('record-1')).toBe(sent);
  });

  it('an uncertain part stays even when an imported message has the same text', () => {
    // An uncertain part has no confirmed identity. Even a stored id never matches it, and text never matches.
    const uncertain = send('p2', 'uncertain', 'native-2');
    const placed = placeConversationSends(
      [uncertain],
      [
        { id: 'record-2', nativeId: 'native-2' },
        { id: 'record-3', nativeId: 'other' },
      ],
    );
    expect(placed.pending).toEqual([uncertain]);
    expect(placed.attached.size).toBe(0);
  });

  it('a sent part without an imported record stays pending', () => {
    const sent = send('p3', 'sent', 'native-3');
    expect(placeConversationSends([sent], [{ id: 'record-4', nativeId: 'native-4' }]).pending).toEqual([sent]);
  });
});
