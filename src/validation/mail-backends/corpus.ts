/** Independently specified synthetic inputs and expected bodies. No production mapper imports. */
import { createHash } from 'node:crypto';
export const CORPUS_VERSION = 'mail-comparison-v1';
export const NOW = Date.UTC(2026, 8, 19, 12);
export interface Part {
  type: string;
  text?: string;
  bytes?: Buffer;
  filename?: string;
  disposition?: string;
  contentId?: string;
  charset?: string;
  transfer?: 'base64' | 'quoted-printable' | '8bit';
  children?: Part[];
}
export interface MailCase {
  id: string;
  purpose: string;
  account: 'a' | 'b';
  folder: string;
  labels: string[];
  rfcId: string | null;
  received: number | null;
  sent: string | null;
  headers: { name: string; value: string }[];
  part: Part;
  local: 'complete' | 'missing' | 'partial' | 'local-only';
  expected: { body: string | null; normalized: string | null; note: string };
}
const plain = (text = 'Hello fixture.'): Part => ({ type: 'text/plain', text });
const html = (text = '<p>Hello <strong>fixture</strong>.</p>'): Part => ({ type: 'text/html', text });
const file = (bytes: Buffer, filename = 'file.bin'): Part => ({
  type: 'application/octet-stream',
  bytes,
  filename,
  disposition: 'attachment',
  transfer: 'base64',
});
const mixed = (...children: Part[]): Part => ({ type: 'multipart/mixed', children });
const alt = (): Part => ({
  type: 'multipart/alternative',
  children: [plain('Plain alternative.'), html('<p>HTML alternative.</p>')],
});
function entry(
  n: number,
  purpose: string,
  patch: Partial<MailCase> = {},
  body = 'Hello fixture.',
  normalized = body,
): MailCase {
  return {
    id: `case-${String(n).padStart(2, '0')}`,
    purpose,
    account: 'a',
    folder: 'INBOX',
    labels: ['INBOX'],
    rfcId: `<case-${n}@fixture.test>`,
    received: NOW - 3600000,
    sent: 'Sat, 19 Sep 2026 10:59:00 +0000',
    headers: [],
    part: plain(),
    local: 'complete',
    expected: { body, normalized, note: 'Common eligible message.' },
    ...patch,
  };
}
/** Large bytes are opt-in; metadata/oracle inspection does not allocate the 64 MiB case. */
export function corpus(large = false): MailCase[] {
  return [
    entry(1, 'plain UTF-8'),
    entry(2, 'HTML', { part: html() }, '<p>Hello <strong>fixture</strong>.</p>', 'Hello **fixture**.'),
    entry(3, 'multipart alternative', { part: alt() }, '<p>HTML alternative.</p>', 'HTML alternative.'),
    entry(4, 'binary attachment', { part: mixed(plain(), file(Buffer.from([0, 255, 13, 10, 127]))) }),
    entry(5, 'inline image', {
      part: mixed(plain(), {
        ...file(Buffer.from([137, 80, 78, 71]), 'pixel.png'),
        type: 'image/png',
        disposition: 'inline',
        contentId: '<pixel>',
      }),
    }),
    entry(6, 'repeated ordered headers', {
      headers: [
        { name: 'X-Trace', value: 'first' },
        { name: 'X-Trace', value: 'second' },
      ],
    }),
    entry(7, 'To Cc Bcc roles', {
      headers: [
        { name: 'Cc', value: 'fixture-copy@gmail.com' },
        { name: 'Bcc', value: 'fixture-blind@gmail.com' },
      ],
    }),
    entry(
      8,
      'ISO-8859-1',
      {
        part: { type: 'text/plain', bytes: Buffer.from([99, 97, 102, 233]), charset: 'iso-8859-1', transfer: 'base64' },
      },
      'café',
    ),
    entry(9, 'quoted printable', { part: { ...plain('café'), transfer: 'quoted-printable' } }, 'café'),
    entry(
      10,
      'nested multipart',
      { part: mixed(alt(), file(Buffer.from('document'), 'doc.txt')) },
      '<p>HTML alternative.</p>',
      'HTML alternative.',
    ),
    entry(11, 'empty text', { part: plain('') }, ''),
    entry(12, 'attachment without body', { part: file(Buffer.from('only')) }, ''),
    entry(13, 'missing RFC Message-ID', { rfcId: null }),
    entry(14, 'duplicate RFC Message-ID first', { rfcId: '<duplicate@fixture.test>' }),
    entry(15, 'duplicate RFC Message-ID second', { rfcId: '<duplicate@fixture.test>' }),
    entry(16, 'missing sent date', { sent: null }),
    entry(17, 'missing received date', {
      received: null,
      expected: {
        body: null,
        normalized: null,
        note: 'Apple excludes unknown dates; Gmail missing internalDate is an explicit acquisition error. IMAP supplies its own internal date.',
      },
    }),
    entry(18, 'large provider provenance', { headers: [{ name: 'X-Provenance', value: '9223372036854775806' }] }),
    entry(19, 'multiple Gmail labels', { labels: ['INBOX', 'Label_A', 'Label_B'] }),
    entry(20, 'same RFC message in second folder', {
      rfcId: '<duplicate@fixture.test>',
      folder: 'Archive',
      labels: ['Label_A'],
    }),
    entry(21, 'Sent', { folder: 'Sent', labels: ['SENT'] }),
    entry(22, 'Draft', { folder: 'Drafts', labels: ['DRAFT'] }),
    entry(23, 'Spam excluded', {
      folder: 'Junk',
      labels: ['SPAM'],
      expected: {
        body: null,
        normalized: null,
        note: 'Excluded from new Brief acquisition; candidate counts must report the filtering difference.',
      },
    }),
    entry(24, 'Trash excluded in Gmail', {
      folder: 'Trash',
      labels: ['TRASH'],
      expected: {
        body: null,
        normalized: null,
        note: 'Gmail excludes new trash; Apple folder alone is not deletion authority.',
      },
    }),
    entry(25, 'second account', { account: 'b' }),
    entry(26, 'same RFC ID across accounts', { account: 'b', rfcId: '<duplicate@fixture.test>' }),
    entry(27, 'empty attachment', { part: mixed(plain(), file(Buffer.alloc(0), 'empty.bin')) }),
    entry(28, '64 MiB attachment', {
      part: mixed(plain(), file(large ? Buffer.alloc(64 * 1024 * 1024, 0xa5) : Buffer.alloc(0), 'large-64MiB.bin')),
      expected: {
        body: 'Hello fixture.',
        normalized: 'Hello fixture.',
        note: 'Materialize with large=true; require exactly 67108864 attachment bytes.',
      },
    }),
    entry(29, 'two attachments same filename', {
      part: mixed(plain(), file(Buffer.from('one'), 'same.bin'), file(Buffer.from('two'), 'same.bin')),
    }),
    entry(30, 'attached RFC822', {
      part: mixed(plain(), {
        type: 'message/rfc822',
        text: 'From: inner@fixture.test\r\nSubject: Inner\r\n\r\nInner body',
        filename: 'forward.eml',
        disposition: 'attachment',
        transfer: 'base64',
      }),
    }),
    entry(
      31,
      'HTML unsafe markup',
      { part: html('<p>Safe</p><script>alert(1)</script>') },
      '<p>Safe</p><script>alert(1)</script>',
      'Safe',
    ),
    entry(
      32,
      'HTML unsafe URL',
      { part: html('<a href="javascript:alert(1)">Safe</a>') },
      '<a href="javascript:alert(1)">Safe</a>',
      'Safe',
    ),
    entry(
      33,
      'HTML external tracking image',
      { part: html('<p>Safe</p><img src="https://tracker.invalid/p" width="1" height="1">') },
      '<p>Safe</p><img src="https://tracker.invalid/p" width="1" height="1">',
      'Safe',
    ),
    entry(34, 'Unicode subject', { headers: [{ name: 'Subject', value: '会議 café' }] }),
    entry(35, 'encoded-word subject', { headers: [{ name: 'Subject', value: '=?UTF-8?B?Y2Fmw6k=?=' }] }),
    entry(36, 'folded header', { headers: [{ name: 'X-Folded', value: 'one\r\n two' }] }),
    entry(37, 'empty header value', { headers: [{ name: 'X-Empty', value: '' }] }),
    entry(38, 'repeated recipient role', {
      headers: [
        { name: 'Cc', value: 'fixture-copy@gmail.com' },
        { name: 'Cc', value: 'fixture-copy@gmail.com' },
      ],
    }),
    entry(39, 'thread references', {
      headers: [
        { name: 'In-Reply-To', value: '<case-1@fixture.test>' },
        { name: 'References', value: '<case-1@fixture.test> <case-2@fixture.test>' },
      ],
    }),
    entry(40, 'work context with equal received timestamp', {
      headers: [
        { name: 'From', value: 'Worker <sender@work.test>' },
        { name: 'To', value: 'recipient@work.test' },
      ],
    }),
    entry(41, 'ambiguous context and null thread provenance', {
      headers: [
        { name: 'X-Provenance', value: '0' },
        { name: 'Cc', value: 'copy@work.test' },
      ],
    }),
    entry(42, 'plain whitespace', { part: plain('  spaced  \n\nsecond') }, '  spaced  \n\nsecond', 'spaced\n\nsecond'),
    entry(43, 'invisible text', { part: plain('Hello\u200b fixture.') }, 'Hello\u200b fixture.', 'Hello fixture.'),
    entry(44, 'multiple inline text sections', {
      part: mixed(plain('First.'), plain('Second.')),
      expected: {
        body: 'First.',
        normalized: 'First.',
        note: 'Selected first section must be marked partial, not complete.',
      },
    }),
    entry(45, 'Apple partial local file', {
      local: 'partial',
      expected: {
        body: 'Hello fixture.',
        normalized: 'Hello fixture.',
        note: 'Apple partial file availability is independent of complete upstream MIME.',
      },
    }),
    entry(46, 'Apple not downloaded', {
      local: 'missing',
      expected: {
        body: null,
        normalized: null,
        note: 'Apple body is not-downloaded; upstream has a complete message.',
      },
    }),
    entry(47, 'Apple local-only message', {
      local: 'local-only',
      expected: {
        body: 'Hello fixture.',
        normalized: 'Hello fixture.',
        note: 'Do not insert into IMAP/Gmail; direct NC cannot acquire local-only mail.',
      },
    }),
    entry(48, 'malformed multipart boundary', {
      part: { type: 'multipart/mixed', text: 'unterminated body without declared boundary' },
      expected: {
        body: null,
        normalized: null,
        note: 'Malformed MIME must not be claimed complete; transport parsing differences are findings.',
      },
    }),
  ];
}
export function bytes(part: Part): Buffer {
  return part.bytes ?? Buffer.from(part.text ?? '', 'utf8');
}
export function attachmentDigests(c: MailCase): Array<{ part: string; bytes: number; sha256: string }> {
  const result: Array<{ part: string; bytes: number; sha256: string }> = [];
  function visit(p: Part, key: string): void {
    if (p.filename) {
      const b = bytes(p);
      result.push({ part: key, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') });
    } else p.children?.forEach((child, i) => visit(child, `${key}.${i + 1}`));
  }
  visit(c.part, 'root');
  return result;
}
export function caseHeaders(c: MailCase): { name: string; value: string }[] {
  return [
    ...(!c.headers.some((h) => h.name === 'From')
      ? [{ name: 'From', value: 'Sender <fixture-sender@gmail.com>' }]
      : []),
    ...(!c.headers.some((h) => h.name === 'To') ? [{ name: 'To', value: `fixture-${c.account}@gmail.com` }] : []),
    ...(!c.headers.some((h) => h.name === 'Subject') ? [{ name: 'Subject', value: c.id }] : []),
    ...(c.rfcId ? [{ name: 'Message-ID', value: c.rfcId }] : []),
    ...(c.sent ? [{ name: 'Date', value: c.sent }] : []),
    { name: 'MIME-Version', value: '1.0' },
    { name: 'X-Brief-Case', value: c.id },
    ...c.headers,
  ];
}
export function mime(c: MailCase): Buffer {
  function render(p: Part, key: string): string {
    const boundary = `brief-${c.id}-${key}`;
    const headers = [
      `Content-Type: ${p.type}${p.children ? `; boundary="${boundary}"` : ''}${p.charset ? `; charset=${p.charset}` : ''}`,
      ...(p.disposition
        ? [`Content-Disposition: ${p.disposition}${p.filename ? `; filename="${p.filename}"` : ''}`]
        : []),
      ...(p.contentId ? [`Content-ID: ${p.contentId}`] : []),
    ];
    if (p.children)
      return (
        headers.join('\r\n') +
        '\r\n\r\n' +
        p.children.map((child, i) => `--${boundary}\r\n${render(child, `${key}-${i + 1}`)}\r\n`).join('') +
        `--${boundary}--\r\n`
      );
    const transfer = p.transfer ?? 'base64';
    headers.push(`Content-Transfer-Encoding: ${transfer}`);
    const b = bytes(p);
    const body =
      transfer === 'base64'
        ? (b
            .toString('base64')
            .match(/.{1,76}/g)
            ?.join('\r\n') ?? '')
        : transfer === 'quoted-printable'
          ? [...b].map((n) => `=${n.toString(16).padStart(2, '0').toUpperCase()}`).join('')
          : b.toString('utf8');
    return headers.join('\r\n') + '\r\n\r\n' + body;
  }
  return Buffer.from(
    caseHeaders(c)
      .map((h) => `${h.name}: ${h.value}`)
      .join('\r\n') +
      '\r\n' +
      render(c.part, 'root'),
    'utf8',
  );
}
