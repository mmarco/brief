/**
 * The fixture Gmail web app (add-browser-session-sources D10). It serves the shapes that the Gmail browser client
 * reads, from a mailbox in memory, on the fixture page server's `mail.google.localhost` host:
 *
 * - `GET /mail/u/?authuser=<address>` sends the visitor to `/mail/u/0/`, as Gmail does.
 * - `GET /mail/u/<n>/` is the app page. Its `GLOBALS` hold the `ik` key and the address. Its script makes a detail
 *   call on load, as the real app does, with the session header that only the page knows. A search route
 *   (`#search/<q>`, `#search/<q>/p<n>`) makes the app's own list call.
 * - `POST /sync/u/<n>/i/bv` is the thread list for a search, `POST /sync/u/<n>/i/fd` the thread details. With an
 *   array body they have the real web app's form (seen on a real account on 2026-12-06, `GMAIL_SYNC` in
 *   `../shapes.ts`): fields by position, sync ids (`msg-f:<decimal>`, `thread-f:<decimal>`), sync labels (`^i`, `^u`)
 *   and the hex ids at fixed positions. With an object body they keep the compose run's fixture design (drafts, the
 *   Sent check), until compose is proven on a real account.
 * - `GET /mail/u/<n>/?ui=2&ik=<ik>&view=att&th=<message id>&attid=0&disp=comp&safe=1&zw` is the raw message.
 * - `POST /sync/u/<n>/i/s` is the sync call that changes state (mark as read and the like). A read never makes it;
 *   the fixture records it and applies `markRead`, so a test sees any change.
 *
 * A signed-out mailbox sends the app page to the sign-in host and refuses the data calls with 401.
 */
import { randomBytes } from 'node:crypto';
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import { composeScript, type ComposeLayout } from './compose/composeUi';

export interface GmailWebMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: number;
  snippet: string;
  /** The RFC 822 message, with CRLF line ends. */
  raw: string;
  /** The message's files, which a forward carries. */
  files?: ReadonlyArray<{ filename: string; type: string; bytes: Buffer }>;
  /** The sync id of a message that a draft started (`msg-a:r<decimal>`). Default: `msg-f:` and the decimal of `id`. */
  syncId?: string;
  /** The sync id of a thread that a draft started (`thread-a:r<decimal>`). Default: `thread-f:` of `threadId`. */
  threadSync?: string;
}

/** A Gmail draft of the fixture mailbox (task 5.2). Gmail holds it as a message with the DRAFT label too. */
export interface GmailWebDraft {
  /** The browser writer's draft id: the draft's and the thread's sync ids (`r-1_ar-2`). */
  draftId: string;
  draftSync: string;
  threadSync: string;
  messageId: string;
  threadId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: Array<{ filename: string; mimeType: string; data: string }>;
  inReplyTo: string | null;
  references: string[];
  messageIdHeader: string;
}

/**
 * What the send call of the compose form does: `ok` sends; `lost` answers but no Sent message appears; `held` sends,
 * but its Sent message appears only at `releaseHeldSends` (Gmail sent it, Brief did not see it in time).
 */
export type GmailWebSendOutcome = 'ok' | 'lost' | 'held';

export interface RawMessageInput {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  inReplyTo?: string | null;
  references?: readonly string[];
  subject: string;
  date: Date;
  messageId: string;
  text?: string;
  html?: string;
  attachments?: ReadonlyArray<{ filename: string; type: string; bytes: Buffer }>;
}

const CRLF = '\r\n';

function base64Lines(bytes: Buffer): string {
  return (bytes.toString('base64').match(/.{1,76}/g) ?? ['']).join(CRLF);
}

/** A small RFC 822 message: text or HTML or both, and files as base64 parts. */
export function rawMessage(m: RawMessageInput): string {
  const head = [
    `From: ${m.from}`,
    `To: ${m.to}`,
    ...(m.cc ? [`Cc: ${m.cc}`] : []),
    ...(m.bcc ? [`Bcc: ${m.bcc}`] : []),
    `Subject: ${m.subject}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    ...(m.references?.length ? [`References: ${m.references.join(' ')}`] : []),
    `Date: ${m.date.toUTCString()}`,
    `Message-ID: ${m.messageId}`,
    'MIME-Version: 1.0',
  ];
  const textPart = (type: string, body: string): string =>
    [
      `Content-Type: ${type}; charset="UTF-8"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(Buffer.from(body)),
    ].join(CRLF);
  const alternatives: string[] = [];
  if (m.text !== undefined) alternatives.push(textPart('text/plain', m.text));
  if (m.html !== undefined) alternatives.push(textPart('text/html', m.html));
  const multipart = (subtype: string, boundary: string, parts: readonly string[]): string =>
    [
      `Content-Type: multipart/${subtype}; boundary="${boundary}"`,
      '',
      ...parts.map((p) => `--${boundary}${CRLF}${p}`),
      `--${boundary}--`,
      '',
    ].join(CRLF);
  let body =
    alternatives.length > 1
      ? multipart('alternative', 'alt-b0', alternatives)
      : (alternatives[0] ?? textPart('text/plain', ''));
  const files = m.attachments ?? [];
  if (files.length > 0)
    body = multipart('mixed', 'mix-b0', [
      body,
      ...files.map((f) =>
        [
          `Content-Type: ${f.type}; name="${f.filename}"`,
          `Content-Disposition: attachment; filename="${f.filename}"`,
          'Content-Transfer-Encoding: base64',
          '',
          base64Lines(f.bytes),
        ].join(CRLF),
      ),
    ]);
  return `${head.join(CRLF)}${CRLF}${body}`;
}

/** The bytes of the fixture PDF attachment. */
export const FIXTURE_PDF_BYTES = Buffer.concat([
  Buffer.from('%PDF-1.4\n'),
  Buffer.from([0, 1, 2, 250, 251, 252]),
  Buffer.from('\n%%EOF\n'),
]);

/** The default mailbox: 1 unread message, 1 HTML message with a PDF, 1 sent message, 1 muted thread. */
export function defaultGmailWebMailbox(email: string, now: number): GmailWebMessage[] {
  const at = (minutes: number): Date => new Date(now - minutes * 60_000);
  const message = (
    id: string,
    threadId: string,
    labelIds: string[],
    minutes: number,
    snippet: string,
    input: Omit<RawMessageInput, 'date' | 'messageId'>,
  ): GmailWebMessage => ({
    id,
    threadId,
    labelIds,
    internalDate: at(minutes).getTime(),
    snippet,
    raw: rawMessage({ ...input, date: at(minutes), messageId: `<${id}@fixture.example>` }),
  });
  const withFiles = (m: GmailWebMessage, files: GmailWebMessage['files']): GmailWebMessage => ({
    ...m,
    ...(files ? { files } : {}),
  });
  return [
    message('18c0000000000001', '18c0000000000001', ['INBOX', 'UNREAD'], 30, 'Are we still on for Friday?', {
      from: 'Ana Silva <ana@example.com>',
      to: email,
      subject: 'Friday',
      text: 'Are we still on for Friday?',
    }),
    withFiles(
      message('18c0000000000002', '18c0000000000002', ['INBOX'], 90, 'The report is attached.', {
        from: 'Ben Ode <ben@example.org>',
        to: email,
        cc: 'Cy <cy@example.org>',
        subject: 'Quarterly report',
        text: 'The report is attached.',
        html: '<p>The report is <b>attached</b>.</p>',
        attachments: [{ filename: 'report.pdf', type: 'application/pdf', bytes: FIXTURE_PDF_BYTES }],
      }),
      [{ filename: 'report.pdf', type: 'application/pdf', bytes: FIXTURE_PDF_BYTES }],
    ),
    message('18c0000000000003', '18c0000000000002', ['SENT'], 60, 'Thanks, Ben.', {
      from: email,
      to: 'Ben Ode <ben@example.org>',
      subject: 'Re: Quarterly report',
      text: 'Thanks, Ben.',
    }),
    message('18c0000000000004', '18c0000000000004', ['INBOX', 'MUTED'], 120, 'Weekly digest', {
      from: 'Digest <digest@example.net>',
      to: email,
      subject: 'Weekly digest',
      text: 'Weekly digest',
    }),
  ];
}

/**
 * The mailbox of a second fixture identity (tasks 6.7 and 6.8): 2 messages that name the account, with ids and
 * subjects that the default mailbox does not have, so a test can tell the two accounts' lists apart.
 */
export function secondGmailWebMailbox(email: string, now: number): GmailWebMessage[] {
  const at = (minutes: number): Date => new Date(now - minutes * 60_000);
  const message = (id: string, minutes: number, subject: string, labelIds: string[]): GmailWebMessage => ({
    id,
    threadId: id,
    labelIds,
    internalDate: at(minutes).getTime(),
    snippet: subject,
    raw: rawMessage({
      from: 'Dee Work <dee@example.com>',
      to: email,
      subject,
      text: `${subject} for ${email}`,
      date: at(minutes),
      messageId: `<${id}@fixture.example>`,
    }),
  });
  return [
    message('18e0000000000001', 20, `Standup notes for ${email}`, ['INBOX', 'UNREAD']),
    message('18e0000000000002', 80, `Budget review for ${email}`, ['INBOX']),
  ];
}

/**
 * A message that a spec adds to a fixture mailbox (`__briefBrowserFixture.addGmailMessage`, task 17.1). Fields a spec
 * leaves out take the second mailbox's form: from Dee, to the account, the subject as its text, in its own thread, in
 * the Inbox, now.
 */
export interface AddedGmailMessage {
  id: string;
  subject: string;
  from?: string;
  to?: string;
  cc?: string;
  /** The text part. Default: the subject, unless `html` is given (then the message has only its HTML part). */
  text?: string;
  /** An HTML part (a designed email, a formatted body). */
  html?: string;
  /** The list preview. Default: the text, else the subject. */
  snippet?: string;
  /** Files as base64, sent as attachment parts of the raw message. */
  files?: ReadonlyArray<{ filename: string; type: string; base64: string }>;
  threadId?: string;
  labelIds?: string[];
  minutesAgo?: number;
}

/** The fixture message of `AddedGmailMessage` in the mailbox of `email`, at `now`. */
export function addedGmailMessage(email: string, o: AddedGmailMessage, now: number): GmailWebMessage {
  const date = new Date(now - (o.minutesAgo ?? 0) * 60_000);
  const text = o.text ?? (o.html === undefined ? o.subject : undefined);
  const files = (o.files ?? []).map((f) => ({
    filename: f.filename,
    type: f.type,
    bytes: Buffer.from(f.base64, 'base64'),
  }));
  return {
    id: o.id,
    threadId: o.threadId ?? o.id,
    labelIds: o.labelIds ?? ['INBOX'],
    internalDate: date.getTime(),
    snippet: o.snippet ?? text ?? o.subject,
    raw: rawMessage({
      from: o.from ?? 'Dee Work <dee@example.com>',
      to: o.to ?? email,
      ...(o.cc ? { cc: o.cc } : {}),
      subject: o.subject,
      ...(text !== undefined ? { text } : {}),
      ...(o.html !== undefined ? { html: o.html } : {}),
      ...(files.length > 0 ? { attachments: files } : {}),
      date,
      messageId: `<${o.id}@fixture.example>`,
    }),
    ...(files.length > 0 ? { files } : {}),
  };
}

/**
 * Whether a request to the fixture Gmail reads mail: a list or detail sync call, or a raw message. The app page and
 * the state-changing sync call are no reads. A spec slows these to keep an import running (task 17.1).
 */
export function isGmailReadCall(method: string, path: string): boolean {
  const url = new URL(path, 'http://fixture.invalid');
  if (method === 'POST') return /^\/sync\/u\/\d+\/i\/(bv|fd)$/.test(url.pathname);
  return method === 'GET' && /^\/mail\/u\/\d+\/$/.test(url.pathname) && url.searchParams.get('view') === 'att';
}

export type GmailWebMalformed = 'list' | 'detail' | 'globals' | 'raw' | null;

/**
 * A fault of 1 message, for the item resilience suite (make-source-imports-resilient 4.1). `html`: the raw download
 * answers an HTML page. `server-error`: the raw download answers 503 for ever. `list-entry`: the message's entry in a
 * list answer has another form. `not-a-message`: the raw download answers text that is not a message. `thread-entry`:
 * the entry of the message's thread in a list answer has another form (it lists no message), and the detail read of
 * that thread answers a message of another form. `no-id`: the message's entry in a list answer has no id at all.
 */
export type GmailWebMessageFault = 'html' | 'server-error' | 'list-entry' | 'not-a-message' | 'thread-entry' | 'no-id';

export interface GmailWebFixtureOptions {
  email: string;
  name?: string;
  messages?: GmailWebMessage[];
  /** Whether the account's session is signed in. Default: a fixture switch, on. */
  signedIn?: () => boolean;
  /**
   * The signed-in identity, from the shared sign-in fixture in fixture mode. When given, it decides whether the page
   * is signed in and which address the page shows.
   */
  identity?: () => { email?: string; name?: string } | undefined;
  /** The fixture's own page size: of the object-body list, and of the `sections` list form. Default 25. */
  pageSize?: number;
  /**
   * The form of the list answer (`GMAIL_SYNC` in `../shapes.ts`): `top` (default) pages by page number and the asked
   * page size; `sections` keeps its own page size and pages by the cursor of the previous answer, as the real app
   * answers for some accounts.
   */
  listForm?: 'top' | 'sections';
  /** A mailbox that an earlier `snapshot()` saved: its messages, drafts, ids and counters replace the defaults. */
  state?: GmailWebState;
}

/**
 * The mailbox as JSON (e2e specs that restart the app keep it in a file, task 17.1): the messages with their files as
 * base64, the drafts, the next id, and the counters of the calls that changed it.
 */
export interface GmailWebState {
  messages: Array<
    Omit<GmailWebMessage, 'files'> & { files?: Array<{ filename: string; type: string; bytes: string }> }
  >;
  drafts: GmailWebDraft[];
  seq: number;
  sendCalls: number;
  stateChanges: number;
  writes: string[];
  labelChanges: string[];
}

/** A draft that Gmail holds before Brief reads it (a draft made on another device). */
export interface GmailWebDraftInput {
  /** `msg-a:r<decimal>`. */
  draftSync: string;
  /** `thread-a:r<decimal>`. */
  threadSync: string;
  /** The hex id of the draft's message. */
  messageId: string;
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html: string;
}

export interface GmailWebFixture {
  route: FixtureRoute;
  setSignedIn(signedIn: boolean): void;
  /**
   * Gives a data call another form. `fromPage`: a malformed list answers its pages from this page number on in
   * another form, and the pages before it as usual (default 0).
   */
  setMalformed(kind: GmailWebMalformed, o?: { fromPage?: number }): void;
  /** Gives 1 message a fault. null heals it: the message then answers as usual. */
  setMessageFault(id: string, fault: GmailWebMessageFault | null): void;
  /** Every later data call answers this status until it is set to null. */
  setFailure(status: number | null): void;
  add(message: GmailWebMessage): void;
  /** The message disappears: `raw` keeps it in the list and drops its details and raw message, `all` drops it. */
  hide(id: string, how: 'raw' | 'all'): void;
  labels(id: string): readonly string[];
  /** The calls the fixture answered, as `METHOD /path` without the query. */
  calls(): readonly string[];
  /** How many state-changing sync calls (`/sync/u/0/i/s`) reached the fixture. */
  stateChanges(): number;
  /** The action of each state-changing sync call, in order. */
  writes(): readonly string[];
  drafts(): readonly GmailWebDraft[];
  /** How many send calls the compose form made. */
  sendCalls(): number;
  message(id: string): GmailWebMessage | undefined;
  /** Every message with the SENT label. */
  sent(): readonly GmailWebMessage[];
  setLayout(layout: ComposeLayout): void;
  /** The compose form shows this recipient beside the draft's own in `field` (default `to`), or none. */
  setComposeExtraRecipient(address: string | null, field?: 'to' | 'cc' | 'bcc'): void;
  setSendDisabled(disabled: boolean): void;
  setSendOutcome(outcome: GmailWebSendOutcome): void;
  /** The Sent messages of the `held` sends appear; returns how many. */
  releaseHeldSends(): number;
  /** Every later draft save of the compose form answers 500 with provider text and saves nothing. */
  failNextSave(): void;
  /** The next label change answers 200 without changing a label. */
  ignoreNextLabelChange(): void;
  /** The next `count` state-changing sync calls answer 429 and change nothing. */
  throttleNextWrites(count: number): void;
  /** Each label change that reached the fixture, as `+LABEL <id>` and `-LABEL <id>`, also an ignored one. */
  labelChanges(): readonly string[];
  /** A label change made outside Brief (in Gmail or on another device). False when the message is not held. */
  changeLabels(id: string, add: readonly string[], remove: readonly string[]): boolean;
  /** A draft made outside Brief. */
  addDraft(input: GmailWebDraftInput): GmailWebDraft;
  /** A draft edited outside Brief: a new message id and the new text. False when the draft is not held. */
  reviseDraft(draftId: string, change: { text: string; html?: string }): boolean;
  /** A draft deleted outside Brief. False when the draft is not held. */
  removeDraft(draftId: string): boolean;
  /** The mailbox as JSON, for `GmailWebFixtureOptions.state`. */
  snapshot(): GmailWebState;
  readonly ik: string;
}

const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });
const json = (value: unknown, status = 200): FixtureReply => ({
  status,
  type: 'application/json',
  body: JSON.stringify(value),
});
const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The sync label of each Gmail API label of the fixture (`SYNC_LABELS` in reverse; `MUTED` is the mute mark). */
const SYNC_LABEL_OF: Readonly<Record<string, string>> = {
  INBOX: '^i',
  UNREAD: '^u',
  STARRED: '^t',
  SENT: '^f',
  DRAFT: '^r',
  SPAM: '^s',
  TRASH: '^k',
  IMPORTANT: '^io_im',
  MUTED: '^g',
  CATEGORY_PERSONAL: '^smartlabel_personal',
  CATEGORY_PROMOTIONS: '^smartlabel_promo',
};
const syncLabels = (m: GmailWebMessage): string[] => ['^all', ...m.labelIds.map((l) => SYNC_LABEL_OF[l] ?? l)];
const syncMessageId = (hex: string): string => `msg-f:${BigInt(`0x${hex}`).toString(10)}`;
const syncThreadId = (hex: string): string => `thread-f:${BigInt(`0x${hex}`).toString(10)}`;
const filled = (length: number, set: Record<number, unknown>): unknown[] => {
  const out: unknown[] = Array.from({ length }, () => null);
  for (const [index, value] of Object.entries(set)) out[Number(index)] = value;
  return out;
};
/**
 * A message of a list answer: 90 fields. `list-entry`: the receive time has another form. `no-id`: the entry has no
 * sync id and no hex id.
 */
const listMessage = (m: GmailWebMessage, fault?: GmailWebMessageFault): unknown[] =>
  filled(90, {
    0: fault === 'no-id' ? null : (m.syncId ?? syncMessageId(m.id)),
    6: fault === 'list-entry' ? 'changed' : m.internalDate,
    9: m.snippet,
    10: syncLabels(m),
    17: m.internalDate,
    55: fault === 'no-id' ? null : m.id,
  });
/** A message of a detail answer's thread: 45 fields. */
const detailMessage = (m: GmailWebMessage): unknown[] =>
  filled(45, { 0: m.syncId ?? syncMessageId(m.id), 2: m.internalDate, 3: syncLabels(m), 15: m.internalDate, 27: m.id });
/** The thread sync id of a message. */
const threadSyncOf = (m: GmailWebMessage): string => m.threadSync ?? syncThreadId(m.threadId);

function appPage(o: { email: string; name: string; ik: string; xsrf: string; compose: string }): string {
  const globals = Array.from({ length: 11 }, () => null as string | null);
  globals[9] = o.ik;
  globals[10] = o.email;
  return `<!doctype html><title>Gmail</title><link rel="icon" href="data:,">
<a aria-label="Google Account: ${escapeHtml(o.name)}&#10;(${escapeHtml(o.email)})" href="/SignOutOptions">A</a>
<nav aria-expanded="true">Inbox</nav>
<div role="main"><table id="threads"></table></div>
<script>
var GLOBALS = ${JSON.stringify(globals)};
// The web app's own session header. It exists only in this page, as Gmail's does.
const XSRF = ${JSON.stringify(o.xsrf)};
// The sync calls of the account this page shows (\`/mail/u/<n>/\`).
const SYNC = '/sync/u/' + ((/^\\/mail\\/u\\/(\\d+)\\//.exec(location.pathname) || [])[1] || '0') + '/i/';
const post = (kind, body) =>
  fetch(SYNC + kind + '?hl=en&c=' + Math.floor(Math.random() * 1e6), {
    method: 'POST',
    headers: { 'x-framework-xsrf-token': XSRF, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());
// On load the real app has its inbox in the page and makes detail calls (\`fd\`) for the listed threads.
post('fd', [[], 2]).catch(() => undefined);
// A search route lists threads with the app's own list call (\`bv\`); it opens none.
addEventListener('hashchange', () => {
  // A form or a thread opened from the list keeps the list (\`#search/<q>?compose=…\`, \`#search/<q>/<thread>\`).
  if (/\\?compose=/.test(location.hash)) return;
  const m = /^#search\\/([^/]*)(?:\\/p(\\d+))?$/.exec(location.hash);
  if (!m) return;
  const q = decodeURIComponent(m[1].replace(/\\+/g, ' '));
  const request = Array.from({ length: 33 }, () => null);
  const paging = Array.from({ length: 21 }, () => null);
  Object.assign(paging, { 0: 1, 1: 0, 2: 0, 5: 0, 6: 1, 9: 1, 12: 1 });
  Object.assign(request, { 0: 79, 1: 51, 3: q, 4: Array.from({ length: 27 }, () => null), 5: 'view-' + Math.random().toString(36).slice(2, 10), 6: 1, 7: Date.now(), 9: m[2] ? Number(m[2]) - 1 : 0, 15: paging });
  post('bv', [request, null, [0, 5, null, null, 1, 1, 1]]).then((list) => {
    window.__renderRows(list[2] || (list[19] && list[19][0] && list[19][0][1]) || []);
  }).catch(() => undefined);
});
${o.compose}
</script>`;
}

const HEADER_RE = /^Message-ID:[ \t]*(\S+)/im;
/** The RFC Message-ID header of a raw message. */
export function messageIdHeaderOf(raw: string): string | null {
  return HEADER_RE.exec(raw.split(/\r?\n\r?\n/)[0] ?? '')?.[1] ?? null;
}

/**
 * The search operators that the fixture understands: after:<seconds>, -in:spam, -in:trash, in:inbox, in:sent,
 * in:anywhere, is:muted, has:attachment, rfc822msgid:<Message-ID> and subject:(<words>) (every word in the subject).
 */
function matches(m: GmailWebMessage, q: string): boolean {
  for (const [, words] of q.matchAll(/subject:\(([^)]*)\)/g)) {
    const subject = (/^Subject: (.*)$/m.exec(m.raw)?.[1] ?? '').toLowerCase();
    if (
      !(words ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .every((word) => subject.includes(word))
    )
      return false;
  }
  for (const term of q
    .replace(/subject:\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter(Boolean)) {
    const after = /^after:(\d+)$/.exec(term);
    if (after) {
      if (m.internalDate <= Number(after[1]) * 1000) return false;
    } else if (term === '-in:spam') {
      if (m.labelIds.includes('SPAM')) return false;
    } else if (term === '-in:trash') {
      if (m.labelIds.includes('TRASH')) return false;
    } else if (term === 'in:inbox') {
      if (!m.labelIds.includes('INBOX')) return false;
    } else if (term === 'is:muted') {
      if (!m.labelIds.includes('MUTED')) return false;
    } else if (term === 'in:sent') {
      if (!m.labelIds.includes('SENT')) return false;
    } else if (term === 'in:drafts') {
      if (!m.labelIds.includes('DRAFT')) return false;
    } else if (term === 'has:attachment') {
      if (!m.files?.length) return false;
    } else if (term === 'in:anywhere') {
      // Spam and trash too: no filter.
    } else if (term.startsWith('rfc822msgid:')) {
      // Gmail finds the Message-ID with or without its angle brackets.
      const wanted = term.slice('rfc822msgid:'.length).replace(/^<|>$/g, '');
      if ((messageIdHeaderOf(m.raw) ?? '').replace(/^<|>$/g, '') !== wanted) return false;
    } else return false;
  }
  return true;
}

export function createGmailWebFixture(o: GmailWebFixtureOptions): GmailWebFixture {
  const messages = new Map<string, GmailWebMessage>();
  const restored = o.state?.messages.map(({ files, ...rest }): GmailWebMessage => ({
    ...rest,
    ...(files ? { files: files.map((f) => ({ ...f, bytes: Buffer.from(f.bytes, 'base64') })) } : {}),
  }));
  for (const m of restored ?? o.messages ?? defaultGmailWebMailbox(o.email, Date.now()))
    messages.set(m.id, structuredClone(m));
  const ik = randomBytes(5).toString('hex');
  const xsrf = `xsrf-${randomBytes(12).toString('hex')}`;
  const pageSize = o.pageSize ?? 25;
  const sections = o.listForm === 'sections';
  /** The cursors that `sections` answers gave, with the place where each next page starts. */
  const cursors = new Map<string, number>();
  let signedIn = true;
  let malformed: GmailWebMalformed = null;
  /** The first list page that a malformed list answers in another form. */
  let malformedFromPage = 0;
  const faults = new Map<string, GmailWebMessageFault>();
  let failure: number | null = null;
  let stateChanges = o.state?.stateChanges ?? 0;
  const writes: string[] = [...(o.state?.writes ?? [])];
  const labelChanges: string[] = [...(o.state?.labelChanges ?? [])];
  const drafts = new Map<string, GmailWebDraft>((o.state?.drafts ?? []).map((d) => [d.draftSync, structuredClone(d)]));
  let seq = o.state?.seq ?? 0x100;
  let layout: ComposeLayout = 'visible';
  let extraRecipient: string | null = null;
  let extraField: 'to' | 'cc' | 'bcc' = 'to';
  let sendDisabled = false;
  let sendOutcome: GmailWebSendOutcome = 'ok';
  let sendCalls = o.state?.sendCalls ?? 0;
  /** The Sent messages of `held` sends, until `releaseHeldSends`. */
  const heldSends: GmailWebMessage[] = [];
  let failSave = false;
  let ignoreLabels = false;
  let throttled = 0;
  const nextId = (): string => `18d${(++seq).toString(16).padStart(13, '0')}`;
  const rawGone = new Set<string>();
  const calls: string[] = [];
  const isSignedIn = (): boolean =>
    o.identity ? o.identity() !== undefined && signedIn : o.signedIn ? o.signedIn() : signedIn;
  const shown = (): { email: string; name: string } => {
    const who = o.identity?.();
    return { email: who?.email ?? o.email, name: who?.name ?? o.name ?? 'Fixture User' };
  };

  const meta = (m: GmailWebMessage) => ({
    id: m.id,
    threadId: m.threadId,
    labelIds: [...m.labelIds],
    internalDate: String(m.internalDate),
    snippet: m.snippet,
    messageIdHeader: messageIdHeaderOf(m.raw),
  });
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const headerOf = (raw: string, name: string): string =>
    new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(raw.split(/\r?\n\r?\n/)[0] ?? '')?.[1]?.trim() ?? '';
  const addressesOf = (value: string): string[] =>
    value
      .split(',')
      .map((a) => (/<([^>]+)>/.exec(a)?.[1] ?? a).trim())
      .filter((a) => a !== '');
  const draftIdOf = (draftSync: string, threadSync: string): string => {
    const t = /^thread-([a-z]):(.+)$/.exec(threadSync)!;
    return `${draftSync.replace(/^msg-a:/, '')}_${t[1]}${t[2]}`;
  };

  /** The draft's message: Gmail holds a draft as a message with the DRAFT label, a new hex id for each save. */
  function draftMessage(d: GmailWebDraft, internalDate: number): GmailWebMessage {
    const files = d.attachments.map((a) => ({
      filename: a.filename,
      type: a.mimeType,
      bytes: Buffer.from(a.data, 'base64'),
    }));
    return {
      id: d.messageId,
      threadId: d.threadId,
      labelIds: ['DRAFT'],
      internalDate,
      snippet: d.text.slice(0, 100),
      syncId: d.draftSync,
      threadSync: d.threadSync,
      raw: rawMessage({
        from: shown().email,
        to: d.to.join(', '),
        ...(d.cc.length ? { cc: d.cc.join(', ') } : {}),
        ...(d.bcc.length ? { bcc: d.bcc.join(', ') } : {}),
        subject: d.subject,
        date: new Date(internalDate),
        messageId: d.messageIdHeader,
        inReplyTo: d.inReplyTo,
        references: d.references,
        text: d.text,
        ...(d.html ? { html: d.html } : {}),
        attachments: files,
      }),
      files,
    };
  }

  /**
   * A save of the compose form (`draft.save`): a new draft, a reply, a forward or an update of a held draft. The answer
   * has the real form (2026-12-06): the thread with its sync id at `[3]` and its messages at `[4]`, each message with
   * its sync id at `[0]`, its labels at `[10]` and its hex id at `[55]`.
   */
  function saveDraft(input: Record<string, unknown>): FixtureReply {
    const draftSync = typeof input.draftSync === 'string' ? input.draftSync : '';
    if (!/^msg-a:r-?\d+$/.test(draftSync)) return json({ error: 'bad draft' }, 400);
    if (failSave)
      return json({ error: `Backend Error for ${list(input.to).join(',')}: ${String(input.subject)}` }, 500);
    const held = drafts.get(draftSync);
    const parentId =
      typeof input.replyTo === 'string' ? input.replyTo : typeof input.forwardOf === 'string' ? input.forwardOf : null;
    const parent = held ? undefined : parentId ? messages.get(parentId) : undefined;
    if (parentId && !held && !parent) return json({ error: 'message not found' }, 404);
    const files = Array.isArray(input.attachments)
      ? (input.attachments as Array<Record<string, unknown>>).map((a) => ({
          filename: String(a.filename),
          mimeType: String(a.mimeType),
          data: String(a.data),
        }))
      : (held?.attachments ?? []);
    const messageId = nextId();
    const parentSubject = parent ? headerOf(parent.raw, 'Subject') : '';
    const parentHeader = parent ? messageIdHeaderOf(parent.raw) : null;
    const answer = typeof input.replyTo === 'string';
    const threadSync = held?.threadSync ?? (parent ? threadSyncOf(parent) : `thread-a:r-${(++seq).toString(10)}`);
    const draft: GmailWebDraft = {
      draftId: draftIdOf(draftSync, threadSync),
      draftSync,
      threadSync,
      messageId,
      threadId: held?.threadId ?? parent?.threadId ?? messageId,
      to: list(input.to),
      cc: list(input.cc),
      bcc: list(input.bcc),
      subject:
        typeof input.subject === 'string'
          ? input.subject
          : (held?.subject ?? (parent ? `${answer ? 'Re' : 'Fwd'}: ${parentSubject}` : '')),
      html: typeof input.html === 'string' ? input.html : '',
      text: typeof input.text === 'string' ? input.text : '',
      attachments: files,
      inReplyTo: held?.inReplyTo ?? (parent && answer ? parentHeader : null),
      references: held?.references ?? (parent && answer && parentHeader ? [parentHeader] : []),
      messageIdHeader: held?.messageIdHeader ?? `<${messageId}@fixture.example>`,
    };
    if (held) messages.delete(held.messageId);
    drafts.set(draftSync, draft);
    const message = draftMessage(draft, Date.now());
    messages.set(message.id, message);
    const thread = filled(25, {
      3: threadSync,
      4: [filled(60, { 0: draftSync, 9: message.snippet, 10: syncLabels(message), 55: messageId })],
      19: draft.threadId,
    });
    return json([
      [[[1, 0, null, Date.now()]]],
      [0, null, null, null, [], [[[threadSync, null, filled(7, { 6: [thread] })], Date.now()]]],
      0,
      Date.now(),
    ]);
  }

  /** The send of the compose form (`draft.send`): the draft's message becomes a SENT message with the same ids. */
  function sendDraft(draftSync: string): FixtureReply {
    sendCalls += 1;
    const draft = drafts.get(draftSync);
    if (!draft) return json({ error: 'draft not found' }, 404);
    if (sendOutcome === 'lost') return json({ ok: true });
    drafts.delete(draftSync);
    messages.delete(draft.messageId);
    const id = nextId();
    const sent = draftMessage({ ...draft, messageId: id }, Date.now());
    if (sendOutcome === 'held') heldSends.push({ ...sent, labelIds: ['SENT'] });
    else messages.set(id, { ...sent, labelIds: ['SENT'] });
    return json({ ok: true });
  }

  /** The page's own read of 1 thread for its thread view and its reopened forms: every message, drafts with fields. */
  function threadView(threadSync: string): FixtureReply {
    const own = [...messages.values()]
      .filter((m) => threadSyncOf(m) === threadSync && !rawGone.has(m.id))
      .sort((a, b) => a.internalDate - b.internalDate);
    return json({
      messages: own.map((m) => {
        const draft = [...drafts.values()].find((d) => d.messageId === m.id);
        return {
          hex: m.id,
          syncId: m.syncId ?? syncMessageId(m.id),
          labels: [...m.labelIds],
          from: addressesOf(headerOf(m.raw, 'From'))[0] ?? '',
          to: addressesOf(headerOf(m.raw, 'To')),
          files: (m.files ?? []).map((f) => ({
            filename: f.filename,
            mimeType: f.type,
            data: Buffer.from(f.bytes).toString('base64'),
          })),
          draft: draft !== undefined,
          ...(draft
            ? { to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, html: draft.html, text: draft.text }
            : {}),
        };
      }),
    });
  }

  /** The real app's list and detail calls, with array bodies and answers (`GMAIL_SYNC`). */
  function arrayCall(kind: string, request: unknown[]): FixtureReply {
    const at = (...path: number[]): unknown =>
      path.reduce<unknown>((v, k) => (Array.isArray(v) ? v[k] : undefined), request);
    if (kind === 'bv') {
      const q = at(0, 3);
      const count = at(0, 1);
      const pageNumber = at(0, 9) ?? 0;
      if (typeof q !== 'string' || typeof count !== 'number' || typeof pageNumber !== 'number')
        return json([3, 'bad request'], 400);
      if (malformed === 'list' && pageNumber >= malformedFromPage) return json([0, null, 'changed']);
      const all = [...messages.values()].filter((m) => matches(m, q)).sort((a, b) => b.internalDate - a.internalDate);
      const threadIds = [...new Set(all.map((m) => m.threadId))];
      // `top`: a page starts at page number × page size, as the real list call's does. `sections`: the fixture's own
      // page size, from the place that the cursor names; without a known cursor, the first page.
      const cursor = at(0, 15, 13);
      const start = sections
        ? pageNumber > 0 && typeof cursor === 'string'
          ? (cursors.get(cursor) ?? 0)
          : 0
        : pageNumber * count;
      const size = sections ? pageSize : count;
      const page = threadIds.slice(start, start + size);
      const threads = page.map((threadId) => {
        // As the real list call: a listed thread holds all its messages, also those that the search does not match.
        const own = [...messages.values()]
          .filter((m) => m.threadId === threadId)
          .sort((a, b) => a.internalDate - b.internalDate);
        const latest = own[own.length - 1]!;
        return [
          filled(25, {
            1: latest.snippet,
            2: latest.internalDate,
            3: threadSyncOf(own[0]!),
            4: own.some((m) => faults.get(m.id) === 'thread-entry')
              ? null
              : own.map((m) => listMessage(m, faults.get(m.id))),
            19: threadId,
          }),
          0,
        ];
      });
      if (sections) {
        const more = start + size < threadIds.length;
        // An opaque cursor with characters that a page token cannot hold as they are.
        const next = `~c/${randomBytes(6).toString('base64')}:${start + size}`;
        cursors.set(next, start + size);
        return json(
          filled(20, {
            0: 0,
            3: threads.length > 0 ? 1 : 0,
            5: 1,
            13: filled(10, { 1: [0, 0], 4: q, 7: [[2], [7, null, null, [null, null, 1]], [3]], 8: next, 9: next }),
            19: [[2, threads.length > 0 ? threads : null, more ? 1 : 0, []]],
          }),
        );
      }
      return json(
        filled(19, {
          0: 0,
          2: threads.length > 0 ? threads : null,
          3: 1,
          5: 1,
          14: [
            threads.map((t) => (t[0] as unknown[])[1]),
            threads.map((t) => [(((t[0] as unknown[])[4] as unknown[][] | null) ?? []).map((m) => m[0])]),
          ],
        }),
      );
    }
    if (kind === 'fd') {
      const asked = Array.isArray(request[0]) ? request[0] : [];
      if (malformed === 'detail') return json([0, [['thread-f:1', [null, [[42]]]]]]);
      const threads = asked.flatMap((entry) => {
        const syncId = Array.isArray(entry) ? entry[0] : undefined;
        const own = [...messages.values()]
          .filter((m) => typeof syncId === 'string' && threadSyncOf(m) === syncId && !rawGone.has(m.id))
          .sort((a, b) => a.internalDate - b.internalDate);
        if (own.length === 0) return [];
        const hex = own[0]!.threadId;
        return [
          [
            syncId,
            [
              filled(21, { 0: syncId, 4: own[own.length - 1]!.internalDate, 16: hex }),
              own.some((m) => faults.get(m.id) === 'thread-entry') ? [[42]] : own.map(detailMessage),
            ],
            own.map((m) => [syncMessageId(m.id), filled(55, { 16: m.internalDate, 34: m.id })]),
            null,
            0,
          ],
        ];
      });
      return json([Date.now(), threads, null, null, [0]]);
    }
    return json([3, 'not found'], 404);
  }

  const route: FixtureRoute = ({ provider, app, method, path, headers, body }) => {
    if (provider !== 'google' || app !== 'mail') return undefined;
    const url = new URL(path, 'http://fixture.invalid');
    calls.push(`${method} ${url.pathname}`);
    const host = String(headers.host ?? '');
    const signIn = `http://${host.replace(/^[^.]+\./, 'signin.')}/signin`;
    const toSignIn: FixtureReply = { status: 302, headers: { location: signIn }, body: '' };
    // Gmail's root sends a visitor to the first account's mailbox.
    if (method === 'GET' && url.pathname === '/')
      return isSignedIn() ? { status: 302, headers: { location: '/mail/u/0/' }, body: '' } : toSignIn;
    if (method === 'GET' && url.pathname === '/mail/u/')
      return isSignedIn() ? { status: 302, headers: { location: '/mail/u/0/' }, body: '' } : toSignIn;
    // The mailbox serves every account number: in fixture mode a dispatcher picks the mailbox of each `/u/<n>/`.
    if (method === 'GET' && /^\/mail\/u\/\d+\/$/.test(url.pathname)) {
      if (!isSignedIn()) return toSignIn;
      if (url.searchParams.get('view') !== 'att')
        return html(
          malformed === 'globals'
            ? '<!doctype html><title>Gmail</title><script>var GLOBALS = "changed";</script>'
            : appPage({
                ...shown(),
                ik,
                xsrf,
                compose: composeScript({ layout, extraRecipient, extraField, disabledSend: sendDisabled }),
              }),
        );
      if (failure !== null) return { status: failure, body: '' };
      if (url.searchParams.get('ik') !== ik) return { status: 400, body: '' };
      const found = messages.get(url.searchParams.get('th') ?? '');
      if (!found || rawGone.has(found.id))
        return { status: 404, type: 'text/html', body: '<!doctype html><title>Not found</title>' };
      const fault = faults.get(found.id);
      if (fault === 'html') return html('<!doctype html><title>Gmail</title><p>Something went wrong.</p>');
      if (fault === 'server-error') return { status: 503, body: '' };
      const notMessage = malformed === 'raw' || fault === 'not-a-message';
      return { type: 'message/rfc822', body: notMessage ? 'not a message' : found.raw };
    }
    const sync = /^\/sync\/u\/\d+\/i\/(.+)$/.exec(url.pathname);
    if (method === 'POST' && sync) {
      if (!isSignedIn() || headers['x-framework-xsrf-token'] !== xsrf) return json({ error: 'unauthorized' }, 401);
      if (failure !== null) return json({ error: 'failure' }, failure);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body) as unknown;
      } catch {
        return json({ error: 'bad request' }, 400);
      }
      const kind = sync[1]!;
      if (Array.isArray(parsed)) return arrayCall(kind, parsed);
      if (parsed === null || typeof parsed !== 'object') return json({ error: 'bad request' }, 400);
      const request = parsed as Record<string, unknown>;
      if (kind === 'bv') {
        const start = typeof request.pageToken === 'string' ? Number(request.pageToken) : 0;
        if (malformed === 'list' && start >= malformedFromPage * pageSize) return json({ threads: 'changed' });
        const q = typeof request.q === 'string' ? request.q : '';
        const all = [...messages.values()].filter((m) => matches(m, q)).sort((a, b) => b.internalDate - a.internalDate);
        const threadIds = [...new Set(all.map((m) => m.threadId))];
        const page = threadIds.slice(start, start + pageSize);
        const next = start + pageSize < threadIds.length ? String(start + pageSize) : undefined;
        return json({
          threads: page.map((threadId) => ({
            threadId,
            messages: all.filter((m) => m.threadId === threadId).map(meta),
          })),
          ...(next ? { nextPageToken: next } : {}),
        });
      }
      if (kind === 'fd' && typeof request.threadView === 'string') return threadView(request.threadView);
      if (kind === 'fd') {
        if (malformed === 'detail') return json({ messages: [{ id: 42 }] });
        const ids = Array.isArray(request.messageIds) ? request.messageIds : [];
        return json({
          messages: ids.flatMap((id) => {
            const m = typeof id === 'string' && !rawGone.has(id) ? messages.get(id) : undefined;
            return m ? [meta(m)] : [];
          }),
        });
      }
      if (kind === 's' && throttled > 0) {
        throttled -= 1;
        return json({ error: 'rate limit' }, 429);
      }
      if (kind === 's') {
        stateChanges += 1;
        writes.push(String(request.action));
        if (request.action === 'draft.save' && typeof request.draft === 'object' && request.draft !== null)
          return saveDraft(request.draft as Record<string, unknown>);
        if (request.action === 'draft.delete' && typeof request.draftSync === 'string') {
          const held = drafts.get(request.draftSync);
          if (held) messages.delete(held.messageId);
          drafts.delete(request.draftSync);
          return json({ ok: true });
        }
        if (request.action === 'draft.send' && typeof request.draftSync === 'string')
          return sendDraft(request.draftSync);
        if (request.action === 'labels.modify' && typeof request.messageId === 'string') {
          const m = messages.get(request.messageId);
          if (!m) return json({ error: 'message not found' }, 404);
          for (const l of list(request.add)) labelChanges.push(`+${l} ${m.id}`);
          for (const l of list(request.remove)) labelChanges.push(`-${l} ${m.id}`);
          if (ignoreLabels) {
            // A successful-looking answer that changed nothing.
            ignoreLabels = false;
            return json({ message: { id: m.id, labelIds: m.labelIds } });
          }
          const add = list(request.add),
            remove = list(request.remove);
          m.labelIds = [...new Set([...m.labelIds.filter((l) => !remove.includes(l)), ...add])];
          return json({ message: { id: m.id, labelIds: m.labelIds } });
        }
        if (request.action === 'markRead' && Array.isArray(request.ids))
          for (const id of request.ids) {
            const m = typeof id === 'string' ? messages.get(id) : undefined;
            if (m) m.labelIds = m.labelIds.filter((l) => l !== 'UNREAD');
          }
        return json({ ok: true });
      }
    }
    return { status: 404, body: 'not found' };
  };

  return {
    route,
    setSignedIn: (value) => void (signedIn = value),
    setMalformed: (kind, options) => {
      malformed = kind;
      malformedFromPage = options?.fromPage ?? 0;
    },
    setMessageFault: (id, fault) => void (fault === null ? faults.delete(id) : faults.set(id, fault)),
    setFailure: (status) => void (failure = status),
    add: (message) => void messages.set(message.id, structuredClone(message)),
    hide: (id, how) => void (how === 'raw' ? rawGone.add(id) : messages.delete(id)),
    labels: (id) => [...(messages.get(id)?.labelIds ?? [])],
    calls: () => [...calls],
    stateChanges: () => stateChanges,
    writes: () => [...writes],
    drafts: () => [...drafts.values()].map((d) => structuredClone(d)),
    sendCalls: () => sendCalls,
    message: (id) => messages.get(id),
    sent: () => [...messages.values()].filter((m) => m.labelIds.includes('SENT')),
    setLayout: (value) => void (layout = value),
    setComposeExtraRecipient: (address, field = 'to') => {
      extraRecipient = address;
      extraField = field;
    },
    setSendDisabled: (value) => void (sendDisabled = value),
    setSendOutcome: (value) => void (sendOutcome = value),
    releaseHeldSends: () => {
      const released = heldSends.splice(0);
      for (const m of released) messages.set(m.id, m);
      return released.length;
    },
    failNextSave: () => void (failSave = true),
    ignoreNextLabelChange: () => void (ignoreLabels = true),
    throttleNextWrites: (count) => void (throttled = count),
    labelChanges: () => [...labelChanges],
    changeLabels: (id, add, remove) => {
      const m = messages.get(id);
      if (!m) return false;
      m.labelIds = [...new Set([...m.labelIds.filter((l) => !remove.includes(l)), ...add])];
      return true;
    },
    addDraft: (input) => {
      const draft: GmailWebDraft = {
        draftId: draftIdOf(input.draftSync, input.threadSync),
        draftSync: input.draftSync,
        threadSync: input.threadSync,
        messageId: input.messageId,
        threadId: input.messageId,
        to: [...input.to],
        cc: [...(input.cc ?? [])],
        bcc: [],
        subject: input.subject,
        html: input.html,
        text: input.text,
        attachments: [],
        inReplyTo: null,
        references: [],
        messageIdHeader: `<${input.messageId}@fixture.example>`,
      };
      drafts.set(draft.draftSync, draft);
      messages.set(draft.messageId, draftMessage(draft, Date.now() - 60_000));
      return structuredClone(draft);
    },
    reviseDraft: (draftId, change) => {
      const held = [...drafts.values()].find((d) => d.draftId === draftId);
      if (!held) return false;
      const thread = messages.get(held.messageId)?.threadId ?? held.threadId;
      messages.delete(held.messageId);
      const revised: GmailWebDraft = {
        ...held,
        messageId: nextId(),
        threadId: thread,
        text: change.text,
        html: change.html ?? held.html,
      };
      drafts.set(revised.draftSync, revised);
      messages.set(revised.messageId, draftMessage(revised, Date.now()));
      return true;
    },
    removeDraft: (draftId) => {
      const held = [...drafts.values()].find((d) => d.draftId === draftId);
      if (!held) return false;
      messages.delete(held.messageId);
      drafts.delete(held.draftSync);
      return true;
    },
    snapshot: () => ({
      messages: [...messages.values()].map(({ files, ...rest }) => ({
        ...structuredClone(rest),
        ...(files
          ? {
              files: files.map((f) => ({
                filename: f.filename,
                type: f.type,
                bytes: Buffer.from(f.bytes).toString('base64'),
              })),
            }
          : {}),
      })),
      drafts: [...drafts.values()].map((d) => structuredClone(d)),
      seq,
      sendCalls,
      stateChanges,
      writes: [...writes],
      labelChanges: [...labelChanges],
    }),
    ik,
  };
}
