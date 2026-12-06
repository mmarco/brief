import { expect, it } from 'vitest';
import {
  canonicalBriefRequest,
  serializeBriefRequest,
  type BriefSendRequest,
} from '../src/connectors/whatsapp/send-protocol';
const request = (): BriefSendRequest => ({
  protocolVersion: 1,
  authorizationId: 'owned-dispatch',
  operationId: 'exact-file',
  accountJid: '14155550001@s.whatsapp.net',
  storeBinding: 'owned-fixture',
  kind: 'file',
  targetJid: '14155550002@s.whatsapp.net',
  file: {
    path: 'C:\\owned\\literal ü.txt',
    sha256: 'a'.repeat(64),
    size: 3,
    name: 'literal ü.txt',
    mime: 'text/plain',
    presentation: 'document',
    expectedDevice: 'win32:18446744073709551615',
    expectedInode: 'win32:9007199254740993',
  },
});
it('retains the existing Go uint64 numeric wire representation without JS rounding or string fields', () => {
  const value = request(),
    canonical = canonicalBriefRequest(value);
  expect(canonical).toContain('"expectedDevice":18446744073709551615,"expectedInode":9007199254740993');
  expect(canonical).not.toContain('win32:');
  const wire = serializeBriefRequest({ ...value, authorizationId: 'owned-dispatch', requestDigest: 'b'.repeat(64) });
  expect(wire).toContain('"expectedDevice":18446744073709551615,"expectedInode":9007199254740993');
  expect(wire).toContain('"authorizationId":"owned-dispatch"');
  expect(wire).not.toContain('win32:');
});
it('keeps safe numeric Mac fields unchanged and rejects rounded numeric IDs', () => {
  const value = request();
  value.file!.expectedDevice = 42;
  value.file!.expectedInode = 84;
  expect(canonicalBriefRequest(value)).toContain('"expectedDevice":42,"expectedInode":84');
  value.file!.expectedInode = 9007199254740992;
  expect(() => canonicalBriefRequest(value)).toThrow('Invalid WhatsApp file identity');
});
