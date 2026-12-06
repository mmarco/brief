import { expect, it } from 'vitest';
import { machOPayloadHash } from './machOPayload';
function executable(signatureSize = 16): Buffer {
  const bytes = Buffer.alloc(160 + signatureSize);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(2, 16);
  bytes.writeUInt32LE(88, 20);
  bytes.writeUInt32LE(0x19, 32);
  bytes.writeUInt32LE(72, 36);
  bytes.write('__LINKEDIT', 40);
  bytes.writeBigUInt64LE(4096n, 64);
  bytes.writeBigUInt64LE(160n, 72);
  bytes.writeBigUInt64LE(BigInt(signatureSize), 80);
  bytes.writeUInt32LE(0x1d, 104);
  bytes.writeUInt32LE(16, 108);
  bytes.writeUInt32LE(160, 112);
  bytes.writeUInt32LE(signatureSize, 116);
  bytes.fill(42, 120, 160);
  return bytes;
}
it('pins payload and load paths while excluding only the changing signature envelope', () => {
  const first = executable(),
    signed = executable(32);
  signed.fill(90, 160);
  signed.writeBigUInt64LE(8192n, 64);
  expect(machOPayloadHash(first)).toBe(machOPayloadHash(signed));
  const changed = Buffer.from(first);
  changed[124] = changed[124]! ^ 1;
  expect(machOPayloadHash(first)).not.toBe(machOPayloadHash(changed));
  const loadAddress = Buffer.from(first);
  loadAddress[56] = loadAddress[56]! ^ 1;
  expect(machOPayloadHash(first)).not.toBe(machOPayloadHash(loadAddress));
});
it('rejects malformed commands and unsigned or non-Mach-O helpers', () => {
  for (const bytes of [Buffer.alloc(8), Buffer.alloc(200), executable().subarray(0, 160)])
    expect(() => machOPayloadHash(bytes)).toThrow();
  const invalid = executable();
  invalid.writeUInt32LE(10000, 20);
  expect(() => machOPayloadHash(invalid)).toThrow('media-helper-invalid');
  const noSignature = executable();
  noSignature.writeUInt32LE(0x2, 104);
  expect(() => machOPayloadHash(noSignature)).toThrow('media-helper-unsigned');
});
