/**
 * A bounded reader of Apple binary property lists (`bplist00`), and of the
 * strings an NSKeyedArchiver archive holds. Only what Brief reads from the
 * macOS Accounts database needs this (the Apple Mail account's own address):
 * strings, numbers, booleans, data, arrays, dictionaries and archiver UIDs.
 * Every read is bounds-checked; sizes, object counts, references read and nesting are capped, so
 * a malformed or hostile value throws instead of looping or allocating.
 */

export type PlistValue =
  null | boolean | number | bigint | string | Uint8Array | PlistUid | PlistValue[] | { [key: string]: PlistValue };
export class PlistUid {
  constructor(readonly value: number) {}
}

const MAX_BYTES = 1024 * 1024;
const MAX_OBJECTS = 10_000;
const MAX_DEPTH = 32;
/** Objects read in all, counting a shared object once per reference: shared references cannot expand exponentially. */
const MAX_READS = 100_000;

export class PlistError extends Error {
  constructor(reason: string) {
    super(`plist-invalid: ${reason}`);
    this.name = 'PlistError';
  }
}

function uint(bytes: Uint8Array, at: number, size: number): number {
  if (size < 1 || size > 8 || at < 0 || at + size > bytes.length) throw new PlistError('offset out of range');
  let value = 0;
  for (let i = 0; i < size; i++) value = value * 256 + bytes[at + i]!;
  if (!Number.isSafeInteger(value)) throw new PlistError('integer too large');
  return value;
}

/** Parses a whole `bplist00` document. */
export function parseBinaryPlist(input: Uint8Array): PlistValue {
  const bytes = input;
  if (bytes.length > MAX_BYTES) throw new PlistError('too large');
  if (bytes.length < 40 || Buffer.from(bytes.buffer, bytes.byteOffset, 8).toString('latin1') !== 'bplist00')
    throw new PlistError('not a binary plist');
  const trailer = bytes.length - 32;
  const offsetSize = bytes[trailer + 6]!,
    refSize = bytes[trailer + 7]!;
  const count = uint(bytes, trailer + 8, 8),
    top = uint(bytes, trailer + 16, 8),
    table = uint(bytes, trailer + 24, 8);
  if (count < 1 || count > MAX_OBJECTS || top >= count || table + count * offsetSize > trailer)
    throw new PlistError('bad trailer');
  const offsets = Array.from({ length: count }, (_, i) => uint(bytes, table + i * offsetSize, offsetSize));

  const length = (marker: number, at: number): { size: number; start: number } => {
    const low = marker & 0x0f;
    if (low !== 0x0f) return { size: low, start: at + 1 };
    const intMarker = bytes[at + 1];
    if (intMarker === undefined || (intMarker & 0xf0) !== 0x10) throw new PlistError('bad length');
    const width = 1 << (intMarker & 0x0f);
    return { size: uint(bytes, at + 2, width), start: at + 2 + width };
  };
  const within = (start: number, size: number) => {
    if (start + size > trailer || size > MAX_BYTES) throw new PlistError('object out of range');
  };

  let reads = 0;
  const read = (index: number, depth: number): PlistValue => {
    if (depth > MAX_DEPTH) throw new PlistError('too deep');
    if (++reads > MAX_READS) throw new PlistError('too many references');
    const at = offsets[index];
    if (at === undefined || at < 8 || at >= trailer) throw new PlistError('bad object reference');
    const marker = bytes[at]!,
      kind = marker & 0xf0;
    switch (kind) {
      case 0x00:
        if (marker === 0x00) return null;
        if (marker === 0x08) return false;
        if (marker === 0x09) return true;
        throw new PlistError('unknown simple value');
      case 0x10: {
        const width = 1 << (marker & 0x0f);
        if (width === 16) {
          within(at + 1, 16);
          return BigInt(uint(bytes, at + 9, 8));
        }
        within(at + 1, width);
        if (width === 8) return new DataView(bytes.buffer, bytes.byteOffset + at + 1, 8).getBigInt64(0);
        return uint(bytes, at + 1, width);
      }
      case 0x20: {
        const width = 1 << (marker & 0x0f),
          view = new DataView(bytes.buffer, bytes.byteOffset + at + 1);
        within(at + 1, width);
        if (width === 4) return view.getFloat32(0);
        if (width === 8) return view.getFloat64(0);
        throw new PlistError('bad real');
      }
      case 0x30:
        within(at + 1, 8);
        return new DataView(bytes.buffer, bytes.byteOffset + at + 1, 8).getFloat64(0);
      case 0x40: {
        const { size, start } = length(marker, at);
        within(start, size);
        return bytes.slice(start, start + size);
      }
      case 0x50: {
        const { size, start } = length(marker, at);
        within(start, size);
        return Buffer.from(bytes.buffer, bytes.byteOffset + start, size).toString('latin1');
      }
      case 0x60: {
        const { size, start } = length(marker, at);
        within(start, size * 2);
        let text = '';
        for (let i = 0; i < size; i++) text += String.fromCharCode(uint(bytes, start + i * 2, 2));
        return text;
      }
      case 0x80: {
        const width = (marker & 0x0f) + 1;
        within(at + 1, width);
        return new PlistUid(uint(bytes, at + 1, width));
      }
      case 0xa0: {
        const { size, start } = length(marker, at);
        within(start, size * refSize);
        if (size > MAX_OBJECTS) throw new PlistError('array too large');
        return Array.from({ length: size }, (_, i) => read(uint(bytes, start + i * refSize, refSize), depth + 1));
      }
      case 0xd0: {
        const { size, start } = length(marker, at);
        within(start, size * 2 * refSize);
        if (size > MAX_OBJECTS) throw new PlistError('dictionary too large');
        const dict: { [key: string]: PlistValue } = Object.create(null);
        for (let i = 0; i < size; i++) {
          const key = read(uint(bytes, start + i * refSize, refSize), depth + 1);
          if (typeof key !== 'string') throw new PlistError('non-string key');
          dict[key] = read(uint(bytes, start + (size + i) * refSize, refSize), depth + 1);
        }
        return dict;
      }
      default:
        throw new PlistError('unsupported object');
    }
  };
  return read(top, 0);
}

/**
 * The strings an NSKeyedArchiver archive's root holds: a string, an NSString
 * (`NS.string`), or an array of them (`NS.objects`). Anything else yields none.
 */
export function keyedArchiveStrings(input: Uint8Array): string[] {
  const archive = parseBinaryPlist(input);
  if (
    !archive ||
    typeof archive !== 'object' ||
    Array.isArray(archive) ||
    archive instanceof Uint8Array ||
    archive instanceof PlistUid
  )
    return [];
  const objects = archive.$objects,
    top = archive.$top;
  if (
    !Array.isArray(objects) ||
    !top ||
    typeof top !== 'object' ||
    Array.isArray(top) ||
    top instanceof Uint8Array ||
    top instanceof PlistUid
  )
    return [];
  const resolve = (value: PlistValue | undefined): PlistValue | undefined =>
    value instanceof PlistUid ? objects[value.value] : value;
  const strings = (value: PlistValue | undefined, depth: number): string[] => {
    const v = resolve(value);
    if (typeof v === 'string') return v === '$null' ? [] : [v];
    if (depth > 4 || !v || typeof v !== 'object' || v instanceof Uint8Array || v instanceof PlistUid) return [];
    if (Array.isArray(v)) return v.flatMap((item) => strings(item, depth + 1));
    if ('NS.string' in v) return strings(v['NS.string'], depth + 1);
    if ('NS.objects' in v) return strings(v['NS.objects'], depth + 1);
    return [];
  };
  return strings((top as { [key: string]: PlistValue }).root, 0);
}
