import { describe, expect, it } from 'vitest';
import { keyedArchiveStrings, parseBinaryPlist, PlistError, PlistUid } from './binaryPlist';
import { fixtureKeyedArchive } from '../../connectors/apple-mail/test-fixtures';

// Archives written by Python's plistlib (FMT_BINARY), the shape NSKeyedArchiver produces.
const PYTHON = {
  string:
    'YnBsaXN0MDDUAQIDBAUGCQxZJGFyY2hpdmVyWCRvYmplY3RzVCR0b3BYJHZlcnNpb25fEA9OU0tleWVkQXJjaGl2ZXKiBwhVJG51bGxfEBFtZUBpY2xvdWQuZXhhbXBsZdEKC1Ryb290gAESAAGGoAgRGyQpMkRHTWFkaWsAAAAAAAABAQAAAAAAAAANAAAAAAAAAAAAAAAAAAAAcA==',
  array:
    'YnBsaXN0MDDUAQIDBAUGFxpZJGFyY2hpdmVyWCRvYmplY3RzVCR0b3BYJHZlcnNpb25fEA9OU0tleWVkQXJjaGl2ZXKlBwgPEBFVJG51bGzSCQoLDFYkY2xhc3NaTlMub2JqZWN0c4AEog0OgAKAA18QFGZpcnN0QGljbG91ZC5leGFtcGxlXxAUYWxpYXNAaWNsb3VkLmV4YW1wbGXSEhMUFVgkY2xhc3Nlc1okY2xhc3NuYW1lohUWV05TQXJyYXlYTlNPYmplY3TRGBlUcm9vdIABEgABhqAIERskKTJESlBVXGdpbG5wh56jrLe6wsvO09UAAAAAAAABAQAAAAAAAAAbAAAAAAAAAAAAAAAAAAAA2g==',
  unicode:
    'YnBsaXN0MDDUAQIDBAUGCQxZJGFyY2hpdmVyWCRvYmplY3RzVCR0b3BYJHZlcnNpb25fEA9OU0tleWVkQXJjaGl2ZXKiBwhVJG51bGxvEBAAegBvAOsAQABlAHgA5ABtAHAAbABlAC4AdABlAHMAdNEKC1Ryb290gAESAAGGoAgRGyQpMkRHTXBzeHoAAAAAAAABAQAAAAAAAAANAAAAAAAAAAAAAAAAAAAAfw==',
  boolean:
    'YnBsaXN0MDDUAQIDBAUGCQxZJGFyY2hpdmVyWCRvYmplY3RzVCR0b3BYJHZlcnNpb25fEA9OU0tleWVkQXJjaGl2ZXKiBwhVJG51bGwJ0QoLVHJvb3SAARIAAYagCBEbJCkyREdNTlFWWAAAAAAAAAEBAAAAAAAAAA0AAAAAAAAAAAAAAAAAAABd',
};
const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

describe('parseBinaryPlist', () => {
  it('reads an NSKeyedArchiver document: dictionaries, arrays, strings, integers and UIDs', () => {
    const doc = parseBinaryPlist(b64(PYTHON.string)) as Record<string, unknown>;
    expect(doc.$archiver).toBe('NSKeyedArchiver');
    expect(doc.$version).toBe(100000);
    expect(doc.$top).toEqual({ root: new PlistUid(1) });
    expect(doc.$objects).toEqual(['$null', 'me@icloud.example']);
  });

  it('refuses what is not a well-formed binary plist, without looping', () => {
    const good = b64(PYTHON.string);
    expect(() => parseBinaryPlist(new TextEncoder().encode('<?xml version="1.0"?><plist/>'.padEnd(64)))).toThrow(
      PlistError,
    );
    expect(() => parseBinaryPlist(good.slice(0, 30))).toThrow(PlistError);
    const badTrailer = good.slice();
    badTrailer.fill(0xff, badTrailer.length - 16);
    expect(() => parseBinaryPlist(badTrailer)).toThrow(PlistError);
    // An array that contains itself: bounded by nesting depth, never a hang.
    const header = Buffer.from('bplist00', 'latin1'),
      array = Buffer.from([0xa1, 0x00]);
    const trailer = Buffer.alloc(32);
    trailer[6] = 1;
    trailer[7] = 1;
    trailer.writeBigUInt64BE(1n, 8);
    trailer.writeBigUInt64BE(0n, 16);
    trailer.writeBigUInt64BE(10n, 24);
    expect(() => parseBinaryPlist(new Uint8Array(Buffer.concat([header, array, Buffer.from([8]), trailer])))).toThrow(
      'too deep',
    );
  });
});

describe('keyedArchiveStrings', () => {
  it('returns the archived string, every string of an archived array, and UTF-16 text', () => {
    expect(keyedArchiveStrings(b64(PYTHON.string))).toEqual(['me@icloud.example']);
    expect(keyedArchiveStrings(b64(PYTHON.array))).toEqual(['first@icloud.example', 'alias@icloud.example']);
    expect(keyedArchiveStrings(b64(PYTHON.unicode))).toEqual(['zoë@exämple.test']);
  });
  it('returns nothing for an archive that holds no string', () => {
    expect(keyedArchiveStrings(b64(PYTHON.boolean))).toEqual([]);
  });
  it("reads what the fixture writer produces, as Python's archives are read", () => {
    expect(keyedArchiveStrings(fixtureKeyedArchive('a@b.test'))).toEqual(['a@b.test']);
    expect(keyedArchiveStrings(fixtureKeyedArchive(['x@y.test', 'z@y.test']))).toEqual(['x@y.test', 'z@y.test']);
  });
});

describe('parseBinaryPlist against shared references', () => {
  it('refuses a chain of arrays that each reference the next twice instead of expanding it exponentially', () => {
    // Objects 0..29 are two-element arrays of the next object; 30 is null: 2^30 reads unbounded.
    const levels = 30,
      objects: number[][] = [];
    for (let i = 0; i < levels; i++) objects.push([0xa2, i + 1, i + 1]);
    objects.push([0x00]);
    const body: number[] = [...Buffer.from('bplist00', 'latin1')],
      offsets: number[] = [];
    for (const o of objects) {
      offsets.push(body.length);
      body.push(...o);
    }
    const table = body.length;
    for (const at of offsets) body.push(at >> 8, at & 0xff);
    const u64 = (n: number) => [0, 0, 0, 0, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    body.push(0, 0, 0, 0, 0, 0, 2, 1, ...u64(objects.length), ...u64(0), ...u64(table));
    const started = Date.now();
    expect(() => parseBinaryPlist(new Uint8Array(body))).toThrow(/too many references/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
