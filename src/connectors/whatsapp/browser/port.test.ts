import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fileNodeId } from '../../../shared/node/fileNodeId';
import type { Page } from '../../../shared/node/browser-session/attach';
import type { BriefSendRequest } from '../send-protocol';
import type { WhatsappMessageRaw } from './shapes';
import { createWhatsappBrowserPort, type WhatsappBrowserPortOptions, type WhatsappDispatchEvidence } from './port';

const own = '15550001234@s.whatsapp.net';
const peer = '15550002222@s.whatsapp.net';
const chatJid = '15550002222@c.us';
const now = 1_797_300_000_000;
let n = 0;
let rows: WhatsappMessageRaw[];
let calls: Array<{ kind: string; args: unknown[] }>;
let account: string;
let wa: {
  run<T>(operation: string, work: () => Promise<T>): Promise<T>;
  ensureApp(): Promise<void>;
  readChatList(): Promise<Array<{ jid: string; pageJid: string; name: string; kind: 'dm'; mark: string }>>;
  readLidPhones(): Promise<Map<string, string>>;
  openChat(jid: string, name: string): Promise<void>;
  readOpenChat(jid: string): Promise<{ rows: WhatsappMessageRaw[]; start: boolean }>;
};

vi.mock('./client', () => ({ createWhatsappPage: () => wa }));

function raw(
  id: string,
  text: string,
  quoted: string | null = null,
  media: WhatsappMessageRaw['media'] = null,
): WhatsappMessageRaw {
  return {
    dataId: `true_${chatJid}_${id}`,
    ts: Math.floor(now / 1000),
    pre: null,
    text,
    evidence: 'field',
    deleted: false,
    edited: false,
    editTime: null,
    forwarded: false,
    skipped: false,
    pending: false,
    quoted,
    reactions: [],
    media,
  };
}

function request(over: Partial<BriefSendRequest> = {}): BriefSendRequest {
  n++;
  const made: BriefSendRequest = {
    protocolVersion: 1,
    operationId: `op-${n}`,
    authorizationId: `auth-${n}`,
    accountJid: own,
    storeBinding: 'binding',
    kind: 'text',
    targetJid: peer,
    text: 'Ready',
    ...over,
  };
  if (over.kind === 'reaction') delete made.text;
  return made;
}

function port(over: Partial<WhatsappBrowserPortOptions> = {}) {
  const page = { evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg) } as unknown as Page;
  return createWhatsappBrowserPort(page, {
    origins: {} as WhatsappBrowserPortOptions['origins'],
    pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
    signal: new AbortController().signal,
    ownJid: own,
    now: () => now,
    confirmTimeoutMs: 10,
    ...over,
  });
}

beforeEach(() => {
  rows = [];
  calls = [];
  account = '15550001234';
  wa = {
    run: async (_operation, work) => work(),
    ensureApp: async () => undefined,
    readChatList: async () => [{ jid: peer, pageJid: chatJid, name: 'Peer', kind: 'dm', mark: '' }],
    readLidPhones: async () => new Map(),
    openChat: async () => undefined,
    readOpenChat: async () => ({ rows, start: true }),
  };
  const wpp = {
    conn: { getMyUserWid: () => ({ user: account }) },
    chat: {
      get: (jid: string) => ({ id: { _serialized: jid } }),
      generateMessageID: async () => ({ _serialized: `true_${chatJid}_NEW1` }),
      getMessageById: async (key: string) =>
        rows.some((r) => r.dataId === key) ? { id: { _serialized: key }, type: 'chat' } : null,
      sendTextMessage: async (...args: unknown[]) => {
        calls.push({ kind: 'text', args });
        rows.push(
          raw('NEW1', args[1] as string, (args[2] as { quotedMsg?: string }).quotedMsg?.split('_').at(-1) ?? null),
        );
        return { id: `true_${chatJid}_NEW1`, ack: 1 };
      },
      sendFileMessage: async (...args: unknown[]) => {
        calls.push({ kind: 'file', args });
        const opts = args[2] as { caption: string; type: 'document' };
        rows.push(
          raw('NEW1', opts.caption, null, {
            type: opts.type,
            filename: 'report.pdf',
            mime: 'application/pdf',
            size: 3,
          }),
        );
        return { id: `true_${chatJid}_NEW1`, ack: 1 };
      },
      sendReactionToMessage: async (...args: unknown[]) => {
        calls.push({ kind: 'reaction', args });
        const row = rows.find((r) => r.dataId === args[0]);
        if (row) row.reactions = args[1] ? [{ from: 'me', emoji: args[1] as string }] : [];
        return { sendMsgResult: 'ok' };
      },
    },
    contact: { queryExists: async (jid: string) => ({ wid: { _serialized: jid } }) },
  };
  Object.assign(globalThis, { WPP: wpp });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'WPP');
});

it('sends once with an exact target, disabled read effects, and durable evidence', async () => {
  const evidence: WhatsappDispatchEvidence[] = [];
  const result = await port({ recordDispatch: (_, value) => evidence.push(value) }).executeOperation(request());
  expect(result).toMatchObject({ state: 'acknowledged', nativeId: 'NEW1' });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    kind: 'text',
    args: [chatJid, 'Ready', { markIsRead: false, detectMentioned: false, waitForAck: true }],
  });
  expect(evidence).toMatchObject([{ chatJid: peer, before: [], dispatchedAt: now }]);
});

it('refuses a changed live account before any dispatch', async () => {
  account = '15550009999';
  expect(await port().executeOperation(request())).toMatchObject({
    state: 'failed-before-dispatch',
    reason: 'account-mismatch',
  });
  expect(calls).toEqual([]);
});

it('sends a quote by its full verified key', async () => {
  rows.push(raw('OLD1', 'Earlier'));
  const result = await port().executeOperation(
    request({ quote: { messageId: 'OLD1', senderJid: own, chatJid: peer } }),
  );
  expect(result).toMatchObject({ state: 'acknowledged' });
  expect((calls[0]!.args[2] as { quotedMsg: string }).quotedMsg).toBe(`true_${chatJid}_OLD1`);
});

it('never retries a rejected dispatch and leaves it uncertain', async () => {
  (globalThis as unknown as { WPP: { chat: { sendTextMessage: () => Promise<never> } } }).WPP.chat.sendTextMessage =
    async () => {
      calls.push({ kind: 'text', args: [] });
      throw new Error('lost');
    };
  expect(await port().executeOperation(request())).toMatchObject({ state: 'uncertain' });
  expect(calls).toHaveLength(1);
});

it('adds and removes the own reaction on the exact message', async () => {
  rows.push(raw('OLD1', 'Earlier'));
  const p = port();
  const reaction = (emoji: string) =>
    request({ kind: 'reaction', reaction: { messageId: 'OLD1', senderJid: null, emoji } });
  expect(await p.executeOperation(reaction('👍'))).toMatchObject({
    state: 'acknowledged',
    envelope: { present: true },
  });
  expect(p.held.reactions(peer)).toMatchObject([{ emoji: '👍', from_me: 1 }]);
  expect(await p.executeOperation(reaction(''))).toMatchObject({ state: 'acknowledged', envelope: { present: false } });
  expect(calls.map((c) => c.kind)).toEqual(['reaction', 'reaction']);
});

it('rejects a changed staged file and group creation before dispatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wa-port-'));
  try {
    const path = join(dir, 'report.pdf');
    writeFileSync(path, 'abc');
    const node = statSync(path, { bigint: true });
    const file = {
      path,
      sha256: createHash('sha256').update('abc').digest('hex'),
      size: 3,
      name: 'report.pdf',
      mime: 'application/pdf',
      presentation: 'document' as const,
      expectedDevice: fileNodeId(node.dev),
      expectedInode: fileNodeId(node.ino),
    };
    writeFileSync(path, 'changed');
    expect(await port().executeOperation(request({ kind: 'file', file }))).toMatchObject({
      state: 'failed-before-dispatch',
      reason: 'file-changed',
    });
    expect(
      await port().executeOperation(request({ kind: 'create-group', group: { name: 'Group', members: [peer] } })),
    ).toMatchObject({ state: 'failed-before-dispatch', reason: 'group-creation-unavailable' });
    expect(calls).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('verifies a new number with WA-JS and sends without a chat list row', async () => {
  wa.readChatList = async () => [];
  const wpp = (
    globalThis as unknown as {
      WPP: { chat: { get: (jid: string) => unknown }; contact: { queryExists: (jid: string) => Promise<unknown> } };
    }
  ).WPP;
  wpp.chat.get = () => undefined;
  const checked = await port().verifyRecipients({
    protocolVersion: 1,
    accountJid: own,
    storeBinding: 'binding',
    phone: '15550002222',
  });
  expect(checked).toMatchObject({ verified: true, targetJid: peer });
  expect(await port().executeOperation(request())).toMatchObject({ state: 'acknowledged' });
  expect(calls).toHaveLength(1);
});

it('refuses a number that WA-JS resolves to a different recipient', async () => {
  wa.readChatList = async () => [];
  const wpp = (globalThis as unknown as { WPP: { contact: { queryExists: (jid: string) => Promise<unknown> } } }).WPP;
  wpp.contact.queryExists = async () => ({ wid: { _serialized: '15550009999@c.us' } });
  expect(await port().executeOperation(request())).toMatchObject({
    state: 'failed-before-dispatch',
    reason: 'target-unavailable',
  });
  expect(calls).toEqual([]);
});

it('sends a verified staged file with its caption once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wa-port-'));
  try {
    const path = join(dir, 'report.pdf');
    writeFileSync(path, 'abc');
    const node = statSync(path, { bigint: true });
    const file = {
      path,
      sha256: createHash('sha256').update('abc').digest('hex'),
      size: 3,
      name: 'report.pdf',
      mime: 'application/pdf',
      presentation: 'document' as const,
      expectedDevice: fileNodeId(node.dev),
      expectedInode: fileNodeId(node.ino),
    };
    expect(await port().executeOperation(request({ kind: 'file', text: 'Report', file }))).toMatchObject({
      state: 'acknowledged',
      nativeId: 'NEW1',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      kind: 'file',
      args: [chatJid, expect.anything(), { type: 'document', caption: 'Report', markIsRead: false }],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('refuses a staged file whose bytes changed at the same inode and size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wa-port-'));
  try {
    const path = join(dir, 'report.pdf');
    writeFileSync(path, 'abc');
    const node = statSync(path, { bigint: true });
    const file = {
      path,
      sha256: createHash('sha256').update('abc').digest('hex'),
      size: 3,
      name: 'report.pdf',
      mime: 'application/pdf',
      presentation: 'document' as const,
      expectedDevice: fileNodeId(node.dev),
      expectedInode: fileNodeId(node.ino),
    };
    writeFileSync(path, 'xyz');
    expect(await port().executeOperation(request({ kind: 'file', file }))).toMatchObject({
      state: 'failed-before-dispatch',
      reason: 'file-changed',
    });
    expect(calls).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('refuses a quote whose claimed sender differs from the stored message', async () => {
  rows.push(raw('OLD1', 'Earlier'));
  expect(
    await port().executeOperation(request({ quote: { messageId: 'OLD1', senderJid: peer, chatJid: peer } })),
  ).toMatchObject({ state: 'failed-before-dispatch', reason: 'target-unavailable' });
  expect(calls).toEqual([]);
});

it('does not confirm a different own message when WA-JS returns another id', async () => {
  const wpp = (
    globalThis as unknown as { WPP: { chat: { sendTextMessage: () => Promise<{ id: string; ack: number }> } } }
  ).WPP;
  wpp.chat.sendTextMessage = async () => {
    calls.push({ kind: 'text', args: [] });
    rows.push(raw('NEW1', 'Ready'));
    return { id: `true_${chatJid}_OTHER`, ack: 1 };
  };
  expect(await port().executeOperation(request())).toMatchObject({ state: 'uncertain', reason: 'not-confirmed' });
  expect(calls).toHaveLength(1);
});

it('reconciles a sent text only with the journal evidence and an exact new message', async () => {
  rows.push(raw('OLD1', 'Ready'));
  const evidence: WhatsappDispatchEvidence = { chatJid: peer, before: ['OLD1'], dispatchedAt: now };
  const sent = request();
  const p = port({ requestFor: () => sent, dispatchFor: () => evidence });
  const lookup = {
    protocolVersion: 1 as const,
    operationId: sent.operationId,
    accountJid: own,
    storeBinding: 'binding',
  };
  expect(await p.operationStatus(lookup)).toMatchObject({ state: 'uncertain' });
  rows.push(raw('NEW1', 'Ready'));
  expect(await p.operationStatus(lookup)).toMatchObject({ state: 'acknowledged', nativeId: 'NEW1' });
  expect(calls).toEqual([]);
});
it('refuses an identical message that does not have the journaled provider key', async () => {
  const sent = request();
  rows.push(raw('COPY', 'Ready'));
  const p = port({
    requestFor: () => sent,
    dispatchFor: () => ({ chatJid: peer, before: [], dispatchedAt: now, providerKey: 'true_' + chatJid + '_NEW1' }),
  });
  expect(
    await p.operationStatus({
      protocolVersion: 1,
      operationId: sent.operationId,
      accountJid: own,
      storeBinding: 'binding',
    }),
  ).toMatchObject({ state: 'uncertain' });
});

it('keeps the selected display label and mentions only the explicitly authorized identity', async () => {
  const text = '@Ana please ask @someone';
  const result = await port().executeOperation(request({ text, mentions: [peer] }));
  expect(result.state).toBe('acknowledged');
  expect(calls).toMatchObject([
    { kind: 'text', args: [chatJid, text, { mentionedList: [chatJid], detectMentioned: false }] },
  ]);
});
