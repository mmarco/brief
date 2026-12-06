/** Signing changes its envelope, not this pinned executable payload. Mach-O 64 only. */
import { createHash } from 'node:crypto';
export function machOPayloadHash(input: Uint8Array): string {
  const bytes = Buffer.from(input);
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf) throw Error('media-helper-invalid');
  const count = bytes.readUInt32LE(16),
    commandsSize = bytes.readUInt32LE(20);
  if (count > 128 || commandsSize > 64 * 1024 || 32 + commandsSize > bytes.length) throw Error('media-helper-invalid');
  let offset = 32,
    end = bytes.length,
    signature = false;
  for (let i = 0; i < count; i++) {
    const command = bytes.readUInt32LE(offset),
      size = bytes.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > 32 + commandsSize) throw Error('media-helper-invalid');
    if (command === 0x1d) {
      if (size !== 16 || signature) throw Error('media-helper-invalid');
      const start = bytes.readUInt32LE(offset + 8),
        length = bytes.readUInt32LE(offset + 12);
      if (start < 32 + commandsSize || start + length !== bytes.length) throw Error('media-helper-invalid');
      end = start;
      signature = true;
      bytes.fill(0, offset + 8, offset + 16);
    }
    if (command === 0x19 && bytes.toString('ascii', offset + 8, offset + 24).replaceAll('\0', '') === '__LINKEDIT') {
      // Only signature-related segment lengths change on re-signing. Its offset,
      // address, protection, sections and all pre-signature linkedit bytes remain hashed.
      bytes.fill(0, offset + 32, offset + 40);
      bytes.fill(0, offset + 48, offset + 56);
    }
    offset += size;
  }
  if (!signature) throw Error('media-helper-unsigned');
  return createHash('sha256').update(bytes.subarray(0, end)).digest('hex');
}
