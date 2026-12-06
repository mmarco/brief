import { fileNodeId } from '../../shared/node/fileNodeId';
import { wacliFixtureOptions } from '../../../tests/fixtures/helper-spawn';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { WacliClient, type WacliSpawnFn } from './wacli-client.js';
import {
  buildBriefReactionRequest,
  canonicalBriefRequest,
  digestBriefRequest,
  digestLegacyBriefFileRequest,
  parseBriefResult,
  type BriefSendRequest,
  type LegacyBriefFileRequest,
} from './send-protocol.js';

const textRequest = {
  protocolVersion: 1 as const,
  operationId: 'op-1',
  authorizationId: 'auth-1',
  accountJid: '14155550001@s.whatsapp.net',
  storeBinding: 'store-epoch-1',
  kind: 'text' as const,
  targetJid: '14155550002@s.whatsapp.net',
  text: 'Hello \u2028 world \u2029',
};

describe('Brief helper request protocol', () => {
  it('binds safe accepted file identity in the Go canonical digest and rejects unsafe values', () => {
    const request: BriefSendRequest = {
      protocolVersion: 1,
      operationId: 'file-identity',
      authorizationId: textRequest.authorizationId,
      accountJid: textRequest.accountJid,
      storeBinding: textRequest.storeBinding,
      kind: 'file',
      targetJid: textRequest.targetJid,
      file: {
        path: '/tmp/owned.txt',
        sha256: 'a'.repeat(64),
        size: 4,
        name: 'owned.txt',
        mime: 'text/plain',
        presentation: 'document',
        expectedDevice: 42,
        expectedInode: 84,
      },
    };
    expect(canonicalBriefRequest(request)).toBe(
      '{"protocolVersion":1,"operationId":"file-identity","accountJid":"14155550001@s.whatsapp.net","storeBinding":"store-epoch-1","kind":"file","targetJid":"14155550002@s.whatsapp.net","file":{"path":"/tmp/owned.txt","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","size":4,"name":"owned.txt","mime":"text/plain","presentation":"document","expectedDevice":42,"expectedInode":84}}',
    );
    expect(digestBriefRequest(request)).toBe('e981aea669487bd229bcdcd12fcb13e5c69d10859a177684ea31028ae42189bb');
    for (const [expectedDevice, expectedInode] of [
      [undefined, undefined],
      [undefined, 84],
      [42, undefined],
      [1.5, 84],
      [-1, 84],
      [42, 0],
      [Number.MAX_SAFE_INTEGER + 1, 84],
    ]) {
      expect(() =>
        digestBriefRequest({
          ...request,
          file: { ...request.file!, expectedDevice: expectedDevice as number, expectedInode: expectedInode as number },
        }),
      ).toThrow();
    }
  });

  it('matches Go canonical bytes and digest for Unicode, HTML and omitted fields', () => {
    expect(canonicalBriefRequest(textRequest)).toBe(
      '{"protocolVersion":1,"operationId":"op-1","accountJid":"14155550001@s.whatsapp.net","storeBinding":"store-epoch-1","kind":"text","targetJid":"14155550002@s.whatsapp.net","text":"Hello \\u2028 world \\u2029"}',
    );
    expect(digestBriefRequest(textRequest)).toBe('b77111e8ba387e5def998d4c20db16ca1efd130bf8d8f63833152f6ed5a7ce08');
    expect(digestBriefRequest({ ...textRequest, authorizationId: 'another-grant' })).toBe(
      digestBriefRequest(textRequest),
    );
    expect(digestBriefRequest({ ...textRequest, text: 'A\n<&>' })).toBe(
      'f338fc482e941d5fe92f83fca8b388f05ba7c3ae8ff09388af9ffc262f5f3451',
    );
  });

  it('rejects a mismatched operation ID or digest before exposing the private envelope', () => {
    const digest = digestBriefRequest(textRequest);
    const valid = {
      operationId: 'op-1',
      state: 'acknowledged',
      requestDigest: digest,
      nativeId: 'native-1',
      envelope: { mediaKey: 'secret' },
    };
    expect(parseBriefResult(valid, textRequest)).toMatchObject(valid);
    expect(() => parseBriefResult({ ...valid, operationId: 'other' }, textRequest)).toThrow();
    expect(() => parseBriefResult({ ...valid, requestDigest: '0'.repeat(64) }, textRequest)).toThrow();
    expect(
      parseBriefResult({ operationId: 'op-1', state: 'uploading', requestDigest: digest }, textRequest).state,
    ).toBe('uploading');
  });
});

// add-emoji-reactions-and-picker D4: the kind `reaction` of the wacli fork brief-v0.19.0.6. The expected bytes and
// digests are the fork's Go test vectors (TestReactionCanonicalFormAndDigestVectors), so the two languages agree.
describe('the reaction kind', () => {
  const base = {
    protocolVersion: 1 as const,
    accountJid: '14155550001@s.whatsapp.net',
    storeBinding: 'store-epoch-1',
  };
  const groupAdd = {
    ...base,
    operationId: 'op-react-1',
    authorizationId: 'auth-react-1',
    targetJid: '120363000000000001@g.us',
    reaction: { messageId: '3EB0C0FFEE', senderJid: '14155550002@s.whatsapp.net', emoji: '👍' },
  };
  const directRemove = {
    ...base,
    operationId: 'op-react-2',
    authorizationId: 'auth-react-2',
    targetJid: '14155550002@s.whatsapp.net',
    reaction: { messageId: '3EB0C0FFEE', senderJid: null, emoji: '' },
  };

  it('matches the Go canonical bytes and digest of a group add and a direct removal', () => {
    const add = buildBriefReactionRequest(groupAdd);
    expect(canonicalBriefRequest(add)).toBe(
      '{"protocolVersion":1,"operationId":"op-react-1","accountJid":"14155550001@s.whatsapp.net","storeBinding":"store-epoch-1","kind":"reaction","targetJid":"120363000000000001@g.us","reaction":{"messageId":"3EB0C0FFEE","senderJid":"14155550002@s.whatsapp.net","emoji":"👍"}}',
    );
    expect(add.requestDigest).toBe('04ecf1a9c45b4edef92fe5b748e07e2919e050dcafe3d25fe822bb3a3db8de70');
    expect(add).toMatchObject({ kind: 'reaction', authorizationId: 'auth-react-1' });

    // A removal keeps the null sender and the empty emoji in the digest.
    const remove = buildBriefReactionRequest(directRemove);
    expect(canonicalBriefRequest(remove)).toBe(
      '{"protocolVersion":1,"operationId":"op-react-2","accountJid":"14155550001@s.whatsapp.net","storeBinding":"store-epoch-1","kind":"reaction","targetJid":"14155550002@s.whatsapp.net","reaction":{"messageId":"3EB0C0FFEE","senderJid":null,"emoji":""}}',
    );
    expect(remove.requestDigest).toBe('5153123f3dfbe4d0fae7e7cc41747063aa45f89869748b1db32e8a8d70eb3fe0');
    expect(digestBriefRequest(remove)).toBe(remove.requestDigest);
  });

  it('refuses a reaction request that carries text, mentions, a quote, a file or a group', () => {
    const extras: Array<Record<string, unknown>> = [
      { text: 'hello' },
      { mentions: ['14155550003@s.whatsapp.net'] },
      { quote: { messageId: 'x', senderJid: '14155550002@s.whatsapp.net', chatJid: groupAdd.targetJid } },
      {
        file: {
          path: '/tmp/owned.txt',
          sha256: 'a'.repeat(64),
          size: 4,
          name: 'owned.txt',
          mime: 'text/plain',
          presentation: 'document',
          expectedDevice: 42,
          expectedInode: 84,
        },
      },
      { group: { name: 'Family', members: ['14155550002@s.whatsapp.net'] } },
    ];
    for (const extra of extras) {
      expect(
        () => buildBriefReactionRequest({ ...groupAdd, ...extra } as typeof groupAdd),
        Object.keys(extra)[0],
      ).toThrow('whatsapp-reaction-request-invalid');
      expect(() =>
        digestBriefRequest({ ...buildBriefReactionRequest(groupAdd), ...extra } as BriefSendRequest),
      ).toThrow('whatsapp-reaction-request-invalid');
    }
    // A reaction object outside the reaction kind is refused too.
    expect(() => digestBriefRequest({ ...textRequest, reaction: groupAdd.reaction })).toThrow(
      'whatsapp-reaction-request-invalid',
    );
  });

  it('applies the sender rule of the chat and needs a message and a target', () => {
    expect(() =>
      buildBriefReactionRequest({ ...groupAdd, reaction: { ...groupAdd.reaction, senderJid: null } }),
    ).toThrow('whatsapp-reaction-request-invalid');
    expect(() =>
      buildBriefReactionRequest({
        ...directRemove,
        reaction: { ...directRemove.reaction, senderJid: '14155550002@s.whatsapp.net' },
      }),
    ).toThrow('whatsapp-reaction-request-invalid');
    expect(() => buildBriefReactionRequest({ ...groupAdd, reaction: { ...groupAdd.reaction, messageId: '' } })).toThrow(
      'whatsapp-reaction-request-invalid',
    );
    expect(() => buildBriefReactionRequest({ ...groupAdd, targetJid: '' })).toThrow(
      'whatsapp-reaction-request-invalid',
    );
  });

  // The helper's message rule (invalidName, 256 bytes): such a request fails in Brief, before the claim.
  it('refuses a message ID the helper refuses: over 256 bytes, a slash, a backslash or a control character', () => {
    const withId = (messageId: string) => () =>
      buildBriefReactionRequest({ ...directRemove, reaction: { ...directRemove.reaction, messageId } });
    expect(withId('a'.repeat(256))).not.toThrow();
    // 129 code units, 258 bytes.
    expect(withId('é'.repeat(129))).toThrow('whatsapp-reaction-request-invalid');
    for (const messageId of [
      '3EB0/C0FFEE',
      '3EB0\\C0FFEE',
      '3EB0\nC0FFEE',
      '3EB0\u0000',
      '3EB0\u007f',
      '3EB0\u0085',
      '\ud800',
      ' ',
    ])
      expect(withId(messageId), JSON.stringify(messageId)).toThrow('whatsapp-reaction-request-invalid');
  });
});

describe('the WhatsApp send fixture', () => {
  it('replays an old file receipt without opening the file and rejects a row lost before execute', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-legacy-replay-'));
    try {
      const binaryPath = resolve('seeds/wacli-fixture/wacli-stub.sh');
      const client = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath,
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0' },
      });
      await client.pair({});
      const request: LegacyBriefFileRequest = {
        protocolVersion: 1,
        operationId: 'old-file-op',
        authorizationId: 'old-auth',
        accountJid: '14155552699@s.whatsapp.net',
        storeBinding: 'store-epoch-1',
        kind: 'file',
        targetJid: '14155550002@s.whatsapp.net',
        file: {
          path: '/brief-fixture-absent/old.txt',
          sha256: 'a'.repeat(64),
          size: 4,
          name: 'old.txt',
          mime: 'text/plain',
          presentation: 'document',
        },
      };
      const digest = 'dd83c974369f51fe4ee28811d988884eb488dcda1246f21be5df630eb075a4cc';
      expect(digestLegacyBriefFileRequest(request)).toBe(digest);
      const db = new Database(join(store, 'wacli.db'));
      db.prepare('INSERT INTO brief_store_binding(singleton,account_jid,store_binding) VALUES(1,?,?)').run(
        request.accountJid,
        request.storeBinding,
      );
      db.prepare(
        'INSERT INTO brief_operations(operation_id,authorization_id,account_jid,store_binding,request_digest,kind,state,native_id,envelope) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(
        request.operationId,
        request.authorizationId,
        request.accountJid,
        request.storeBinding,
        digest,
        'file',
        'acknowledged',
        'old-native',
        JSON.stringify({ receipt: 'held' }),
      );
      db.close();
      expect(await client.executeOperation(request)).toMatchObject({
        state: 'acknowledged',
        nativeId: 'old-native',
        requestDigest: digest,
      });
      const before = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as {
        briefUploads?: number;
        briefSends?: number;
      };
      expect(before.briefUploads ?? 0).toBe(0);
      expect(before.briefSends ?? 0).toBe(0);
      const spawnFn: WacliSpawnFn = (file, args, options) => {
        if (args.includes('execute')) {
          const rows = new Database(join(store, 'wacli.db'));
          rows.prepare('DELETE FROM brief_operations WHERE operation_id=?').run(request.operationId);
          rows.close();
        }
        return (wacliFixtureOptions.spawnFn ?? spawn)(file, args, options);
      };
      const disappearing = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath,
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0' },
        spawnFn,
      });
      await expect(disappearing.executeOperation(request)).rejects.toBeDefined();
      await expect(client.executeOperation(request)).rejects.toBeDefined();
      const after = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as {
        briefUploads?: number;
        briefSends?: number;
      };
      expect(after.briefUploads ?? 0).toBe(0);
      expect(after.briefSends ?? 0).toBe(0);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('rejects a same-byte foreign inode before upload after accepting the original file identity', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-identity-'));
    try {
      const client = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0' },
      });
      await client.pair({});
      const filePath = join(store, 'owned.txt');
      writeFileSync(filePath, 'same bytes');
      const accepted = statSync(filePath, { bigint: true });
      const request: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'foreign-inode',
        authorizationId: 'foreign-inode-auth',
        accountJid: '14155552699@s.whatsapp.net',
        storeBinding: textRequest.storeBinding,
        kind: 'file',
        targetJid: textRequest.targetJid,
        file: {
          path: filePath,
          sha256: createHash('sha256').update('same bytes').digest('hex'),
          size: 10,
          name: 'owned.txt',
          mime: 'text/plain',
          presentation: 'document',
          expectedDevice: fileNodeId(accepted.dev),
          expectedInode: fileNodeId(accepted.ino),
        },
      };
      const foreign = join(store, 'foreign.txt');
      writeFileSync(foreign, 'same bytes');
      renameSync(foreign, filePath);
      await expect(client.executeOperation(request)).rejects.toBeDefined();
      const state = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as {
        briefUploads?: number;
        briefSends?: number;
      };
      expect(state.briefUploads ?? 0).toBe(0);
      expect(state.briefSends ?? 0).toBe(0);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('accepts reordered nested quote, file and group fields under the Go digest', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-key-order-'));
    try {
      const client = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0' },
      });
      await client.pair({});
      const accountJid = '14155552699@s.whatsapp.net';
      const quoted: BriefSendRequest = {
        ...textRequest,
        operationId: 'reordered-quote',
        authorizationId: 'reordered-quote-auth',
        accountJid,
        quote: {
          chatJid: textRequest.targetJid,
          senderJid: textRequest.targetJid,
          messageId: 'held-quote',
        },
      };
      expect((await client.executeOperation(quoted)).state).toBe('acknowledged');
      const filePath = join(store, 'ordered.txt');
      writeFileSync(filePath, 'owned bytes');
      const acceptedFile = statSync(filePath, { bigint: true });
      const file: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'reordered-file',
        authorizationId: 'reordered-file-auth',
        accountJid,
        storeBinding: textRequest.storeBinding,
        kind: 'file',
        targetJid: textRequest.targetJid,
        file: {
          name: 'ordered.txt',
          presentation: 'document',
          size: 11,
          mime: 'text/plain',
          sha256: createHash('sha256').update('owned bytes').digest('hex'),
          path: filePath,
          expectedInode: fileNodeId(acceptedFile.ino),
          expectedDevice: fileNodeId(acceptedFile.dev),
        },
      };
      expect((await client.executeOperation(file)).state).toBe('acknowledged');
      const group: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'reordered-group',
        authorizationId: 'reordered-group-auth',
        accountJid,
        storeBinding: textRequest.storeBinding,
        kind: 'create-group',
        group: { members: [textRequest.targetJid], name: 'Planning' },
      };
      expect((await client.executeOperation(group)).state).toBe('acknowledged');
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('keeps a concurrently uploading file in progress until its owner settles', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-live-upload-'));
    const gate = join(store, '.fixture-release-upload');
    let send: Promise<unknown> | undefined;
    try {
      const client = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0' },
      });
      await client.pair({});
      const filePath = join(store, 'staged.txt');
      writeFileSync(filePath, 'owned bytes');
      const acceptedFile = statSync(filePath, { bigint: true });
      const request: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'live-upload',
        authorizationId: 'live-upload-auth',
        accountJid: '14155552699@s.whatsapp.net',
        storeBinding: 'store-epoch-1',
        kind: 'file',
        targetJid: textRequest.targetJid,
        file: {
          path: filePath,
          expectedDevice: fileNodeId(acceptedFile.dev),
          expectedInode: fileNodeId(acceptedFile.ino),
          sha256: createHash('sha256').update('owned bytes').digest('hex'),
          size: 11,
          name: 'staged.txt',
          mime: 'text/plain',
          presentation: 'document',
        },
      };
      const slow = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
        storeDir: store,
        fixtureEnv: { WACLI_STUB_QR_MS: '0', WACLI_STUB_WAIT_UPLOAD: '1' },
      });
      let sendFailure: unknown;
      send = slow.executeOperation(request);
      void send.catch((error: unknown) => {
        sendFailure = error;
      });
      let uploadStarted = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (sendFailure) throw sendFailure;
        const state = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as {
          briefUploads?: number;
        };
        if (state.briefUploads === 1) {
          uploadStarted = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(uploadStarted).toBe(true);
      const lookup = {
        protocolVersion: 1 as const,
        operationId: request.operationId,
        accountJid: request.accountJid,
        storeBinding: request.storeBinding,
      };
      expect((await client.operationStatus(lookup)).state).toBe('uploading');
      expect((await client.executeOperation(request)).state).toBe('uploading');
      writeFileSync(gate, 'release');
      expect(((await send) as { state: string }).state).toBe('acknowledged');
      expect((await client.operationStatus(lookup)).state).toBe('acknowledged');
    } finally {
      if (send) writeFileSync(gate, 'release');
      await send?.catch(() => undefined);
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('replays a receipt committed before an interrupted response without another send', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-ack-'));
    try {
      const make = (barrier?: string) =>
        new WacliClient({
          ...wacliFixtureOptions,
          binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
          storeDir: store,
          fixtureEnv: { WACLI_STUB_QR_MS: '0', ...(barrier ? { WACLI_STUB_BARRIER: barrier } : {}) },
        });
      const client = make();
      await client.pair({});
      const request = { ...textRequest, accountJid: '14155552699@s.whatsapp.net', text: 'Receipt first' };
      await expect(make('after-ack').executeOperation(request)).rejects.toBeDefined();
      const lookup = {
        protocolVersion: 1 as const,
        operationId: request.operationId,
        accountJid: request.accountJid,
        storeBinding: request.storeBinding,
      };
      expect((await client.operationStatus(lookup)).state).toBe('acknowledged');
      expect((await client.executeOperation(request)).state).toBe('acknowledged');
      const state = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as { briefSends: number };
      expect(state.briefSends).toBe(1);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('counts one native seam on same-ID replay and leaves interrupted dispatch uncertain', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-send-'));
    try {
      const fixture = (barrier?: string) =>
        new WacliClient({
          ...wacliFixtureOptions,
          binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
          storeDir: store,
          fixtureEnv: { WACLI_STUB_QR_MS: '0', ...(barrier ? { WACLI_STUB_BARRIER: barrier } : {}) },
        });
      const client = fixture();
      await client.pair({});
      const request = { ...textRequest, accountJid: '14155552699@s.whatsapp.net', text: 'Send once' };
      expect((await client.executeOperation(request)).state).toBe('acknowledged');
      expect((await client.executeOperation(request)).state).toBe('acknowledged');
      const state = () =>
        JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as { briefSends?: number };
      expect(state().briefSends).toBe(1);

      const interrupted = { ...request, operationId: 'op-2', authorizationId: 'auth-2' };
      await expect(fixture('after-dispatch').executeOperation(interrupted)).rejects.toBeDefined();
      expect(
        (
          await client.operationStatus({
            protocolVersion: 1,
            operationId: 'op-2',
            accountJid: request.accountJid,
            storeBinding: request.storeBinding,
          })
        ).state,
      ).toBe('uncertain');
      expect((await client.executeOperation(interrupted)).state).toBe('uncertain');
      expect(state().briefSends).toBe(2);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('keeps file pre-dispatch interruption safe and counts group partial membership once', async () => {
    const store = mkdtempSync(join(tmpdir(), 'brief-wacli-file-'));
    try {
      const make = (barrier?: string) =>
        new WacliClient({
          ...wacliFixtureOptions,
          binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
          storeDir: store,
          fixtureEnv: { WACLI_STUB_QR_MS: '0', ...(barrier ? { WACLI_STUB_BARRIER: barrier } : {}) },
        });
      const client = make();
      await client.pair({});
      const accountJid = '14155552699@s.whatsapp.net';
      expect(
        (
          await client.verifyRecipients({
            protocolVersion: 1,
            accountJid,
            storeBinding: 'store-epoch-1',
            phone: '14155551234',
          })
        ).targetJid,
      ).toBe('14155551234@s.whatsapp.net');
      const filePath = join(store, 'staged.txt');
      writeFileSync(filePath, 'owned bytes');
      const acceptedFile = statSync(filePath, { bigint: true });
      const file: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'file-1',
        authorizationId: 'file-auth-1',
        accountJid,
        storeBinding: textRequest.storeBinding,
        kind: 'file',
        targetJid: textRequest.targetJid,
        file: {
          path: filePath,
          expectedDevice: fileNodeId(acceptedFile.dev),
          expectedInode: fileNodeId(acceptedFile.ino),
          sha256: createHash('sha256').update('owned bytes').digest('hex'),
          size: 11,
          name: 'staged.txt',
          mime: 'text/plain',
          presentation: 'document' as const,
        },
      };
      await expect(make('before-dispatch').executeOperation(file)).rejects.toBeDefined();
      expect(
        (
          await client.operationStatus({
            protocolVersion: 1,
            operationId: 'file-1',
            accountJid,
            storeBinding: file.storeBinding,
          })
        ).state,
      ).toBe('failed-before-dispatch');
      expect((await client.executeOperation(file)).state).toBe('failed-before-dispatch');
      const group: BriefSendRequest = {
        protocolVersion: 1,
        operationId: 'group-1',
        authorizationId: 'group-auth-1',
        accountJid,
        storeBinding: textRequest.storeBinding,
        kind: 'create-group',
        group: { name: 'Planning', members: ['14155551234@s.whatsapp.net', '999000000@s.whatsapp.net'] },
      };
      const result = await client.executeOperation(group);
      expect(result.state).toBe('acknowledged');
      expect(
        (result.envelope as { participants: Array<{ error: number }> }).participants.map((member) => member.error),
      ).toEqual([0, 403]);
      expect((await client.executeOperation(group)).state).toBe('acknowledged');
      const state = JSON.parse(readFileSync(join(store, '.fixture-state.json'), 'utf8')) as {
        briefUploads: number;
        briefSends?: number;
        briefCreates: number;
        briefChecks: number;
      };
      expect(state).toMatchObject({ briefUploads: 1, briefCreates: 1, briefChecks: 1 });
      expect(state.briefSends ?? 0).toBe(0);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });
});
