import { describe, expect, it } from 'vitest';
import {
  buildBriefReactionRequest,
  canonicalBriefRequest,
  digestBriefRequest,
  parseBriefResult,
  type BriefSendRequest,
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

// add-emoji-reactions-and-picker D4: the kind `reaction`. The expected bytes and digests are fixed test vectors
// (TestReactionCanonicalFormAndDigestVectors of the earlier helper), so the journal digest does not drift.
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
