/**
 * `.emlx` decoder unit tests.
 *
 * Every fixture here is SYNTHESIZED. None of the user's real mail is copied
 * into the repo — the shapes are modelled on what a probe of the real store
 * reported (space-padded byte counts, `multipart/alternative` with html
 * last, quoted-printable and base64 parts, `.partial.emlx` siblings).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildEmlxIndex,
  decodeCharset,
  decodeTransferEncoding,
  EmlxIndex,
  findMessagesDirs,
  mailVersionRootFromIndexPath,
  parseEmlxBuffer,
  readEmlxBody,
  resolveBody,
  resolveMailboxDir,
  splitMultipart,
  unframeEmlx,
} from './emlx.js';
import { buildEmlxFile, FIXTURE_ACCOUNT_UUID, FIXTURE_INBOX_URL, writeFixtureEmlxStore } from './test-fixtures.js';

// --- message builders ------------------------------------------------------

const PLAIN_ONLY = [
  'From: anna@example.com',
  'To: me@example.com',
  'Subject: Lunch',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: 7bit',
  '',
  'See you at noon.',
].join('\r\n');

const HTML_ONLY = [
  'From: anna@example.com',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: 7bit',
  '',
  '<html><body><p>Hello <b>there</b></p></body></html>',
].join('\r\n');

const ALTERNATIVE = [
  'From: anna@example.com',
  'Content-Type: multipart/alternative; boundary="----=_Part_1"',
  'MIME-Version: 1.0',
  '',
  '------=_Part_1',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: 7bit',
  '',
  'plain flavour',
  '------=_Part_1',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: 7bit',
  '',
  '<html><body>html flavour</body></html>',
  '------=_Part_1--',
  '',
].join('\r\n');

const QUOTED_PRINTABLE = [
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  // "Café résumé — costs =3D 40=C2=A3" with a soft line break.
  'Caf=C3=A9 r=C3=A9sum=C3=A9 =E2=80=94 costs =3D 40=C2=A3 and a very long li=',
  'ne that was folded',
].join('\r\n');

const BASE64_HTML = [
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('<html><body>b64 body é</body></html>', 'utf8')
    .toString('base64')
    .replace(/(.{40})/g, '$1\r\n'),
].join('\r\n');

/** multipart/mixed whose only text part is an ATTACHED html file. */
const ATTACHMENT_ONLY = [
  'Content-Type: multipart/mixed; boundary="B"',
  '',
  '--B',
  'Content-Type: application/pdf; name="invoice.pdf"',
  'Content-Disposition: attachment; filename="invoice.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQK',
  '--B',
  'Content-Type: text/html; charset=utf-8',
  'Content-Disposition: attachment; filename="report.html"',
  '',
  '<html>attached not body</html>',
  '--B--',
  '',
].join('\r\n');

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'brief-emlx-'));
}

// --- unframing -------------------------------------------------------------

describe('unframeEmlx', () => {
  it('strips the space-padded byte count and the plist trailer', () => {
    const { rfc822, truncated } = unframeEmlx(buildEmlxFile(PLAIN_ONLY));
    expect(rfc822.toString('utf8')).toBe(PLAIN_ONLY);
    expect(truncated).toBe(false);
  });

  it('rejects a file whose first line is not a byte count', () => {
    expect(() => unframeEmlx(Buffer.from('not an emlx\nat all\n'))).toThrow(/Not a valid \.emlx frame/);
  });

  it('flags truncation when the declared count exceeds the file', () => {
    const full = buildEmlxFile(PLAIN_ONLY);
    // Cut INTO the message (not merely into the plist): the declared count
    // now describes more bytes than the file holds.
    const cut = full.subarray(0, 11 + PLAIN_ONLY.length - 20);
    const { truncated } = unframeEmlx(cut);
    expect(truncated).toBe(true);
  });

  it('does NOT flag truncation when only the plist trailer is cut off', () => {
    const full = buildEmlxFile(PLAIN_ONLY);
    const cut = full.subarray(0, full.length - 40);
    const { rfc822, truncated } = unframeEmlx(cut);
    expect(truncated).toBe(false);
    expect(rfc822.toString('utf8')).toBe(PLAIN_ONLY);
  });

  it('recovers when the byte count is SMALLER than the real message', () => {
    // Count says 10 bytes, message is far longer, and byte 10 is not the
    // plist — so the count is stale and we fall back to the trailer scan.
    const buf = buildEmlxFile(PLAIN_ONLY, 10);
    const { rfc822, truncated } = unframeEmlx(buf);
    expect(truncated).toBe(false);
    expect(rfc822.toString('utf8')).toContain('See you at noon.');
    expect(rfc822.toString('utf8')).not.toContain('<plist');
  });
});

// --- MIME primitives -------------------------------------------------------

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

// --- body selection --------------------------------------------------------

describe('parseEmlxBuffer body selection', () => {
  it('text/plain only', () => {
    const r = parseEmlxBuffer(buildEmlxFile(PLAIN_ONLY), false);
    expect(r.status).toBe('ok');
    expect(r.mimeType).toBe('text/plain');
    expect(r.body).toBe('See you at noon.');
  });

  it('text/html only, returned as RAW html', () => {
    const r = parseEmlxBuffer(buildEmlxFile(HTML_ONLY), false);
    expect(r.status).toBe('ok');
    expect(r.mimeType).toBe('text/html');
    expect(r.body).toBe('<html><body><p>Hello <b>there</b></p></body></html>');
  });

  it('multipart/alternative prefers the html part', () => {
    const r = parseEmlxBuffer(buildEmlxFile(ALTERNATIVE), false);
    expect(r.status).toBe('ok');
    expect(r.mimeType).toBe('text/html');
    expect(r.body).toBe('<html><body>html flavour</body></html>');
    expect(r.body).not.toContain('plain flavour');
  });

  it('decodes quoted-printable and its charset', () => {
    const r = parseEmlxBuffer(buildEmlxFile(QUOTED_PRINTABLE), false);
    expect(r.status).toBe('ok');
    expect(r.body).toBe('Café résumé — costs = 40£ and a very long line that was folded');
  });

  it('decodes base64', () => {
    const r = parseEmlxBuffer(buildEmlxFile(BASE64_HTML), false);
    expect(r.status).toBe('ok');
    expect(r.mimeType).toBe('text/html');
    expect(r.body).toBe('<html><body>b64 body é</body></html>');
  });

  it('recurses into message/rfc822', () => {
    const wrapped = [
      'Content-Type: multipart/mixed; boundary="W"',
      '',
      '--W',
      'Content-Type: message/rfc822',
      '',
      HTML_ONLY,
      '--W--',
      '',
    ].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(wrapped), false);
    expect(r.mimeType).toBe('text/html');
    expect(r.body).toContain('Hello <b>there</b>');
  });

  it('a message whose only text part is an attachment is source-empty', () => {
    const r = parseEmlxBuffer(buildEmlxFile(ATTACHMENT_ONLY), false);
    expect(r.status).toBe('source-empty');
    expect(r.body).toBe('');
  });

  it('a message with no body part at all is source-empty', () => {
    const headersOnly = ['From: a@b.c', 'Subject: ping', '', ''].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(headersOnly), false);
    expect(r.status).toBe('source-empty');
    expect(r.body).toBe('');
  });
});

// --- status semantics ------------------------------------------------------

describe('parseEmlxBuffer status semantics', () => {
  it('a corrupt file is failed, and never throws', () => {
    const r = parseEmlxBuffer(Buffer.from('\x00\x01garbage\nmore garbage'), false);
    expect(r.status).toBe('failed');
    expect(r.body).toBe('');
  });

  it('a truncated frame that yields nothing is failed, NOT source-empty', () => {
    // Cut mid-headers: there is no blank line, so no body part comes out.
    // An empty result here is absence, not an empty message.
    const buf = Buffer.concat([
      Buffer.from('90000     \n', 'ascii'),
      Buffer.from('From: anna@example.com\r\nSubject: cut off he', 'ascii'),
    ]);
    const r = parseEmlxBuffer(buf, false);
    expect(r.status).toBe('failed');
  });

  it('a truncated frame that still yields a body is partial', () => {
    const buf = Buffer.concat([Buffer.from('90000     \n', 'ascii'), Buffer.from(PLAIN_ONLY, 'utf8')]);
    const r = parseEmlxBuffer(buf, false);
    expect(r.status).toBe('partial');
    expect(r.body).toBe('See you at noon.');
  });

  it('a .partial file with a body is partial, not ok', () => {
    const r = parseEmlxBuffer(buildEmlxFile(HTML_ONLY), true);
    expect(r.status).toBe('partial');
    expect(r.body).toContain('Hello');
  });

  it('a .partial file with only headers is partial, NOT source-empty', () => {
    const headersOnly = ['From: a@b.c', 'Subject: ping', '', ''].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(headersOnly), true);
    expect(r.status).toBe('partial');
    expect(r.body).toBe('');
  });

  it('a byte count disagreeing with the real length still decodes cleanly', () => {
    const r = parseEmlxBuffer(buildEmlxFile(ALTERNATIVE, 12), false);
    expect(r.status).toBe('ok');
    expect(r.body).toBe('<html><body>html flavour</body></html>');
  });
});

// --- store layout + index --------------------------------------------------

describe('resolveMailboxDir', () => {
  it('maps an imap URL to its .mbox directory', () => {
    expect(resolveMailboxDir('/M', `imap://${FIXTURE_ACCOUNT_UUID}/INBOX`)).toBe(
      join(`/M/${FIXTURE_ACCOUNT_UUID}/INBOX.mbox`),
    );
  });

  it('percent-decodes folder segments', () => {
    expect(resolveMailboxDir('/M', 'imap://ACC/Deleted%20Messages')).toBe(join('/M/ACC/Deleted Messages.mbox'));
  });

  it('nests one .mbox per segment', () => {
    expect(resolveMailboxDir('/M', 'imap://ACC/INBOX/Team')).toBe(join('/M/ACC/INBOX.mbox/Team.mbox'));
  });

  it('handles the local:// scheme', () => {
    expect(resolveMailboxDir('/M', 'local://ACC/Outbox')).toBe(join('/M/ACC/Outbox.mbox'));
  });

  it('refuses a traversal segment', () => {
    expect(resolveMailboxDir('/M', 'imap://ACC/%2e%2e')).toBeNull();
    expect(resolveMailboxDir('/M', 'imap://ACC/a%2Fb')).toBeNull();
  });

  it('refuses a URL with no folder segment', () => {
    expect(resolveMailboxDir('/M', 'imap://ACC')).toBeNull();
    expect(resolveMailboxDir('/M', 'nonsense')).toBeNull();
  });
});

describe('mailVersionRootFromIndexPath', () => {
  it('walks up from the Envelope Index to the V<N> root', () => {
    expect(mailVersionRootFromIndexPath('/Users/x/Library/Mail/V10/MailData/Envelope Index')).toBe(
      '/Users/x/Library/Mail/V10',
    );
  });
});

describe('buildEmlxIndex', () => {
  let root: string;

  beforeAll(() => {
    root = tmpRoot();
    writeFixtureEmlxStore({
      mailRoot: root,
      files: [
        { rowid: 1, contents: buildEmlxFile(PLAIN_ONLY) },
        { rowid: 2, contents: buildEmlxFile(HTML_ONLY), partial: true },
        // Sharded, as a large mailbox really is.
        { rowid: 3, contents: buildEmlxFile(ALTERNATIVE), shard: ['2', '5'] },
      ],
    });
    // A second mailbox that must NOT be scanned unless it is asked for.
    writeFixtureEmlxStore({
      mailRoot: root,
      folder: 'Archive',
      files: [{ rowid: 99, contents: buildEmlxFile(PLAIN_ONLY) }],
    });
    // A nested sub-mailbox: its own mailboxes.url row, so the walk of the
    // parent must not descend into it.
    writeFixtureEmlxStore({
      mailRoot: root,
      folder: join('INBOX.mbox', 'Team'),
      files: [{ rowid: 77, contents: buildEmlxFile(PLAIN_ONLY) }],
    });
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('indexes both .emlx and .partial.emlx, including sharded dirs', () => {
    const idx = buildEmlxIndex({ mailRoot: root, mailboxUrls: [FIXTURE_INBOX_URL] });
    expect(idx.lookup(1)?.partial).toBe(false);
    expect(idx.lookup(2)?.partial).toBe(true);
    expect(idx.lookup(3)?.path).toContain(join('Data', '2', '5', 'Messages'));
  });

  it('scans ONLY the mailboxes it was asked for', () => {
    const idx = buildEmlxIndex({ mailRoot: root, mailboxUrls: [FIXTURE_INBOX_URL] });
    // Archive was never requested, so its rowid is unknown.
    expect(idx.lookup(99)).toBeUndefined();
    // The nested Team.mbox is a separate mailbox; walking the parent must
    // not pull it in.
    expect(idx.lookup(77)).toBeUndefined();
    expect(idx.size).toBe(3);
  });

  it('picks up a second mailbox when asked', () => {
    const idx = buildEmlxIndex({
      mailRoot: root,
      mailboxUrls: [FIXTURE_INBOX_URL, `imap://${FIXTURE_ACCOUNT_UUID}/Archive`],
    });
    expect(idx.lookup(99)).toBeDefined();
  });

  it('skips the Attachments sibling directory', () => {
    const dirs = findMessagesDirs(join(root, FIXTURE_ACCOUNT_UUID, 'INBOX.mbox'));
    expect(dirs.every((d) => !d.includes('Attachments'))).toBe(true);
    expect(dirs).toHaveLength(2); // Data/Messages + Data/2/5/Messages
  });

  it('a missing mailbox directory yields an empty index, not a throw', () => {
    const idx = buildEmlxIndex({
      mailRoot: root,
      mailboxUrls: ['imap://NOPE/Nowhere'],
    });
    expect(idx.size).toBe(0);
  });

  it('resolveBody reports not-downloaded for an unknown ROWID', () => {
    const idx = buildEmlxIndex({ mailRoot: root, mailboxUrls: [FIXTURE_INBOX_URL] });
    expect(resolveBody(idx, 4242)).toEqual({ body: '', status: 'not-downloaded' });
    expect(resolveBody(EmlxIndex.empty(), 1).status).toBe('not-downloaded');
  });

  it('resolveBody decodes through the index', () => {
    const idx = buildEmlxIndex({ mailRoot: root, mailboxUrls: [FIXTURE_INBOX_URL] });
    expect(resolveBody(idx, 1).body).toBe('See you at noon.');
    // rowid 2 is the .partial file.
    expect(resolveBody(idx, 2).status).toBe('partial');
  });
});

describe('readEmlxBody', () => {
  let root: string;

  beforeAll(() => {
    root = tmpRoot();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('a vanished file reports not-downloaded rather than failing', () => {
    expect(readEmlxBody({ path: join(root, 'gone.emlx'), partial: false })).toEqual({
      body: '',
      status: 'not-downloaded',
    });
  });

  it('an unreadable path reports failed rather than throwing', () => {
    // A directory where a file is expected: read throws EISDIR, not ENOENT.
    const dir = join(root, 'a-directory.emlx');
    mkdirSync(dir, { recursive: true });
    expect(readEmlxBody({ path: dir, partial: false }).status).toBe('failed');
  });

  it('a zero-byte file reports failed', () => {
    const p = join(root, 'empty.emlx');
    writeFileSync(p, '');
    expect(readEmlxBody({ path: p, partial: false }).status).toBe('failed');
  });
});

/**
 * Regression from the pre-landing review (2026-09-12): the message/rfc822
 * recursion ran BEFORE the Content-Disposition: attachment check, so a
 * forwarded .eml was descended into and its text/html collected — where it
 * outranks the real message's text/plain. Sender-controlled, and silent.
 */
describe('parseEmlxBuffer — attached messages', () => {
  const WITH_EML_ATTACHMENT = [
    'From: sender@example.com',
    'Subject: Please review',
    'Content-Type: multipart/mixed; boundary="OUTER"',
    '',
    '--OUTER',
    'Content-Type: text/plain',
    '',
    'the real message',
    '--OUTER',
    'Content-Type: message/rfc822',
    'Content-Disposition: attachment; filename="forwarded.eml"',
    '',
    'From: someone@else.example',
    'Content-Type: text/html',
    '',
    '<p>the attachment body</p>',
    '--OUTER--',
    '',
  ].join('\r\n');

  it('picks the message body, not the attached message’s html', () => {
    const r = parseEmlxBuffer(buildEmlxFile(WITH_EML_ATTACHMENT), false);
    expect(r.body).toContain('the real message');
    expect(r.body).not.toContain('the attachment body');
    expect(r.mimeType).toBe('text/plain');
  });
});

/**
 * A complete `.emlx` must always beat a `.partial.emlx` for the same ROWID,
 * whichever order readdir happens to hand them over. Mail.app normally
 * replaces rather than keeping both, but directory order must not be what
 * decides which body a row gets.
 */
describe('buildEmlxIndex — complete beats partial', () => {
  it('prefers the complete file for a ROWID that has both spellings', () => {
    const root = tmpRoot();
    try {
      writeFixtureEmlxStore({
        mailRoot: root,
        files: [
          { rowid: 42, contents: buildEmlxFile(HTML_ONLY), partial: true },
          { rowid: 42, contents: buildEmlxFile(PLAIN_ONLY) },
        ],
      });
      const idx = buildEmlxIndex({ mailRoot: root, mailboxUrls: [FIXTURE_INBOX_URL] });
      expect(idx.size).toBe(1);
      expect(idx.lookup(42)?.partial).toBe(false);
      // And the body that comes back is the complete file's, reported 'ok'
      // rather than the 'partial' the other spelling would have forced.
      const body = resolveBody(idx, 42);
      expect(body.status).toBe('ok');
      expect(body.body).toContain('See you at noon.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Regression from /ship 2026-09-12, found by the coverage audit.
 *
 * The RFC 2231 key character class includes `*` and digits and is greedy, so
 * `boundary*0=` keyed the map on `boundary*0`. `params.get('boundary')` then
 * missed, `splitMultipart` got no boundary, and the part list came back
 * EMPTY — the whole message body lost and reported `source-empty`, which the
 * UI renders as "The message really is empty."
 */
describe('parseParams — RFC 2231', () => {
  const CONTINUED_BOUNDARY = [
    'From: sender@example.com',
    'Subject: Long boundary',
    'Content-Type: multipart/alternative;',
    ' boundary*0="----=_Part_9876_";',
    ' boundary*1="1234567890abcdef"',
    '',
    '------=_Part_9876_1234567890abcdef',
    'Content-Type: text/plain',
    '',
    'the body survived',
    '------=_Part_9876_1234567890abcdef--',
    '',
  ].join('\r\n');

  it('reassembles a boundary spelled with *0/*1 continuations', () => {
    const r = parseEmlxBuffer(buildEmlxFile(CONTINUED_BOUNDARY), false);
    expect(r.status).toBe('ok');
    expect(r.body).toContain('the body survived');
  });

  it('decodes an extended charset parameter and keys it as `charset`', () => {
    // The fixture writes UTF-8 bytes, and the header declares iso-8859-1.
    // Honouring the header therefore MOJIBAKES on purpose: the two UTF-8
    // bytes of `é` read as two latin-1 characters. That mojibake is the
    // proof — before the key fix, `charset` never resolved and the decoder
    // fell through to utf-8, returning a clean `café` no matter what the
    // header said.
    const msg = [
      'From: sender@example.com',
      "Content-Type: text/plain; charset*=utf-8''iso-8859-1",
      '',
      'café',
      '',
    ].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(msg), false);
    expect(r.status).toBe('ok');
    expect(r.body).toContain('cafÃ©');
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
    // charset'lang' split and percent-decode. The boundary parsed as "A",
    // matched nothing in splitMultipart, and the ENTIRE body was stored
    // source-empty — which the Content screen states to the user as fact:
    // "The message really is empty."
    const msg = [
      'From: sender@example.com',
      'Subject: hostile boundary',
      'Content-Type: multipart/alternative; boundary="x*=y\'z\'%41"',
      '',
      "--x*=y'z'%41",
      'Content-Type: text/plain',
      '',
      'the body survived',
      "--x*=y'z'%41--",
      '',
    ].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(msg), false);
    expect(r.body).toContain('the body survived');
    expect(r.status).toBe('ok');
  });

  it('still decodes a genuine extended parameter', () => {
    // The fix must not break the form it was written for.
    const msg = [
      'From: sender@example.com',
      "Content-Type: text/plain; charset*=utf-8''iso-8859-1",
      '',
      'plain body',
      '',
    ].join('\r\n');
    const r = parseEmlxBuffer(buildEmlxFile(msg), false);
    expect(r.body).toContain('plain body');
  });

  it('parses a header full of token characters in bounded time', () => {
    // The key span had three overlapping ways to divide the same characters,
    // giving cubic backtracking on a run with no '=': 300 chars 227ms,
    // 1200 chars 2,097ms. parseHeaders unfolds RFC 5322 continuations into
    // one value, so a sender sets the length. Atomic key span + a 4KB clamp.
    const flood = '0'.repeat(64 * 1024);
    const msg = [
      'From: sender@example.com',
      `Content-Type: text/plain; ${flood}`,
      '',
      'body after a hostile header',
      '',
    ].join('\r\n');
    const t0 = performance.now();
    const r = parseEmlxBuffer(buildEmlxFile(msg), false);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.body).toContain('body after a hostile header');
  });
});
