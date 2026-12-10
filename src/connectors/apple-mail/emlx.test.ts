/**
 * MIME helper unit tests. Every input here is SYNTHESIZED: no real mail is copied into the repo.
 */

import { describe, expect, it } from 'vitest';
import { decodeCharset, decodeTransferEncoding, parseParams, splitMultipart } from './emlx.js';

describe('MIME primitives', () => {
  it('splitMultipart ignores a boundary that is not at a line start', () => {
    const body = Buffer.from(['preamble --B not-a-delimiter', '--B', 'part one', '--B--', 'epilogue'].join('\r\n'));
    const parts = splitMultipart(body, 'B');
    expect(parts).toHaveLength(1);
    expect(parts[0]?.toString()).toBe('part one');
  });

  it('decodeTransferEncoding handles quoted-printable soft breaks', () => {
    const out = decodeTransferEncoding(Buffer.from('a=\r\nb=20c'), 'quoted-printable');
    expect(out.toString()).toBe('ab c');
  });

  it('decodeTransferEncoding passes a bare "=" through', () => {
    const out = decodeTransferEncoding(Buffer.from('x = y'), 'quoted-printable');
    expect(out.toString()).toBe('x = y');
  });

  it('decodeCharset falls back to utf-8 for an unknown label', () => {
    expect(decodeCharset(Buffer.from('hi', 'utf8'), 'x-not-a-charset')).toBe('hi');
  });

  it('decodeCharset honours iso-8859-1', () => {
    expect(decodeCharset(Buffer.from([0xe9]), 'iso-8859-1')).toBe('é');
  });
});

describe('parseParams — RFC 2231', () => {
  it('reassembles a boundary spelled with *0/*1 continuations', () => {
    const params = parseParams(' boundary*0="----=_Part_9876_";\r\n boundary*1="1234567890abcdef"');
    expect(params.get('boundary')).toBe('----=_Part_9876_1234567890abcdef');
  });

  it('decodes an extended charset parameter and keys it as `charset`', () => {
    expect(parseParams(" charset*=utf-8''iso-8859-1").get('charset')).toBe('iso-8859-1');
  });
});

/**
 * Adversarial-review regressions (Inc 13 ship review).
 *
 * Both bugs live in `parseParams`, both are reachable from any inbound
 * email's Content-Type header, and one of them is the RFC 2231 body-loss bug
 * re-entering through a different door.
 */
describe('parseParams — adversarial regressions', () => {
  it('does not mistake a quoted value containing *= for an extended parameter', () => {
    // `isExtended` was computed from the whole match (key AND value), so a
    // sender who put `*=` inside a quoted boundary triggered the
    // charset'lang' split and percent-decode. The boundary parsed as "A" and
    // matched nothing in splitMultipart, so the ENTIRE body was lost.
    expect(parseParams(` boundary="x*=y'z'%41"`).get('boundary')).toBe("x*=y'z'%41");
  });

  it('parses a header full of token characters in bounded time', () => {
    // The key span had three overlapping ways to divide the same characters,
    // giving cubic backtracking on a run with no '=': 300 chars 227ms,
    // 1200 chars 2,097ms. A header reader unfolds RFC 5322 continuations into
    // one value, so a sender sets the length. Atomic key span + a 4KB clamp.
    const flood = '0'.repeat(64 * 1024);
    const t0 = performance.now();
    expect(parseParams(` ${flood}; charset=utf-8`).size).toBe(0);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
