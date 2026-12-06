/**
 * In-process Gmail fixture. Two seams, one deterministic mailbox:
 *
 *   spawnFn   — a fake `gog` that answers the exact argv GogGmailClient
 *               builds, against the in-memory mailbox. No network, no OAuth,
 *               no Keychain, no subprocess.
 *   fetchImpl — the OAuth token endpoint ONLY. Since gog owns the Gmail HTTP
 *               calls, the only `fetch` left in the Gmail connector is
 *               auth.ts's refresh/exchange.
 *
 * Shared by unit tests and by main under `BRIEF_GMAIL_FIXTURE=1` (mirrors
 * apple-mail/test-fixtures.ts + the Inc 8 calendar fixture). The out-of-process
 * equivalent is `seeds/gog-fixture/gog-stub.sh`, which the integration test
 * spawns for real.
 *
 * Commands answered:
 *   gmail messages search <q> --full …    a page of FULL messages + cursor
 *   gmail raw <id> --format full          one lossless message resource (`metadata`: labels and headers, no
 *                                         body; the compose send check's read)
 *   api call gmail v1 users.getProfile    { emailAddress, historyId, … }
 *   api call gmail v1 users.history.list  messagesAdded / messagesDeleted since startHistoryId
 *   gmail drafts create|update|reply|forward|get|list|send|delete
 *                                         the draft model below (add-gmail-compose)
 *   gmail messages modify <id> --add|--remove <labels>
 *                                         a message's labels (message stars, below)
 *
 * Draft model (GogGmailWriter's argv; seeds/gog-fixture/gog-stub.sh keeps the
 * same rules). Each mailbox holds its own drafts, so a `fixture-work-` token
 * never sees the other mailbox's.
 *   • Flags are `--flag=value`; `--body-file -` / `--note-file -` (or `=-`)
 *     read the text from stdin. `--body`/`--note` in argv exit 64. A flag the
 *     subcommand does not take, or a command missing from
 *     `--enable-commands-exact`, exits 2 (usage). `--readonly` refuses every
 *     drafts write and `--gmail-no-send` refuses send.
 *   • create/update need a non-blank `--subject` and body; reply a non-blank
 *     body (and a non-blank `--subject` when given); otherwise exit 2.
 *   • Every create/update/reply/forward writes a new revision: a new message
 *     id `fxd…` labelled DRAFT at the mailbox's next history id. The replaced
 *     revision leaves the mailbox (`gmail raw` on it then 404s), at a history
 *     id of its own that `users.history.list` reports as `messagesDeleted`, as
 *     Gmail does (R69); so do a sent draft's revision and a deleted draft's.
 *   • reply: To starts as the original's sender; each `--to`/`--cc`/`--bcc`
 *     (one address per flag) adds an address or moves it between fields.
 *     Subject defaults to `Re: <original>`, thread is the original's. The
 *     quote (`<From> wrote:` + `> ` lines of the original's text, else its
 *     snippet) follows the body unless `--no-quote`.
 *   • forward: comma-list recipients, subject `Fwd: <original>`, a new
 *     thread, the note then `---------- Forwarded message ---------` with the
 *     original's From, Subject and text; the original's files are attached
 *     unless `--skip-attachments`.
 *   • create: a new thread. update: a recipient flag given replaces that field
 *     (empty clears it), omitted keeps it; the body replaces the text, so a
 *     forward's original text is dropped and a reply's quote too, unless
 *     `--quote` puts the quote back.
 *   • `--attach` (create/update: comma list, `\,` an escaped comma; reply: one
 *     path per flag) replaces the files with ones read from disk;
 *     `--clear-attachments` (update only) empties them; neither keeps them. Each revision
 *     gives its files new attachment ids.
 *   • send: the draft and its message go; a new message `fxs…` labelled SENT,
 *     from the mailbox's address, joins the draft's thread at the next history
 *     id, keeping the draft message's RFC Message-ID (Gmail documents the new
 *     API id; the kept header is BUG-016's assumption, pending a W row).
 *     delete needs `--force`, removes both and bumps history.
 *   • get/update/send/delete of a draft the mailbox lacks (sent, deleted, or
 *     another mailbox's), and reply/forward of a missing message, exit 5 with
 *     a 404 envelope, as real gog does.
 *   • `stateDir` (main's writer and the worker's checks pass the app's gog
 *     home): the drafts, written messages, history ids and id counters live in
 *     one JSON file there, so a draft written in main reaches the worker's
 *     acquisition. The rules are at "shared draft state" below.
 *
 * Labels (message stars, complete-uat-ws03-chat-threads-stars D11): `gmail messages modify` changes a message's labels
 * at the mailbox's next history id, kept with the draft model in `stateDir`, so the next check reads it: `gmail raw`
 * and search carry the new labels, and `users.history.list` reports it as `labelsAdded` / `labelsRemoved`. A message
 * the mailbox lacks exits 5. `starOutcome` (BRIEF_GMAIL_FIXTURE_STARS in the app; the stub's `GOG_STUB_STARS`) makes
 * every modify fail (exit 1), go offline (exit 8), find the message gone (exit 5) or hang until aborted.
 * `setStarred` is an external change (the e2e hook), `starWrites` the modify calls this fixture answered.
 *
 * Knobs: `rateLimitOnce` (ids/queries that 429 on their first attempt),
 * `missingOnGet` (404 on raw), `unauthorizedUntilRefresh` (every call 401s
 * until a refresh happens — the mid-backfill expiry), `refreshStatus`,
 * `searchShape` ('api' = Gmail resource, 'flat' = gogcli's flattened row),
 * `stdoutOverride` / `exitCodeOverride` (malformed output, hard failures),
 * `composeOutcomes` (forced compose outcomes; GmailFixtureComposeOutcome).
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GOG_SEARCH_PAGE_SIZE, type GogRunResult, type GogSpawnFn } from './gog-client.js';
import { encodeBase64Url } from './mime.js';
import { GOOGLE_SCOPES, GOOGLE_TOKEN_URL, type FetchImpl, type GmailTokens } from './auth.js';
import { parseAddressList, type GmailMessage } from './message.js';

/** A file a fixture message carries, as a part of its own. */
export interface FixtureGmailAttachment {
  attachmentId: string;
  filename: string;
  size: number;
  mimeType: string;
  /** Test-only bytes retained across fixture processes for draft write readback. */
  dataBase64?: string;
  /** The download answers 404: a file the source cannot supply (complete-uat-ws07 D2). */
  missing?: boolean;
}

export interface FixtureGmailMessage {
  id: string;
  threadId?: string;
  from: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject: string;
  /** Google's ~200-char preview. Becomes `preview`, NEVER `body`. */
  snippet: string;
  /** The real body. text/html wins over text/plain, same as production. */
  bodyHtml?: string;
  bodyText?: string;
  /** Set instead of a body to simulate Gmail deferring a large body. */
  bodyAttachmentId?: string;
  /** The deferred body's download answers 404, so the body stays `not-downloaded` (complete-uat-ws07 D4). */
  bodyMissing?: boolean;
  /** Unix ms; defaults to now - index minutes. */
  internalDate?: number;
  labelIds?: string[];
  messageIdHeader?: string;
  /** RFC reply proof exposed by messages.get and drafts.get, not only the create receipt. */
  inReplyTo?: string | null;
  /** History id at which this message was added (for history.list). */
  historyId?: number;
  attachments?: FixtureGmailAttachment[];
}

export const FIXTURE_SELF_EMAIL = 'fixture-user@gmail.com';
/**
 * The second fixture mailbox (add-multiple-google-accounts). Its tokens start
 * `fixture-work-`, and every call made with one answers from its own corpus,
 * so two fixture Google accounts import side by side. The shell stub
 * (seeds/gog-fixture/gog-stub.sh) holds the same message.
 */
export const FIXTURE_WORK_EMAIL = 'fixture-work@example.com';
const WORK_TOKEN_PREFIX = 'fixture-work-';
export const FIXTURE_HISTORY_BASE = 7_442_000;

/** Six deterministic messages: 2 work-ish, 2 consumer, 1 automated, 1 threaded reply. */
export function defaultFixtureMessages(nowMs: number = Date.now()): FixtureGmailMessage[] {
  const m = (i: number): number => nowMs - i * 60_000;
  return [
    {
      id: 'fx000001',
      from: '"Anna Lopez" <anna@example.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Q3 launch sync',
      snippet: 'Can we move the Q3 launch sync to Thursday?',
      bodyHtml:
        '<div dir="ltr"><p>Can we move the Q3 launch sync to Thursday?</p>' +
        '<p>Two reasons:</p><ul><li>Design review runs long on Wednesday.</li>' +
        '<li>Priya is out until Thursday morning.</li></ul>' +
        '<p>If that does not work I can do Friday 9am instead.</p><p>— Anna</p></div>',
      internalDate: m(1),
      historyId: FIXTURE_HISTORY_BASE + 10,
    },
    {
      id: 'fx000002',
      threadId: 'fx000001',
      from: `Me <${FIXTURE_SELF_EMAIL}>`,
      to: 'anna@example.com',
      subject: 'Re: Q3 launch sync',
      snippet: 'Thursday works &#39;great&#39;.',
      bodyText: "Thursday works 'great'.\n\nI'll move the invite and re-send.\n",
      internalDate: m(2),
      historyId: FIXTURE_HISTORY_BASE + 20,
    },
    {
      id: 'fx000003',
      from: '"Bob Chen" <bob@icloud.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Lunch?',
      snippet: 'Ramen on Friday?',
      bodyHtml: '<p>Ramen on Friday? There is a new place near the office.</p>',
      internalDate: m(3),
      historyId: FIXTURE_HISTORY_BASE + 30,
    },
    {
      id: 'fx000004',
      from: 'Google <no-reply@accounts.google.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Security alert',
      snippet: 'A new sign-in on macOS',
      // Gmail defers big marketing bodies behind an attachmentId.
      bodyAttachmentId: 'ANGjdJ_fixture_large_body',
      internalDate: m(4),
      historyId: FIXTURE_HISTORY_BASE + 40,
    },
    {
      id: 'fx000005',
      from: '"Carol Diaz" <carol@partner.example>',
      to: `${FIXTURE_SELF_EMAIL}, anna@example.com`,
      cc: 'bob@icloud.com',
      subject: 'Contract draft',
      snippet: 'Attached the redlines.',
      bodyHtml: '<p>Attached the redlines. Section 4 is the only one I changed.</p>',
      internalDate: m(5),
      historyId: FIXTURE_HISTORY_BASE + 50,
    },
    // No subject, no snippet, no body at all → 'source-empty'.
    {
      id: 'fx000006',
      from: 'dave@gmail.com',
      to: FIXTURE_SELF_EMAIL,
      subject: '',
      snippet: '',
      internalDate: m(6),
      historyId: FIXTURE_HISTORY_BASE + 60,
    },
  ];
}

/** The Unknown sender of the filing corpus's starred message: no other fixture names this address. */
export const FIXTURE_FILING_UNKNOWN_SENDER = '"Erin Novak" <erin@unlisted.example>';

/**
 * The filing corpus (complete-uat-ws02-inbox-unread-attention D9; dev only, `BRIEF_GMAIL_FIXTURE_CORPUS=filing`), added
 * after the default six in `fixture-user@gmail.com`: two unread Inbox messages, one archived unread (no INBOX), one
 * draft, one sent, one starred Inbox message from an Unknown sender, and 30 more unread Inbox messages so Mark all read
 * shows progress. Every message is its own thread.
 */
export function filingFixtureMessages(nowMs: number = Date.now()): FixtureGmailMessage[] {
  const at = (minutes: number): number => nowMs - minutes * 60_000;
  const message = (
    id: string,
    minutes: number,
    labelIds: string[],
    fields: Pick<FixtureGmailMessage, 'from' | 'to' | 'subject' | 'snippet'>,
  ): FixtureGmailMessage => ({
    id,
    ...fields,
    bodyText: `${fields.snippet}\n`,
    labelIds,
    internalDate: at(minutes),
    historyId: FIXTURE_HISTORY_BASE + 100 + minutes,
  });
  const toMe = { to: FIXTURE_SELF_EMAIL };
  return [
    message('fxfl0001', 7, ['UNREAD', 'INBOX'], {
      ...toMe,
      from: '"Anna Lopez" <anna@example.com>',
      subject: 'Budget review notes',
      snippet: 'Notes from the budget review are in the shared folder.',
    }),
    message('fxfl0002', 8, ['UNREAD', 'INBOX'], {
      ...toMe,
      from: '"Bob Chen" <bob@icloud.com>',
      subject: 'Weekend hike',
      snippet: 'Still on for the hike on Saturday?',
    }),
    message('fxfl0003', 9, ['UNREAD'], {
      ...toMe,
      from: '"Carol Diaz" <carol@partner.example>',
      subject: 'Archived invoice',
      snippet: 'The invoice for September, filed away unread.',
    }),
    message('fxfl0004', 10, ['DRAFT'], {
      from: `Me <${FIXTURE_SELF_EMAIL}>`,
      to: 'anna@example.com',
      subject: 'Draft: offsite agenda',
      snippet: 'Agenda ideas for the offsite, not sent yet.',
    }),
    message('fxfl0005', 11, ['SENT'], {
      from: `Me <${FIXTURE_SELF_EMAIL}>`,
      to: 'carol@partner.example',
      subject: 'Signed contract',
      snippet: 'Here is the signed contract.',
    }),
    message('fxfl0006', 12, ['STARRED', 'INBOX'], {
      ...toMe,
      from: FIXTURE_FILING_UNKNOWN_SENDER,
      subject: 'Introduction',
      snippet: 'A mutual friend suggested I write to you.',
    }),
    ...Array.from({ length: 30 }, (_, i) =>
      message(`fxfl${String(101 + i).padStart(4, '0')}`, 20 + i, ['UNREAD', 'INBOX'], {
        ...toMe,
        from: '"Fixture Digest" <digest@fixture.example>',
        subject: `Digest ${i + 1}`,
        snippet: `Unread digest number ${i + 1}.`,
      }),
    ),
  ];
}

/**
 * The designed corpus (native-email-rendering; dev and e2e only, `BRIEF_GMAIL_FIXTURE_CORPUS=designed`): one statement
 * email whose images live on `imageOrigin` (the e2e image server, `BRIEF_EMAIL_IMAGE_FIXTURE_ORIGIN`). It carries a
 * declared 1×1 pixel and an Oracle Responsys-style `/pub/as` tracker on that origin, which Brief must never request; a
 * dark-scheme `@media` block whose dark logo copy must never load; and a hidden preheader the original view and the
 * sanitized text both leave out. Fictional bank, no real address.
 */
export function designedFixtureMessages(
  nowMs: number = Date.now(),
  imageOrigin = 'http://127.0.0.1:9',
): FixtureGmailMessage[] {
  const o = imageOrigin.replace(/\/$/, '');
  const bodyHtml =
    '<html><head><style>' +
    '@media (prefers-color-scheme: dark){.logo-light{display:none!important}.logo-dark{display:block!important}}' +
    '.banner{background:#c00;height:16px}</style></head><body bgcolor="#eeeeee">' +
    '<div style="display:none;max-height:0;overflow:hidden">Hidden preheader for the statement</div>' +
    '<table width="600" align="center" bgcolor="#ffffff"><tr><td class="banner"></td></tr><tr><td>' +
    `<img class="logo-light" src="${o}/logo-light.png" alt="Fixture Bank logo" width="186" height="33">` +
    `<img class="logo-dark" src="${o}/logo-dark.png" alt="Fixture Bank dark logo" width="186" height="33" style="display:none">` +
    '<h1>Your statement is now online.</h1>' +
    '<p><a href="https://bank.example/statements">Check It Out</a></p>' +
    `<img src="${o}/pixel.gif" width="1" height="1" alt="">` +
    `<img src="${o}/pub/as?_ri_=fixture" alt="">` +
    '</td></tr></table></body></html>';
  return [
    {
      id: 'fxds0001',
      from: '"Fixture Bank" <statements@bank.example>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Your online statement is ready',
      snippet: 'Your statement is now online.',
      bodyHtml,
      labelIds: ['UNREAD', 'INBOX'],
      internalDate: nowMs - 5 * 60_000,
      historyId: FIXTURE_HISTORY_BASE + 300,
    },
  ];
}

/** The local time the newest mail of the reference corpus carries: today at 10:22, or yesterday when that is later than now. */
export function referenceNewestAt(nowMs: number): number {
  const at = new Date(nowMs);
  at.setHours(10, 22, 0, 0);
  if (at.getTime() > nowMs) at.setDate(at.getDate() - 1);
  return at.getTime();
}

/**
 * The reference corpus (compact-inbox-density-and-controls D11; e2e only, `BRIEF_GMAIL_FIXTURE_CORPUS=references`):
 * the Inbox the five Subframe references draw, in place of the default six. One mailbox (`fixture-user@gmail.com`;
 * e2e/inbox-density-references.spec.ts labels its account Work and makes the Contacts):
 *
 *   Needs your attention  Anna Lindqvist's "Q3 pricing review": the user's mail, her answer with a file, then her
 *                         plain-text mail at 10:22; Maya Patel's "Release testing" and Riley Chen's "Final link" (Favorites); Tomás
 *                         Ortega's "Offsite agenda draft" from yesterday, with a file.
 *   Caught up             3 conversations of the same Contacts that the user answered.
 *   Muted by rule         1 newsletter from an Unknown sender.
 *
 * So the Attachments filter keeps 2 conversations: Anna's and Tomás's. Fictional people and domains only.
 */
export function referenceFixtureMessages(nowMs: number = Date.now()): FixtureGmailMessage[] {
  const newest = referenceNewestAt(nowMs);
  const at = (minutesBefore: number): number => newest - minutesBefore * 60_000;
  const me = `Me <${FIXTURE_SELF_EMAIL}>`;
  const file = (id: string, filename: string, mimeType: string): FixtureGmailAttachment => {
    const bytes = Buffer.from(`${filename}: owned synthetic file for the reference capture.\n`);
    return {
      attachmentId: `${id}-file-0`,
      filename,
      mimeType,
      size: bytes.length,
      dataBase64: bytes.toString('base64'),
    };
  };
  const mail = (
    id: string,
    minutesBefore: number,
    fields: Pick<FixtureGmailMessage, 'from' | 'to' | 'subject' | 'bodyText'> &
      Partial<Pick<FixtureGmailMessage, 'threadId' | 'labelIds' | 'attachments'>>,
    n: number,
  ): FixtureGmailMessage => ({
    id,
    snippet: fields.bodyText!.split('\n')[0]!,
    internalDate: at(minutesBefore),
    historyId: FIXTURE_HISTORY_BASE + 400 + n,
    labelIds: ['INBOX'],
    ...fields,
  });
  const anna = '"Anna Lindqvist" <anna@example.com>';
  const maya = '"Maya Patel" <maya@example.com>';
  const tomas = '"Tomás Ortega" <tomas@example.com>';
  const jonas = '"Jonas Berg" <jonas@example.com>';
  const day = 24 * 60;
  return [
    // Needs your attention.
    // The user starts the thread; Anna's two answers both wait, so the thread is in no other section.
    mail(
      'fxrf0001',
      2 * day + 95,
      {
        from: me,
        to: 'anna@example.com',
        subject: 'Q3 pricing review',
        bodyText: 'Here are the two pricing options for Q3. Which one do you prefer?\n',
        labelIds: ['SENT'],
      },
      1,
    ),
    mail(
      'fxrf0002',
      day + 30,
      {
        threadId: 'fxrf0001',
        from: anna,
        to: FIXTURE_SELF_EMAIL,
        subject: 'Q3 pricing review',
        bodyText: 'My notes are in the attached sheet.\n',
        attachments: [file('fxrf0002', 'q3-pricing.xlsx', 'application/vnd.ms-excel')],
      },
      2,
    ),
    {
      ...mail(
        'fxrf0003',
        0,
        {
          threadId: 'fxrf0001',
          from: anna,
          to: FIXTURE_SELF_EMAIL,
          subject: 'Q3 pricing review',
          bodyText:
            'I’m fine either way, but we need to land it before the offsite. Could you send your recommendation before Thursday?\n\nThanks, Anna\n',
        },
        3,
      ),
      snippet: 'I’m fine either way, but we need to land it before the offsite.',
    },
    mail(
      'fxrf0004',
      28,
      {
        from: maya,
        to: FIXTURE_SELF_EMAIL,
        subject: 'Release testing',
        bodyText: 'Does checkout still fail after you sign in again?\n',
        labelIds: ['UNREAD', 'INBOX'],
      },
      4,
    ),
    mail(
      'fxrf0005',
      65,
      {
        from: '"Riley Chen" <riley@example.com>',
        to: FIXTURE_SELF_EMAIL,
        subject: 'Final link',
        bodyText: 'Perfect. Can you send the final link when it’s ready?\n',
        labelIds: ['UNREAD', 'INBOX'],
      },
      5,
    ),
    mail(
      'fxrf0006',
      day - 378,
      {
        from: tomas,
        to: FIXTURE_SELF_EMAIL,
        subject: 'Offsite agenda draft',
        bodyText: 'Could you review the schedule for day two?\n',
        labelIds: ['UNREAD', 'INBOX'],
        attachments: [file('fxrf0006', 'offsite-agenda.pdf', 'application/pdf')],
      },
      6,
    ),
    // Caught up: each answered by the user.
    ...(
      [
        ['fxrf0011', jonas, 'Venue shortlist', 'The venue shortlist is in the shared folder.\n', 'jonas@example.com'],
        [
          'fxrf0013',
          maya,
          'Sprint notes',
          'Sprint notes from Tuesday are attached to the ticket.\n',
          'maya@example.com',
        ],
        ['fxrf0015', tomas, 'Hotel block', 'The hotel block is held until Friday.\n', 'tomas@example.com'],
      ] as const
    ).flatMap(([id, from, subject, bodyText, to], i) => [
      mail(id, 3 * day + 60 * i, { from, to: FIXTURE_SELF_EMAIL, subject, bodyText }, 11 + 2 * i),
      mail(
        `${id.slice(0, -1)}${Number(id.slice(-1)) + 1}`,
        3 * day + 60 * i - 30,
        { threadId: id, from: me, to, subject: `Re: ${subject}`, bodyText: 'Thanks, noted.\n', labelIds: ['SENT'] },
        12 + 2 * i,
      ),
    ]),
    // Muted by rule: an Unknown sender.
    mail(
      'fxrf0021',
      2 * day,
      {
        from: '"Fixture Weekly" <digest@news.example>',
        to: FIXTURE_SELF_EMAIL,
        subject: 'This week at Fixture',
        bodyText: 'Five links for your week.\n',
        labelIds: ['UNREAD', 'INBOX'],
      },
      21,
    ),
  ];
}

/** The shared benign media corpus (`src/connectors/testing/media`) in the checkout the dev wrapper names (or cwd). */
export const FIXTURE_MEDIA_ROOT = (): string =>
  join(process.env.BRIEF_DEV_PROJECT_DIR ?? process.cwd(), 'src', 'connectors', 'testing', 'media');

interface DeclaredMediaMessage {
  id: string;
  subject: string;
  minutes: number;
  bodyHtml?: string;
  bodyMissing?: boolean;
  attachments: Array<{ file: string | null; filename: string; mime: string; outcome: string }>;
}

/**
 * The media corpus (complete-uat-ws07 D2; dev only, `BRIEF_GMAIL_FIXTURE_CORPUS=media`), as
 * `src/connectors/testing/media/acquisition.json` declares it for one mailbox: decodable files with their exact
 * bytes, two same-name pairs with unequal bytes, inert files, corrupt files and a part the source cannot supply.
 */
export function mediaFixtureMessages(
  nowMs: number = Date.now(),
  mailbox: 'user' | 'work' = 'user',
  root: string = FIXTURE_MEDIA_ROOT(),
): FixtureGmailMessage[] {
  const declared = (
    JSON.parse(readFileSync(join(root, 'acquisition.json'), 'utf8')) as {
      gmail: Record<'user' | 'work', DeclaredMediaMessage[]>;
    }
  ).gmail[mailbox];
  const self = mailbox === 'user' ? FIXTURE_SELF_EMAIL : FIXTURE_WORK_EMAIL;
  return declared.map((m, i) => ({
    id: m.id,
    from: '"Fixture Media" <media@fixture.example>',
    to: self,
    subject: m.subject,
    snippet: `${m.subject}: owned synthetic files.`,
    ...(m.bodyMissing
      ? { bodyAttachmentId: `${m.id}-body`, bodyMissing: true }
      : m.bodyHtml !== undefined
        ? { bodyHtml: m.bodyHtml }
        : { bodyText: `${m.subject}: owned synthetic files.\n` }),
    internalDate: nowMs - m.minutes * 60_000,
    historyId: FIXTURE_HISTORY_BASE + 200 + i,
    labelIds: ['INBOX'],
    attachments: m.attachments.map((a, n) => {
      const bytes = a.file === null ? null : readFileSync(join(root, a.file));
      return {
        attachmentId: `${m.id}-file-${n}`,
        filename: a.filename,
        mimeType: a.mime,
        size: bytes?.length ?? 1024,
        ...(bytes ? { dataBase64: bytes.toString('base64') } : { missing: true }),
      };
    }),
  }));
}

/** The second mailbox: one message, copying the user's other (fixture) account. */
export function defaultFixtureWorkMessages(nowMs: number = Date.now()): FixtureGmailMessage[] {
  return [
    {
      id: 'fw000001',
      from: '"Priya Shah" <priya@example.com>',
      to: FIXTURE_WORK_EMAIL,
      cc: FIXTURE_SELF_EMAIL,
      subject: 'Roadmap review',
      snippet: 'Roadmap review moved to Monday.',
      bodyText: 'Roadmap review moved to Monday.\nBring the Q4 numbers.\n',
      internalDate: nowMs - 90_000,
      historyId: FIXTURE_HISTORY_BASE + 30,
    },
  ];
}

/** The second fixture mailbox's sign-in. */
export function fixtureWorkTokens(nowMs: number = Date.now()): GmailTokens {
  return {
    ...fixtureTokens(nowMs),
    accessToken: `${WORK_TOKEN_PREFIX}access-token`,
    refreshToken: `${WORK_TOKEN_PREFIX}refresh-token`,
  };
}

/** Gmail's star-sync grant (`gmail.modify`), which the app's fake sign-in adds outside `oauth-no-star`'s first consent. */
export const FIXTURE_STAR_SCOPE = GOOGLE_SCOPES.gmailModify;

/** The first fixture mailbox's sign-in: Gmail read and compose (add-gmail-compose). */
export function fixtureTokens(nowMs: number = Date.now()): GmailTokens {
  return {
    accessToken: 'fixture-access-token',
    refreshToken: 'fixture-refresh-token',
    expiresAtMs: nowMs + 3_600_000,
    refreshTokenExpiresAtMs: nowMs + 7 * 86_400_000,
    scope: `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.gmailCompose}`,
  };
}

export interface GmailFixtureOptions {
  /** Dev/test-only gate: reads return 503 while this owned fixture file exists. */
  readFailureFile?: string | undefined;
  attachmentFixtures?: boolean;
  messages?: FixtureGmailMessage[];
  pageSize?: number;
  /** ids (or the literal 'search') that return 429 on their first attempt, then succeed. */
  rateLimitOnce?: Iterable<string>;
  /**
   * ids the mailbox no longer has: absent from search pages, 404 on raw.
   * Models a message deleted mid-walk.
   */
  missingOnGet?: Iterable<string>;
  /** Every gog call 401s until the token changes — the mid-backfill expiry. */
  unauthorizedUntilRefresh?: boolean;
  /** Refresh grant responses: default 200. */
  refreshStatus?: number;
  /** Seconds to put in the 429 envelope's `retryAfter` field. */
  retryAfterSeconds?: number;
  /** Shape `gmail messages search` returns. Real gogcli's is not documented. */
  searchShape?: 'api' | 'flat';
  /** Force bad output on every gog call (malformed-JSON test). */
  stdoutOverride?: string;
  /** Force a non-zero exit on every gog call, with this stderr. */
  failure?: { code: number; stderr: string };
  /** The second mailbox's corpus (tokens starting `fixture-work-`); default defaultFixtureWorkMessages. */
  workMessages?: FixtureGmailMessage[];
  nowMs?: () => number;
  /**
   * A directory the draft model is kept in, so fixtures in other processes on
   * the same directory share it (main's writer and each worker check). Without
   * it the model lives in this fixture alone.
   */
  stateDir?: string;
  /**
   * Gmail's per-user quota (add-gmail-compose D10): a draft write (create, update, reply, forward, send, delete)
   * answers 429 while a read for the same mailbox ran in the last second. Read times are kept in `stateDir` when
   * given, so main's writer fake sees the worker's reads. The stub's knob is `GOG_STUB_QUOTA_CONTENTION=1`.
   */
  quotaContention?: boolean;
  /** Every read waits this long before it answers: an import kept busy (with a large corpus, the dev slow walk). */
  readDelayMs?: number;
  /**
   * 'filing' appends `filingFixtureMessages` to the user mailbox's corpus (dev UAT, D9); 'media' appends
   * `mediaFixtureMessages` to both mailboxes (complete-uat-ws07 D2). 'references' puts `referenceFixtureMessages` in
   * place of the user mailbox's default six (compact-inbox-density-and-controls D11).
   */
  corpus?: GmailFixtureCorpus | undefined;
  /** Where the media corpus lives; default FIXTURE_MEDIA_ROOT. */
  mediaRoot?: string;
  /** Where the designed corpus's images live (the e2e image server). */
  imageOrigin?: string | undefined;
  /** Every `gmail messages modify` fails this way instead (message stars; the stub's `GOG_STUB_STARS`). */
  starOutcome?: GmailFixtureStarOutcome | undefined;
  /** How this fake answers compose calls (BRIEF_GMAIL_FIXTURE_COMPOSE; main's fake only). Empty or absent: as usual. */
  composeOutcomes?: ReadonlySet<GmailFixtureComposeOutcome> | undefined;
}

/** The dev UAT corpora a fixture can add (BRIEF_GMAIL_FIXTURE_CORPUS). */
export type GmailFixtureCorpus = 'filing' | 'media' | 'designed' | 'references' | 'assistant-dock';

/** The outcomes a fixture star write can be forced to (BRIEF_GMAIL_FIXTURE_STARS). */
export type GmailFixtureStarOutcome = 'fail' | 'offline' | 'gone' | 'hang';
export const GMAIL_FIXTURE_STAR_OUTCOMES: readonly GmailFixtureStarOutcome[] = ['fail', 'offline', 'gone', 'hang'];

/**
 * The outcomes a fixture compose call can be forced to (BRIEF_GMAIL_FIXTURE_COMPOSE, complete-uat-ws08-compose-sending
 * D8), so the real compose provider runs unchanged against them:
 *   save-fail         drafts create/update/reply/forward fail (exit 1) before anything is written.
 *   send-lost         drafts send sends (the message is in Sent), then fails as a lost reply (exit 8).
 *   send-lost-unsent  drafts send fails the same way; nothing is sent and the draft is kept.
 *   send-lost-gone    drafts send fails the same way; the draft is gone and nothing is in Sent.
 *   check-fail        not this fake's: the Sent evidence read is main's local read, which emailComposeBindings fails.
 *   send-hang         drafts send never answers until it is aborted; nothing is sent.
 *   lossy-draft       the first mailbox holds one more draft (FIXTURE_LOSSY_DRAFT_ID) whose HTML has a remote image and
 *                     a layout table, seeded once into the shared state (never again once sent, deleted or revised).
 *   lossy-changed     that draft gets a new revision right after its first `drafts get`, as an edit in Gmail would.
 * With several send values set, one applies: send-hang, then send-lost-unsent, send-lost-gone, send-lost.
 */
export type GmailFixtureComposeOutcome =
  | 'save-fail'
  | 'send-lost'
  | 'send-lost-unsent'
  | 'send-lost-gone'
  | 'check-fail'
  | 'send-hang'
  | 'lossy-draft'
  | 'lossy-changed';
export const GMAIL_FIXTURE_COMPOSE_OUTCOMES: readonly GmailFixtureComposeOutcome[] = [
  'save-fail',
  'send-lost',
  'send-lost-unsent',
  'send-lost-gone',
  'check-fail',
  'send-hang',
  'lossy-draft',
  'lossy-changed',
];
/** The `lossy-draft` draft's id and its first revision's message id (outside the draft model's own id range). */
export const FIXTURE_LOSSY_DRAFT_ID = 'r900001';
export const FIXTURE_LOSSY_MESSAGE_ID = 'fxd900001';
const LOSSY_DRAFT_HTML =
  '<p>Here is the offsite plan.</p><img alt="Venue" src="https://images.example.com/venue.png">' +
  '<table style="width:100%"><tr><td>Day 1</td><td>Workshops</td></tr><tr><td>Day 2</td><td>Hike</td></tr></table>';
/** What drafts send prints when its reply never arrives: the connection went before gog read Gmail's answer. */
const lostReply = (): GogRunResult => ({
  stdout: '',
  stderr: 'gog: request failed: read tcp: connection reset by peer\n',
  code: 8,
});
/** The drafts commands that write a revision (`save-fail`). */
const COMPOSE_SAVES: ReadonlySet<string> = new Set(['create', 'update', 'reply', 'forward']);

export interface GmailFixture {
  spawnFn: GogSpawnFn;
  fetchImpl: FetchImpl;
  /** Every gog invocation, as (args, env) — the token-in-env assertion reads this. */
  invocations: Array<{ args: string[]; env: NodeJS.ProcessEnv }>;
  /**
   * The same invocations, pre-chewed for readability:
   *   command — the positional args joined ('gmail messages search',
   *             'gmail raw', 'api call gmail v1 users.history.list')
   *   joined  — every arg joined, for substring assertions on the query
   */
  calls: Array<{ command: string; args: string[]; joined: string }>;
  messages: FixtureGmailMessage[];
  addMessage(m: FixtureGmailMessage): void;
  currentHistoryId(): string;
  refreshCount(): number;
  /** An external star change (the e2e hook): STARRED on or off at the next history id; false when no mailbox holds `id`. */
  setStarred(id: string, on: boolean): boolean;
  /** The message's labels as the next check reads them; null when no mailbox holds it. */
  labelIdsOf(id: string): string[] | null;
  /** Every `gmail messages modify` this fixture was asked for, as `add <id>` / `remove <id>`. */
  starWrites(): string[];
}

/** Messages in the approved Assistant dock canvas, for isolated Electron comparisons. */
function assistantDockFixtureMessages(now: number): FixtureGmailMessage[] {
  const newest = referenceNewestAt(now);
  const rows: Array<[string, string, string, string, number]> = [
    ['Anna Lindqvist', 'anna', 'Q3 pricing review', 'Can you send your recommendation before Thursday?', 0],
    ['Priya Shah', 'priya', 'Platform lead shortlist', 'Three candidates are ready for your screen this week.', 92],
    ['Maya Patel', 'maya', 'Release testing', 'The migration dry run failed again on the large accounts.', 28],
    [
      'Tomás Ortega',
      'tomas',
      'Launch date risk',
      'If the tool is not ready by the 20th, the 30th will not hold.',
      1440,
    ],
    ['Leo Marsh', 'leo', 'Migration checklist', 'The checklist is good for the first cohort.', 7 * 1440],
    ['Riley Chen', 'riley', 'Site walkthrough', 'Can you do Saturday morning for the site walkthrough?', 65],
    ['Dana Whitfield', 'dana', 'Design review', 'We can make the call on the nav ourselves if you agree.', 1500],
    ['Sam Okafor', 'sam', 'Dinner on Thursday', 'Dinner on Thursday? I booked the place near the station.', 130],
    ['Nina Castell', 'nina', 'Board pre-read', 'Please confirm that you received the pre-read.', 5 * 1440],
    ['Hugo Brandt', 'hugo', 'Lease renewal', 'The landlord needs a signature before month end.', 6 * 1440],
  ];
  return rows.map(([name, mailbox, subject, snippet, minutes], index) => ({
    id: 'fxdock' + index,
    from: name + ' <' + mailbox + '@example.com>',
    to: FIXTURE_SELF_EMAIL,
    subject,
    snippet,
    bodyText:
      index === 0 ? 'Hi,\n\n' + snippet + ' I’d like to include it in the pricing review.\n\nThanks, Anna' : snippet,
    internalDate: newest - minutes * 60_000,
    labelIds: index === 0 ? ['INBOX'] : ['INBOX', 'UNREAD'],
    historyId: FIXTURE_HISTORY_BASE + 401 + index,
  }));
}

export function createGmailFixture(opts: GmailFixtureOptions = {}): GmailFixture {
  const nowMs = opts.nowMs ?? Date.now;
  const userMessages = [
    ...(opts.messages ??
      (opts.corpus === 'assistant-dock'
        ? assistantDockFixtureMessages(nowMs())
        : opts.corpus === 'references'
          ? referenceFixtureMessages(nowMs())
          : defaultFixtureMessages(nowMs()))),
    ...(opts.corpus === 'filing' ? filingFixtureMessages(nowMs()) : []),
    ...(opts.corpus === 'media' ? mediaFixtureMessages(nowMs(), 'user', opts.mediaRoot) : []),
    ...(opts.corpus === 'designed' ? designedFixtureMessages(nowMs(), opts.imageOrigin) : []),
  ];
  const workMessages = [
    ...(opts.workMessages ?? defaultFixtureWorkMessages(nowMs())),
    ...(opts.corpus === 'media' ? mediaFixtureMessages(nowMs(), 'work', opts.mediaRoot) : []),
  ];
  const userBox: FixtureMailbox = {
    self: FIXTURE_SELF_EMAIL,
    messages: userMessages,
    drafts: new Map(),
    lastHistory: 0,
    written: new Set(),
    deleted: [],
    labels: new Map(),
  };
  const workBox: FixtureMailbox = {
    self: FIXTURE_WORK_EMAIL,
    messages: workMessages,
    drafts: new Map(),
    lastHistory: 0,
    written: new Set(),
    deleted: [],
    labels: new Map(),
  };
  /** The mailbox a call reads: the second one for a `fixture-work-` token. */
  let box = userBox;
  let messages = userMessages;
  const pageSize = opts.pageSize ?? GOG_SEARCH_PAGE_SIZE;
  const rateLimitOnce = new Set(opts.rateLimitOnce ?? []);
  const missingOnGet = new Set(opts.missingOnGet ?? []);
  const invocations: GmailFixture['invocations'] = [];
  const calls: GmailFixture['calls'] = [];
  let refreshCount = 0;

  const byId = (): Map<string, FixtureGmailMessage> => new Map(messages.map((m) => [m.id, m]));
  const sorted = (): FixtureGmailMessage[] =>
    [...messages].sort((a, b) => (b.internalDate ?? 0) - (a.internalDate ?? 0));
  const maxHistory = (): number => historyOf(box);

  /** The lossless Users.Messages.Get resource, format=full. */
  const toApi = (m: FixtureGmailMessage): GmailMessage => {
    const parts = [];
    if (m.bodyText !== undefined) {
      parts.push({
        mimeType: 'text/plain',
        filename: '',
        body: { data: encodeBase64Url(m.bodyText), size: m.bodyText.length },
      });
    }
    if (m.bodyHtml !== undefined) {
      parts.push({
        mimeType: 'text/html',
        filename: '',
        body: { data: encodeBase64Url(m.bodyHtml), size: m.bodyHtml.length },
      });
    }
    if (m.bodyAttachmentId !== undefined) {
      parts.push({
        mimeType: 'text/html',
        filename: '',
        body: { attachmentId: m.bodyAttachmentId, size: Buffer.byteLength('<p>Fixture attachment body</p>') },
      });
    }
    if (opts.attachmentFixtures && m.id === 'fx000001')
      for (const attachmentId of ['file-one', 'file-two'])
        parts.push({
          mimeType: 'application/pdf',
          filename: 'report.pdf',
          body: { attachmentId, size: Buffer.byteLength('<p>Fixture attachment body</p>') },
        });
    for (const a of m.attachments ?? [])
      parts.push({ mimeType: a.mimeType, filename: a.filename, body: { attachmentId: a.attachmentId, size: a.size } });
    const labelled = labelsOf(box, m);
    return {
      id: m.id,
      threadId: m.threadId ?? m.id,
      labelIds: labelled.labelIds,
      snippet: m.snippet,
      historyId: String(labelled.historyId),
      internalDate: String(m.internalDate ?? nowMs()),
      sizeEstimate: 1234,
      payload: {
        partId: '',
        mimeType: 'multipart/alternative',
        headers: [
          { name: 'Date', value: new Date(m.internalDate ?? nowMs()).toUTCString() },
          { name: 'Message-ID', value: m.messageIdHeader ?? `<${m.id}@fixture.example>` },
          { name: 'Subject', value: m.subject },
          { name: 'From', value: m.from },
          ...(m.inReplyTo
            ? [
                { name: 'In-Reply-To', value: m.inReplyTo },
                { name: 'References', value: m.inReplyTo },
              ]
            : []),
          ...(m.to ? [{ name: 'To', value: m.to }] : []),
          ...(m.cc ? [{ name: 'Cc', value: m.cc }] : []),
          ...(m.bcc ? [{ name: 'Bcc', value: m.bcc }] : []),
        ],
        parts: parts.map((p, i) => ({ ...p, partId: String(i) })),
      },
    };
  };

  /** gogcli's flattened row — the other shape normalizeGogMessage accepts. */
  const toFlat = (m: FixtureGmailMessage): Record<string, unknown> => ({
    id: m.id,
    threadId: m.threadId ?? m.id,
    from: m.from,
    ...(m.to ? { to: m.to } : {}),
    ...(m.cc ? { cc: m.cc } : {}),
    subject: m.subject,
    snippet: m.snippet,
    date: new Date(m.internalDate ?? nowMs()).toISOString(),
    ...(m.bodyHtml !== undefined ? { bodyHtml: m.bodyHtml } : {}),
    ...(m.bodyText !== undefined ? { bodyText: m.bodyText } : {}),
  });

  const ok = (body: unknown): GogRunResult => ({ stdout: JSON.stringify(body), stderr: '', code: 0 });
  const gErr = (code: number, status: string, message: string, reason: string): GogRunResult => ({
    stdout: JSON.stringify({
      error: {
        code,
        message,
        errors: [{ message, domain: 'global', reason }],
        status,
        // Real gogcli surfaces Google's Retry-After here when it has one.
        ...(code === 429 && opts.retryAfterSeconds !== undefined ? { retryAfter: String(opts.retryAfterSeconds) } : {}),
      },
    }),
    stderr: `gog: request failed: ${message}\n`,
    code: 1,
  });

  const starWrites: string[] = [];
  /** A message's labels changed at the mailbox's next history id (`gmail messages modify`, `setStarred`). */
  const relabel = (
    target: FixtureMailbox,
    m: FixtureGmailMessage,
    add: readonly string[],
    remove: readonly string[],
  ) => {
    const current = labelsOf(target, m).labelIds;
    const next = [...current, ...add.filter((l) => !current.includes(l))].filter((l) => !remove.includes(l));
    target.lastHistory = historyOf(target) + 1;
    target.labels.set(m.id, {
      labelIds: next,
      historyId: target.lastHistory,
      kind: add.length ? 'labelsAdded' : 'labelsRemoved',
    });
    return next;
  };
  const boxOf = (id: string): { box: FixtureMailbox; message: FixtureGmailMessage } | null => {
    for (const candidate of [userBox, workBox]) {
      const message = candidate.messages.find((m) => m.id === id);
      if (message) return { box: candidate, message };
    }
    return null;
  };
  /** `gmail messages modify <id> --add|--remove <labels>`: synchronous except a forced hang, which changes nothing. */
  const modify = (
    target: FixtureMailbox,
    args: readonly string[],
    signal: AbortSignal | undefined,
  ): GogRunResult | Promise<GogRunResult> => {
    const argv = parseModifyArgv(args);
    if (isResult(argv)) return argv;
    starWrites.push(`${argv.add.length ? 'add' : 'remove'} ${argv.id}`);
    switch (opts.starOutcome) {
      case 'fail':
        return { stdout: '', stderr: 'gog: fatal: stub star write failure injected\n', code: 1 };
      case 'offline':
        return {
          stdout: '',
          stderr: 'gog: request failed: dial tcp: lookup gmail.googleapis.com: no such host\n',
          code: 8,
        };
      case 'gone':
        return draftNotFound();
      case 'hang':
        return new Promise((resolve) => {
          const stop = (): void =>
            resolve({
              stdout: '',
              stderr: '',
              code: null,
              spawnError: Object.assign(new Error('ABORT_ERR'), { code: 'ABORT_ERR' }),
            });
          if (signal?.aborted) stop();
          else signal?.addEventListener('abort', stop, { once: true });
        });
      case undefined:
        break;
    }
    const m = missingOnGet.has(argv.id) ? undefined : target.messages.find((candidate) => candidate.id === argv.id);
    if (!m) return draftNotFound();
    const labelIds = relabel(target, m, argv.add, argv.remove);
    return ok({ id: m.id, threadId: m.threadId ?? m.id, labelIds });
  };

  const seq: DraftCounters = { ...NO_COUNTERS };
  const drafts = createDraftModel({ toApi, nowMs, seq });
  const state = draftStateSync(opts.stateDir, [userBox, workBox], seq);
  const reads = readTimes(opts.stateDir, nowMs);
  const compose: ReadonlySet<GmailFixtureComposeOutcome> = opts.composeOutcomes ?? new Set();
  /** Seeds the `lossy-draft` draft into the first mailbox unless it is there, or was there and left (sent, deleted, revised). */
  const seedLossyDraft = (): boolean => {
    if (!compose.has('lossy-draft')) return false;
    if (userBox.drafts.has(FIXTURE_LOSSY_DRAFT_ID) || userBox.deleted.some((d) => d.id === FIXTURE_LOSSY_MESSAGE_ID))
      return false;
    drafts.seed(
      userBox,
      {
        draftId: FIXTURE_LOSSY_DRAFT_ID,
        messageId: '',
        threadId: '',
        to: ['priya@example.com'],
        cc: [],
        bcc: [],
        subject: 'Offsite plan',
        body: 'Here is the offsite plan.\n\nDay 1: Workshops\nDay 2: Hike',
        bodyHtml: LOSSY_DRAFT_HTML,
        appended: '',
        files: [],
        inReplyTo: null,
      },
      FIXTURE_LOSSY_MESSAGE_ID,
    );
    return true;
  };
  if (compose.has('lossy-draft')) {
    state.load();
    if (seedLossyDraft()) state.save();
  }
  /** The draft a drafts command names (its first positional after the subcommand). */
  const draftTarget = (args: readonly string[]): string | undefined => args.slice(3).find((a) => !a.startsWith('--'));
  /** A forced compose outcome for this drafts command, or null to answer it as usual. */
  const composeOutcome = (
    target: FixtureMailbox,
    args: readonly string[],
    stdin: string | undefined,
    signal: AbortSignal | undefined,
  ): GogRunResult | Promise<GogRunResult> | null => {
    const sub = args[2] ?? '';
    if (compose.has('save-fail') && COMPOSE_SAVES.has(sub))
      return { stdout: '', stderr: 'gog: fatal: stub draft save failure injected\n', code: 1 };
    if (sub !== 'send') return null;
    if (compose.has('send-hang'))
      return new Promise((resolve) => {
        const stop = (): void =>
          resolve({
            stdout: '',
            stderr: '',
            code: null,
            spawnError: Object.assign(new Error('ABORT_ERR'), { code: 'ABORT_ERR' }),
          });
        if (signal?.aborted) stop();
        else signal?.addEventListener('abort', stop, { once: true });
      });
    if (compose.has('send-lost-unsent')) return lostReply();
    if (compose.has('send-lost-gone')) {
      const id = draftTarget(args);
      if (id === undefined || !target.drafts.has(id)) return null;
      drafts(target, ['gmail', 'drafts', 'delete', id, '--force'], undefined);
      return lostReply();
    }
    if (compose.has('send-lost')) {
      const sent = drafts(target, args, stdin);
      return sent.code === 0 ? lostReply() : sent;
    }
    return null;
  };
  /** `lossy-changed`: the lossy draft's first read is answered, then the draft gets a new revision. */
  const changeLossyAfterRead = (target: FixtureMailbox, args: readonly string[], result: GogRunResult): void => {
    if (!compose.has('lossy-changed') || target !== userBox || args[2] !== 'get' || result.code !== 0) return;
    if (draftTarget(args) !== FIXTURE_LOSSY_DRAFT_ID) return;
    if (userBox.drafts.get(FIXTURE_LOSSY_DRAFT_ID)?.messageId !== FIXTURE_LOSSY_MESSAGE_ID) return;
    drafts.editExternally(userBox, FIXTURE_LOSSY_DRAFT_ID, (d) => ({
      ...d,
      body: `${d.body}\n\nEdited in Gmail.`,
      bodyHtml: `${d.bodyHtml ?? ''}<p>Edited in Gmail.</p>`,
    }));
  };

  const spawnFn: GogSpawnFn = async (args, env, _signal, stdin) => {
    invocations.push({ args: [...args], env });
    calls.push({ command: commandOf(args), args: [...args], joined: args.join(' ') });

    if (opts.failure) return { stdout: '', stderr: opts.failure.stderr, code: opts.failure.code };
    if (opts.stdoutOverride !== undefined) return { stdout: opts.stdoutOverride, stderr: '', code: 0 };

    const token = env.GOG_ACCESS_TOKEN;
    if (!token) return gErr(401, 'UNAUTHENTICATED', 'Request had invalid authentication credentials.', 'authError');
    const work = token.startsWith(WORK_TOKEN_PREFIX);
    box = work ? workBox : userBox;
    messages = box.messages;
    if (opts.unauthorizedUntilRefresh && token === fixtureTokens().accessToken) {
      return gErr(401, 'UNAUTHENTICATED', 'Request had invalid authentication credentials.', 'authError');
    }

    // Every command sees what another process's fixture wrote before it.
    state.load();
    // gog gmail drafts <sub> …: the writer's argv, with its own flag rules.
    if (args[0] === 'gmail' && args[1] === 'drafts') {
      if (args[2] === 'send') {
        seq.sendCalls += 1;
        state.save();
      }
      if (opts.quotaContention && QUOTA_WRITES.has(args[2] ?? '') && nowMs() - reads.last(box) < 1_000)
        return gErr(429, 'RESOURCE_EXHAUSTED', 'Too many concurrent requests for user.', 'rateLimitExceeded');
      const forced = composeOutcome(box, args, stdin, _signal);
      if (forced instanceof Promise) return forced;
      const result = forced ?? drafts(box, args, stdin);
      if (!forced) changeLossyAfterRead(box, args, result);
      state.save();
      return result;
    }
    // gog gmail messages modify <id> …: a message's labels (message stars).
    if (args[0] === 'gmail' && args[1] === 'messages' && args[2] === 'modify') {
      const result = modify(box, args, _signal);
      if (result instanceof Promise) return result;
      state.save();
      return result;
    }

    // Every command past this point is a read.
    if (opts.readFailureFile && existsSync(opts.readFailureFile))
      return gErr(503, 'UNAVAILABLE', 'Fixture outage sentinel-private', 'backendError');
    if (opts.quotaContention) reads.note(box);
    if (opts.readDelayMs) {
      const readBox = box;
      await new Promise((resolve) => setTimeout(resolve, opts.readDelayMs));
      if (opts.quotaContention) reads.note(readBox);
      // Another call may have switched the mailbox while this one waited.
      box = readBox;
      messages = readBox.messages;
      state.load();
    }

    const positional = args.filter((a) => !a.startsWith('--'));
    const flag = (name: string): string | undefined => {
      const i = args.indexOf(`--${name}`);
      return i >= 0 ? args[i + 1] : undefined;
    };

    if (
      args.some(
        (a) =>
          a.startsWith('--') &&
          !a.startsWith('--enable-commands-exact=') &&
          ![
            '--params',
            '--format',
            '--out',
            '--body-format',
            '--max',
            '--page',
            '--json',
            '--no-input',
            '--readonly',
            '--gmail-no-send',
            '--full',
          ].includes(a),
      )
    )
      return { stdout: '', stderr: 'unknown flag --cursor', code: 2 };

    // gog gmail messages search <q>
    if (positional[0] === 'gmail' && positional[1] === 'messages' && positional[2] === 'search') {
      if (rateLimitOnce.delete('search')) {
        return gErr(429, 'RESOURCE_EXHAUSTED', 'Too many concurrent requests for user.', 'rateLimitExceeded');
      }
      const all = sorted().filter((m) => !missingOnGet.has(m.id));
      const offset = Number(flag('page') ?? '0');
      const max = Math.min(Number(flag('max') ?? String(GOG_SEARCH_PAGE_SIZE)), pageSize);
      const slice = all.slice(offset, offset + max);
      const body: Record<string, unknown> = {
        messages: slice.map((m) => (opts.searchShape === 'flat' ? toFlat(m) : toApi(m))),
        resultSizeEstimate: all.length,
      };
      if (offset + max < all.length) body.nextPageToken = String(offset + max);
      return ok(body);
    }

    if (positional[0] === 'gmail' && positional[1] === 'attachment') {
      const output = flag('out');
      if (!output) return { code: 2, stdout: '', stderr: '--out required' };
      const message = messages.find((candidate) => candidate.id === positional[2]);
      const attachmentId = positional[3];
      const part =
        message && toApi(message).payload?.parts?.find((candidate) => candidate.body?.attachmentId === attachmentId);
      const declared = message?.attachments?.find((candidate) => candidate.attachmentId === attachmentId);
      const missing =
        declared?.missing === true || (message?.bodyMissing === true && attachmentId === message.bodyAttachmentId);
      if (!part || missing) return gErr(404, 'NOT_FOUND', 'Requested entity was not found.', 'notFound');
      const bytes = declared?.dataBase64;
      const data = bytes ? Buffer.from(bytes, 'base64') : Buffer.from('<p>Fixture attachment body</p>');
      writeFileSync(output, data, { mode: 0o600 });
      return ok({ path: output, size: data.length });
    }
    // gog gmail raw <id> [--format full|metadata|minimal|raw]: as pinned gog v0.40.0, an unknown format and a
    // `--enable-commands-exact` list without `gmail.raw` exit 2 (usage) before any Gmail call.
    if (positional[0] === 'gmail' && positional[1] === 'raw') {
      const exact = args.find((a) => a.startsWith('--enable-commands-exact='));
      if (exact !== undefined && !exact.slice('--enable-commands-exact='.length).split(',').includes('gmail.raw'))
        return { stdout: '', stderr: 'command "gmail raw" is not enabled', code: 2 };
      const format = flag('format') ?? 'full';
      if (!['full', 'metadata', 'minimal', 'raw'].includes(format))
        return { stdout: '', stderr: `invalid --format: "${format}"`, code: 2 };
      const id = positional[2] ?? '';
      if (rateLimitOnce.delete(id)) {
        return gErr(429, 'RESOURCE_EXHAUSTED', 'Too many concurrent requests for user.', 'rateLimitExceeded');
      }
      const m = missingOnGet.has(id) ? undefined : byId().get(id);
      if (!m) return gErr(404, 'NOT_FOUND', 'Requested entity was not found.', 'notFound');
      const resource = toApi(m);
      // Gmail's metadata format: the labels and the headers, no body and no parts.
      if (format === 'metadata' && resource.payload) {
        const { parts: _parts, body: _body, ...head } = resource.payload;
        return ok({ ...resource, payload: head });
      }
      return ok(resource);
    }

    // gog api call gmail v1 <method> --params <json>
    if (positional[0] === 'api' && positional[1] === 'call') {
      const method = positional[4];
      const params = JSON.parse(flag('params') ?? '{}') as Record<string, unknown>;
      if (method === 'users.messages.list') {
        const offset = Number(params.pageToken ?? 0),
          max = Math.min(Number(params.maxResults ?? 25), pageSize);
        const all = sorted().filter((m) => !missingOnGet.has(m.id));
        const slice = all.slice(offset, offset + max);
        return ok({
          messages: slice.map((m) => ({ id: m.id, threadId: m.threadId ?? m.id })),
          resultSizeEstimate: all.length,
          ...(offset + max < all.length ? { nextPageToken: String(offset + max) } : {}),
        });
      }
      if (method === 'users.getProfile') {
        return ok({
          emailAddress: work ? FIXTURE_WORK_EMAIL : FIXTURE_SELF_EMAIL,
          messagesTotal: messages.length,
          threadsTotal: messages.length,
          historyId: String(maxHistory()),
        });
      }
      if (method === 'users.history.list') {
        const start = Number(params.startHistoryId ?? '0');
        if (!Number.isFinite(start) || start < FIXTURE_HISTORY_BASE) {
          return gErr(404, 'NOT_FOUND', 'Requested entity was not found.', 'notFound');
        }
        // Messages added, and (R69) draft revisions removed, after startHistoryId, in history order.
        const changes = [
          ...messages
            .filter((m) => (m.historyId ?? 0) > start)
            .map((m) => ({
              at: m.historyId ?? 0,
              entry: { messagesAdded: [{ message: { id: m.id, threadId: m.threadId ?? m.id } }] },
            })),
          ...box.deleted
            .filter((d) => d.historyId > start)
            .map((d) => ({
              at: d.historyId,
              entry: { messagesDeleted: [{ message: { id: d.id, threadId: d.threadId } }] },
            })),
          // Label changes (message stars): the message's own entry, as Gmail reports one.
          ...[...box.labels]
            .filter(([, change]) => change.historyId > start)
            .map(([id, change]) => {
              const threadId = byId().get(id)?.threadId ?? id;
              return { at: change.historyId, entry: { [change.kind]: [{ message: { id, threadId } }] } };
            }),
        ].sort((a, b) => a.at - b.at);
        const body: Record<string, unknown> = { historyId: String(maxHistory()) };
        const offset = Number(params.pageToken ?? 0);
        const max = Math.min(Number(params.maxResults ?? 25), pageSize);
        const page = changes.slice(offset, offset + max);
        if (offset + max < changes.length) body.nextPageToken = String(offset + max);
        if (page.length > 0) body.history = page.map((c) => ({ id: String(c.at), ...c.entry }));
        return ok(body);
      }
      return gErr(404, 'NOT_FOUND', `no fixture route for ${String(method)}`, 'notFound');
    }

    return gErr(404, 'NOT_FOUND', `no fixture route for ${positional.join(' ')}`, 'notFound');
  };

  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=UTF-8' } });

  /** OAuth token endpoint only — gog owns every Gmail HTTP call now. */
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === GOOGLE_TOKEN_URL || url.endsWith('/token')) {
      const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
      if (form.grant_type === 'refresh_token') {
        refreshCount += 1;
        if ((opts.refreshStatus ?? 200) !== 200) {
          return json(opts.refreshStatus ?? 500, { error: 'invalid_grant', error_description: 'Bad Request' });
        }
        // A refreshed token stays in its own mailbox, and keeps its own grant:
        // the reply reports no scope, so the credential's scope is kept, and a
        // read-only grant ('oauth-no-compose') is never widened by a refresh.
        const prefix = form.refresh_token?.startsWith(WORK_TOKEN_PREFIX) ? WORK_TOKEN_PREFIX : 'fixture-';
        return json(200, {
          access_token: `${prefix}access-token-${refreshCount}`,
          expires_in: 3599,
          token_type: 'Bearer',
          refresh_token_expires_in: 604797,
        });
      }
      // A code exchange: the form names no scope, so the fake cannot know the
      // grant and reports none rather than assert one.
      return json(200, {
        access_token: 'fixture-access-token',
        refresh_token: 'fixture-refresh-token',
        expires_in: 3599,
        token_type: 'Bearer',
        refresh_token_expires_in: 604799,
      });
    }
    return json(404, { error: { code: 404, message: `no fixture route for ${url}`, status: 'NOT_FOUND' } });
  }) as FetchImpl;

  return {
    spawnFn,
    fetchImpl,
    invocations,
    calls,
    messages: userMessages,
    addMessage: (m) => {
      userMessages.push(m);
    },
    currentHistoryId: () => {
      state.load();
      return String(historyOf(userBox));
    },
    refreshCount: () => refreshCount,
    setStarred: (id, on) => {
      state.load();
      const found = boxOf(id);
      if (!found) return false;
      relabel(found.box, found.message, on ? ['STARRED'] : [], on ? [] : ['STARRED']);
      state.save();
      return true;
    },
    labelIdsOf: (id) => {
      state.load();
      const found = boxOf(id);
      return found ? labelsOf(found.box, found.message).labelIds : null;
    },
    starWrites: () => [...starWrites],
  };
}

/** A message's labels and history id: its last label change, else its own. */
function labelsOf(box: FixtureMailbox, m: FixtureGmailMessage): { labelIds: string[]; historyId: number } {
  const change = box.labels.get(m.id);
  return change
    ? { labelIds: [...change.labelIds], historyId: change.historyId }
    : { labelIds: m.labelIds ?? ['INBOX'], historyId: m.historyId ?? FIXTURE_HISTORY_BASE };
}

/** `gmail messages modify <id> --add|--remove <labels>`, under gog's rules (exit 2 on usage), as the stub reads it. */
function parseModifyArgv(args: readonly string[]): { id: string; add: string[]; remove: string[] } | GogRunResult {
  let id: string | undefined;
  let add = '',
    remove = '';
  for (let i = 3; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--add' || arg === '--remove') {
      const value = args[(i += 1)];
      if (value === undefined) return usage(`${arg} needs a value`);
      if (arg === '--add') add = value;
      else remove = value;
    } else if (arg.startsWith('--add=')) add = arg.slice('--add='.length);
    else if (arg.startsWith('--remove=')) remove = arg.slice('--remove='.length);
    else if (arg.startsWith('--enable-commands-exact=')) {
      if (
        !arg
          .slice(arg.indexOf('=') + 1)
          .split(',')
          .includes('gmail.messages.modify')
      )
        return usage('command gmail messages modify is not enabled');
    } else if (arg === '--readonly') return usage('refused under --readonly');
    else if (['--json', '--no-input', '--gmail-no-send'].includes(arg)) continue;
    else if (arg.startsWith('--')) return usage(`unknown flag ${arg}`);
    else if (id !== undefined) return usage('unexpected argument');
    else id = arg;
  }
  if (id === undefined) return usage('a message id is required');
  if (!add && !remove) return usage('--add or --remove is required');
  const list = (v: string): string[] => v.split(',').filter((l) => l.length > 0);
  return { id, add: list(add), remove: list(remove) };
}

// ─── draft model ───────────────────────────────────────────────────────────
//
// The rules are in the header comment; seeds/gog-fixture/gog-stub.sh mirrors them.

/** One fixture mailbox: its messages, its drafts and the last history id it handed out. */
interface FixtureMailbox {
  self: string;
  messages: FixtureGmailMessage[];
  drafts: Map<string, FixtureDraft>;
  lastHistory: number;
  /** The ids in `messages` the draft model wrote (draft revisions and sent messages); the rest is the read corpus. */
  written: Set<string>;
  /** R69: draft revisions that left the mailbox (replaced, sent or deleted), at the history id that removed each. */
  deleted: FixtureDeletion[];
  /** Message stars: each relabelled message's labels, at the history id of its last change. */
  labels: Map<string, FixtureLabelChange>;
}

/** A message's labels after `gmail messages modify`, and how `users.history.list` reports the change. */
interface FixtureLabelChange {
  labelIds: string[];
  historyId: number;
  kind: 'labelsAdded' | 'labelsRemoved';
}

/** A message the draft model removed, as `users.history.list` reports it (`messagesDeleted`). */
interface FixtureDeletion {
  id: string;
  threadId: string;
  historyId: number;
}

/** The id counters, shared by both mailboxes so an id never names a draft or message in two. */
interface DraftCounters {
  draft: number;
  revision: number;
  sent: number;
  /**
   * Every `drafts send` that reached the fake, whether or not its draft exists or it sent (a lost or refused send
   * counts too): the dispatch counter tests read through `fixtureSendCalls`. Not an id counter.
   */
  sendCalls: number;
}
const NO_COUNTERS: DraftCounters = { draft: 0, revision: 0, sent: 0, sendCalls: 0 };

// ─── shared draft state (stateDir) ─────────────────────────────────────────
//
// Main writes through one fixture and the backfill worker reads through a fresh
// one per check, in another process (Ruling R66). With `stateDir` the draft
// model (each mailbox's drafts, written messages and last history id, and the
// counters) lives in one JSON file there. Every command loads it first, and a
// drafts command that changed it writes it back whole (temp file + rename), so
// a reader never sees half a file. Load, command and save run with no await
// between them, so two fixtures in one process cannot lose each other's
// update; across processes only main writes. The read corpus is never saved.

const DRAFT_STATE_FILE = 'gmail-fixture-drafts.json';

/** The draft writes Gmail's quota refuses under `quotaContention`. */
const QUOTA_WRITES: ReadonlySet<string> = new Set(['create', 'update', 'reply', 'forward', 'send', 'delete']);

/**
 * When each mailbox was last read (`quotaContention`): in `stateDir` (one file per mailbox) so fixtures in other
 * processes see it, else in this fixture alone.
 */
function readTimes(
  stateDir: string | undefined,
  nowMs: () => number,
): { note(box: FixtureMailbox): void; last(box: FixtureMailbox): number } {
  const local = new Map<string, number>();
  const file = (box: FixtureMailbox): string => join(stateDir ?? '', `gmail-fixture-read-${box.self}`);
  return {
    note(box) {
      const at = nowMs();
      if (stateDir === undefined) local.set(box.self, at);
      else writeFileSync(file(box), String(at));
    },
    last(box) {
      if (stateDir === undefined) return local.get(box.self) ?? 0;
      try {
        return Number(readFileSync(file(box), 'utf8')) || 0;
      } catch {
        return 0;
      }
    },
  };
}

interface SavedMailbox {
  lastHistory: number;
  drafts: FixtureDraft[];
  messages: FixtureGmailMessage[];
  /** Absent in a file written before R69. */
  deleted?: FixtureDeletion[];
  /** Absent in a file written before message stars. */
  labels?: Array<[string, FixtureLabelChange]>;
}

interface SavedDraftState {
  seq: DraftCounters;
  /** By the mailbox's own address. */
  mailboxes: Record<string, SavedMailbox>;
}

function draftStateOf(boxes: readonly FixtureMailbox[], seq: DraftCounters): SavedDraftState {
  const mailboxes: Record<string, SavedMailbox> = {};
  for (const box of boxes)
    mailboxes[box.self] = {
      lastHistory: box.lastHistory,
      drafts: [...box.drafts.values()],
      messages: box.messages.filter((m) => box.written.has(m.id)),
      deleted: [...box.deleted],
      labels: [...box.labels],
    };
  return { seq: { ...seq }, mailboxes };
}

/** Replaces the draft model in `boxes` and `seq` with `state`, leaving each mailbox's read corpus in place. */
function applyDraftState(boxes: readonly FixtureMailbox[], seq: DraftCounters, state: SavedDraftState | null): void {
  // A file written before `sendCalls` has none: it starts at 0.
  Object.assign(seq, NO_COUNTERS, state?.seq);
  for (const box of boxes) {
    const saved = state?.mailboxes[box.self];
    // In place: the fixture hands out its first mailbox's array as `messages`.
    for (let i = box.messages.length - 1; i >= 0; i -= 1)
      if (box.written.has(box.messages[i]?.id ?? '')) box.messages.splice(i, 1);
    box.messages.push(...(saved?.messages ?? []));
    box.written = new Set((saved?.messages ?? []).map((m) => m.id));
    box.drafts = new Map((saved?.drafts ?? []).map((d) => [d.draftId, d]));
    box.lastHistory = saved?.lastHistory ?? 0;
    box.deleted = [...(saved?.deleted ?? [])];
    box.labels = new Map(saved?.labels ?? []);
  }
}

/**
 * How many `drafts send` commands reached the fixture whose `stateDir` is `stateDir` (main's gog home), in every
 * process, whatever each answered. 0 before the first draft write.
 */
export function fixtureSendCalls(stateDir: string): number {
  return readDraftState(join(stateDir, DRAFT_STATE_FILE))?.seq.sendCalls ?? 0;
}

/** The saved state, or null before the first draft was written. */
function readDraftState(file: string): SavedDraftState | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SavedDraftState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function writeDraftState(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, file);
}

/** The fixture's two sync points with the state file; both do nothing without a `stateDir`. */
function draftStateSync(
  stateDir: string | undefined,
  boxes: readonly FixtureMailbox[],
  seq: DraftCounters,
): { load(): void; save(): void } {
  if (stateDir === undefined) return { load: () => {}, save: () => {} };
  const file = join(stateDir, DRAFT_STATE_FILE);
  let loaded = '';
  return {
    load: () => {
      applyDraftState(boxes, seq, readDraftState(file));
      loaded = JSON.stringify(draftStateOf(boxes, seq));
    },
    save: () => {
      const text = JSON.stringify(draftStateOf(boxes, seq));
      if (text === loaded) return;
      writeDraftState(file, text);
      loaded = text;
    },
  };
}

type FixtureFile = Omit<FixtureGmailAttachment, 'attachmentId'>;
type RecipientField = 'to' | 'cc' | 'bcc';

/** A draft as gog was given it; its current revision is the message `messageId`. */
interface FixtureDraft {
  draftId: string;
  messageId: string;
  threadId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** The user's text (a forward's note). */
  body: string;
  bodyHtml?: string | undefined;
  /** What follows the text: a reply's quote or a forward's original message; '' when none. */
  appended: string;
  /** A reply's quote, kept so `drafts update --quote` can put it back. */
  quote?: string;
  files: FixtureFile[];
  /** The original's Message-ID for a reply, else null. */
  inReplyTo: string | null;
}

/** The mailbox's current history id: never lower than one it handed out. */
function historyOf(box: FixtureMailbox): number {
  return Math.max(FIXTURE_HISTORY_BASE, box.lastHistory, ...box.messages.map((m) => m.historyId ?? 0));
}

/** The flags each drafts subcommand takes (besides the global `--json --no-input --enable-commands-exact=`). */
const DRAFT_SUB_FLAGS: Record<string, readonly string[]> = {
  create: ['to', 'cc', 'bcc', 'subject', 'attach', 'body-file', 'body-html-file'],
  update: ['to', 'cc', 'bcc', 'subject', 'attach', 'body-file', 'body-html-file', 'clear-attachments', 'quote'],
  reply: ['to', 'cc', 'bcc', 'subject', 'attach', 'body-file', 'body-html-file', 'no-quote'],
  forward: ['to', 'cc', 'bcc', 'note-file', 'skip-attachments'],
  get: [],
  list: ['all'],
  send: [],
  delete: ['force'],
};
const DRAFT_VALUE_FLAGS = new Set(['to', 'cc', 'bcc', 'subject', 'attach']);
const DRAFT_GLOBAL_FLAGS = ['json', 'no-input', 'readonly', 'gmail-no-send'];

interface DraftArgv {
  sub: string;
  target: string | undefined;
  values: Map<string, string[]>;
  flags: Set<string>;
  enabled: string[] | undefined;
}

const usage = (message: string): GogRunResult => ({ stdout: '', stderr: `gog: ${message}\n`, code: 2 });

/** What real gog prints for a draft or message Gmail no longer has (exit 5, not_found). */
const draftNotFound = (): GogRunResult => ({
  stdout: JSON.stringify({
    error: {
      code: 404,
      message: 'Requested entity was not found.',
      errors: [{ message: 'Requested entity was not found.', domain: 'global', reason: 'notFound' }],
      status: 'NOT_FOUND',
    },
  }),
  stderr: 'gog: request failed: Requested entity was not found.\n',
  code: 5,
});

const okResult = (body: unknown): GogRunResult => ({ stdout: JSON.stringify(body), stderr: '', code: 0 });

const isBlank = (text: string | undefined): boolean => text === undefined || text.trim().length === 0;

function parseDraftArgv(args: readonly string[]): DraftArgv | GogRunResult {
  const sub = args[2] ?? '';
  const allowed = DRAFT_SUB_FLAGS[sub];
  if (!allowed) return usage(`unknown command gmail drafts ${sub}`);
  const argv: DraftArgv = { sub, target: undefined, values: new Map(), flags: new Set(), enabled: undefined };
  for (let i = 3; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (!arg.startsWith('--')) {
      if (argv.target !== undefined) return usage('unexpected argument');
      argv.target = arg;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    const value = eq < 0 ? undefined : arg.slice(eq + 1);
    if (name === 'enable-commands-exact' && value !== undefined) {
      argv.enabled = value.split(',');
    } else if (name === 'body-file' || name === 'body-html-file' || name === 'note-file') {
      // Text comes from stdin only: `--body-file -` or `--body-file=-`.
      const file = value ?? args[++i];
      if (!file || !allowed.includes(name) || (name !== 'body-file' && file !== '-'))
        return usage(`unsupported --${name}`);
      argv.flags.add(name);
      argv.values.set(name, [file]);
    } else if (!allowed.includes(name) && !DRAFT_GLOBAL_FLAGS.includes(name)) {
      return usage(`unknown flag --${name}`);
    } else if (DRAFT_VALUE_FLAGS.has(name)) {
      if (value === undefined) return usage(`--${name} needs a value`);
      argv.values.set(name, [...(argv.values.get(name) ?? []), value]);
    } else {
      if (value !== undefined) return usage(`--${name} takes no value`);
      argv.flags.add(name);
    }
  }
  return argv;
}

/** A recipient flag's addresses; undefined when the flag was not given. */
function recipientsOf(argv: DraftArgv, field: RecipientField): string[] | undefined {
  const values = argv.values.get(field);
  if (values === undefined) return undefined;
  const split = argv.sub !== 'reply'; // reply takes one address per flag
  return values
    .flatMap((v) => (split ? v.split(',') : [v]))
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
}

/** `--attach` files read from disk; undefined when no `--attach` was given. */
function filesOf(argv: DraftArgv): FixtureFile[] | undefined | GogRunResult {
  const values = argv.values.get('attach');
  if (values === undefined) return undefined;
  // create/update split on commas, `\,` keeping one; reply takes one path per flag.
  const paths =
    argv.sub === 'reply' ? values : values.flatMap((v) => v.split(/(?<!\\),/).map((p) => p.replaceAll('\\,', ',')));
  const files: FixtureFile[] = [];
  for (const path of paths) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      return { stdout: '', stderr: 'gog: attachment not readable\n', code: 1 };
    }
    files.push({
      filename: basename(path),
      size: bytes.length,
      mimeType: 'application/octet-stream',
      dataBase64: bytes.toString('base64'),
    });
  }
  return files;
}

const isResult = (value: unknown): value is GogRunResult =>
  value !== null && typeof value === 'object' && 'code' in value && 'stdout' in value;

/** A message's text for a quote or a forward: its text/plain body, else its snippet. */
const originalText = (m: FixtureGmailMessage): string => (m.bodyText ?? m.snippet).trimEnd();

const quoteOf = (m: FixtureGmailMessage): string =>
  `${m.from} wrote:\n${originalText(m)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')}`;

const forwardedOf = (m: FixtureGmailMessage): string =>
  `---------- Forwarded message ---------\nFrom: ${m.from}\nSubject: ${m.subject}\n\n${originalText(m)}`;

/** Adds `address` to `field`, taking it out of the other two (reply's flags add or move, never remove). */
function moveRecipient(draft: Pick<FixtureDraft, RecipientField>, field: RecipientField, address: string): void {
  const key = address.toLowerCase();
  if (draft[field].some((a) => a.toLowerCase() === key)) return;
  for (const f of ['to', 'cc', 'bcc'] as const) draft[f] = draft[f].filter((a) => a.toLowerCase() !== key);
  draft[field].push(address);
}

/**
 * The fixture's `gog gmail drafts …`. Draft and message ids come from `seq`,
 * shared by both mailboxes, so an id never names a draft in two mailboxes.
 */
interface DraftModel {
  (box: FixtureMailbox, args: readonly string[], stdin: string | undefined): GogRunResult;
  /** Puts `draft` in `box` as it is, its one revision the DRAFT message `messageId` on a thread of its own. */
  seed(box: FixtureMailbox, draft: FixtureDraft, messageId: string): void;
  /** An edit made outside Brief: the draft's next revision, with `edit` applied. Nothing when `box` lacks it. */
  editExternally(box: FixtureMailbox, draftId: string, edit: (draft: FixtureDraft) => FixtureDraft): void;
}

function createDraftModel(deps: {
  toApi: (m: FixtureGmailMessage) => GmailMessage;
  nowMs: () => number;
  seq: DraftCounters;
}): DraftModel {
  const { seq } = deps;
  const pad = (n: number): string => String(n).padStart(6, '0');

  const nextHistory = (box: FixtureMailbox): number => {
    box.lastHistory = historyOf(box) + 1;
    return box.lastHistory;
  };
  /** Takes a message out of the mailbox at the next history id, which history then reports (messagesDeleted). */
  const removeMessage = (box: FixtureMailbox, id: string): void => {
    const i = box.messages.findIndex((m) => m.id === id);
    const removed = box.messages[i];
    if (i >= 0) box.messages.splice(i, 1);
    box.written.delete(id);
    if (removed) box.deleted.push({ id, threadId: removed.threadId ?? id, historyId: nextHistory(box) });
  };
  const addMessage = (box: FixtureMailbox, m: FixtureGmailMessage): void => {
    box.messages.push(m);
    box.written.add(m.id);
  };
  const messageOf = (box: FixtureMailbox, d: FixtureDraft, id: string, label: string): FixtureGmailMessage => {
    const text = d.appended ? `${d.body}\n\n${d.appended}` : d.body;
    return {
      id,
      threadId: d.threadId,
      from: box.self,
      ...(d.to.length > 0 ? { to: d.to.join(', ') } : {}),
      ...(d.cc.length > 0 ? { cc: d.cc.join(', ') } : {}),
      ...(d.bcc.length > 0 ? { bcc: d.bcc.join(', ') } : {}),
      subject: d.subject,
      inReplyTo: d.inReplyTo,
      snippet: text.replace(/\s+/g, ' ').trim().slice(0, 200),
      bodyText: text,
      ...(d.bodyHtml === undefined ? {} : { bodyHtml: d.bodyHtml }),
      internalDate: deps.nowMs(),
      labelIds: [label],
      historyId: nextHistory(box),
      attachments: d.files.map((f, i) => ({ ...f, attachmentId: `${id}-a${i + 1}` })),
    };
  };
  /** A message's attached files, as gog's forward carries them. */
  const attachedFiles = (m: FixtureGmailMessage): FixtureFile[] =>
    (deps.toApi(m).payload?.parts ?? [])
      .filter((p) => typeof p.filename === 'string' && p.filename.length > 0)
      .map((p) => {
        const dataBase64 = m.attachments?.find((part) => part.attachmentId === p.body?.attachmentId)?.dataBase64;
        return {
          filename: p.filename ?? '',
          size: p.body?.size ?? 0,
          mimeType: p.mimeType ?? '',
          ...(dataBase64 === undefined ? {} : { dataBase64 }),
        };
      });

  /** Writes `draft`'s next revision: a new DRAFT message replacing the previous one. */
  const revise = (box: FixtureMailbox, draft: FixtureDraft, newThread: boolean): GogRunResult => {
    removeMessage(box, draft.messageId);
    draft.messageId = `fxd${pad(++seq.revision)}`;
    if (newThread) draft.threadId = draft.messageId;
    box.drafts.set(draft.draftId, draft);
    addMessage(box, messageOf(box, draft, draft.messageId, 'DRAFT'));
    return okResult({
      draftId: draft.draftId,
      message: { id: draft.messageId, threadId: draft.threadId, labelIds: ['DRAFT'] },
      threadId: draft.threadId,
      inReplyTo: draft.inReplyTo,
      references: draft.inReplyTo,
      replyContextSource: draft.inReplyTo === null ? null : 'message',
    });
  };

  const run = (box: FixtureMailbox, args: readonly string[], stdin: string | undefined): GogRunResult => {
    if (args.some((a) => /^--(body|note)(=|$)/.test(a))) {
      return { stdout: '', stderr: 'gog: message text found in argv\n', code: 64 };
    }
    const argv = parseDraftArgv(args);
    if (isResult(argv)) return argv;
    const { sub, target } = argv;
    if (argv.enabled && !argv.enabled.includes(`gmail.drafts.${sub}`)) {
      return usage(`command gmail drafts ${sub} is not enabled`);
    }
    if (sub !== 'get' && sub !== 'list' && argv.flags.has('readonly')) return usage('refused under --readonly');
    if (sub === 'send' && argv.flags.has('gmail-no-send')) return usage('refused under --gmail-no-send');
    const textFile = argv.values.get('body-file')?.[0];
    const text =
      argv.flags.has('body-html-file') && textFile && textFile !== '-'
        ? readFileSync(textFile, 'utf8')
        : argv.flags.has('body-file') || argv.flags.has('note-file')
          ? (stdin ?? '')
          : '';
    const html = argv.flags.has('body-html-file') ? (stdin ?? '') : undefined;
    const files = filesOf(argv);
    if (isResult(files)) return files;
    const original = target === undefined ? undefined : box.messages.find((m) => m.id === target);
    const draft = target === undefined ? undefined : box.drafts.get(target);
    const subject = argv.values.get('subject')?.at(-1);

    switch (sub) {
      case 'create': {
        if (isBlank(subject)) return usage('--subject is required');
        if (isBlank(text)) return usage('a body is required');
        const created: FixtureDraft = {
          draftId: `r${pad(++seq.draft)}`,
          messageId: '',
          threadId: '',
          to: recipientsOf(argv, 'to') ?? [],
          cc: recipientsOf(argv, 'cc') ?? [],
          bcc: recipientsOf(argv, 'bcc') ?? [],
          subject: subject ?? '',
          body: text,
          ...(html === undefined ? {} : { bodyHtml: html }),
          appended: '',
          files: files ?? [],
          inReplyTo: null,
        };
        return revise(box, created, true);
      }
      case 'reply': {
        if (!original) return draftNotFound();
        if (subject !== undefined && isBlank(subject)) return usage('--subject must not be blank');
        if (isBlank(text)) return usage('a body is required');
        const quote = argv.flags.has('no-quote') ? undefined : quoteOf(original);
        const replied: FixtureDraft = {
          draftId: `r${pad(++seq.draft)}`,
          messageId: '',
          threadId: original.threadId ?? original.id,
          to: parseAddressList(original.from).map((a) => a.email),
          cc: [],
          bcc: [],
          subject: subject ?? `Re: ${original.subject}`,
          body: text,
          ...(html === undefined ? {} : { bodyHtml: html }),
          appended: quote ?? '',
          ...(quote === undefined ? {} : { quote }),
          files: files ?? [],
          inReplyTo: original.messageIdHeader ?? `<${original.id}@fixture.example>`,
        };
        for (const field of ['to', 'cc', 'bcc'] as const)
          for (const address of recipientsOf(argv, field) ?? []) moveRecipient(replied, field, address);
        return revise(box, replied, false);
      }
      case 'forward': {
        if (!original) return draftNotFound();
        const forwarded: FixtureDraft = {
          draftId: `r${pad(++seq.draft)}`,
          messageId: '',
          threadId: '',
          to: recipientsOf(argv, 'to') ?? [],
          cc: recipientsOf(argv, 'cc') ?? [],
          bcc: recipientsOf(argv, 'bcc') ?? [],
          subject: `Fwd: ${original.subject}`,
          body: text,
          appended: forwardedOf(original),
          files: argv.flags.has('skip-attachments') ? [] : attachedFiles(original),
          inReplyTo: null,
        };
        return revise(box, forwarded, true);
      }
      case 'update': {
        if (!draft) return draftNotFound();
        if (isBlank(subject)) return usage('--subject is required');
        if (isBlank(text)) return usage('a body is required');
        const updated: FixtureDraft = {
          ...draft,
          to: recipientsOf(argv, 'to') ?? draft.to,
          cc: recipientsOf(argv, 'cc') ?? draft.cc,
          bcc: recipientsOf(argv, 'bcc') ?? draft.bcc,
          subject: subject ?? '',
          body: text,
          ...(html === undefined ? { bodyHtml: undefined } : { bodyHtml: html }),
          appended: argv.flags.has('quote') && draft.quote !== undefined ? draft.quote : '',
          files: argv.flags.has('clear-attachments') ? [] : (files ?? draft.files),
        };
        return revise(box, updated, false);
      }
      case 'get': {
        const message = draft && box.messages.find((m) => m.id === draft.messageId);
        if (!draft || !message) return draftNotFound();
        return okResult({ draft: { id: draft.draftId, message: deps.toApi(message) } });
      }
      case 'list':
        return okResult({
          drafts: [...box.drafts.values()].map((d) => ({
            id: d.draftId,
            message: { id: d.messageId, threadId: d.threadId },
          })),
        });
      case 'send': {
        if (!draft) return draftNotFound();
        // As Gmail does: a new message with a new API id, keeping the draft message's RFC Message-ID.
        const sentDraft = box.messages.find((m) => m.id === draft.messageId);
        const messageIdHeader = sentDraft?.messageIdHeader ?? `<${draft.messageId}@fixture.example>`;
        removeMessage(box, draft.messageId);
        box.drafts.delete(draft.draftId);
        const id = `fxs${pad(++seq.sent)}`;
        addMessage(box, { ...messageOf(box, draft, id, 'SENT'), messageIdHeader });
        return okResult({ messageId: id, threadId: draft.threadId });
      }
      case 'delete': {
        if (!argv.flags.has('force')) return usage('drafts delete needs --force under --no-input');
        if (!draft) return draftNotFound();
        removeMessage(box, draft.messageId);
        box.drafts.delete(draft.draftId);
        return okResult({ deleted: true, draftId: draft.draftId });
      }
      default:
        return usage(`unknown command gmail drafts ${sub}`);
    }
  };
  return Object.assign(run, {
    seed(box: FixtureMailbox, draft: FixtureDraft, messageId: string): void {
      draft.messageId = messageId;
      draft.threadId = messageId;
      box.drafts.set(draft.draftId, draft);
      addMessage(box, messageOf(box, draft, messageId, 'DRAFT'));
    },
    editExternally(box: FixtureMailbox, draftId: string, edit: (draft: FixtureDraft) => FixtureDraft): void {
      const draft = box.drafts.get(draftId);
      if (draft) revise(box, edit({ ...draft }), false);
    },
  });
}

/**
 * The subcommand path only — never the query or flag values, so a test can
 * say `command === 'gmail messages search'` without the `after:` date
 * leaking in.
 */
function commandOf(args: readonly string[]): string {
  if (args[0] === 'gmail' && args[1] === 'messages' && args[2] === 'search') return 'gmail messages search';
  if (args[0] === 'gmail' && args[1] === 'raw') return 'gmail raw';
  if (args[0] === 'gmail' && args[1] === 'drafts') return `gmail drafts ${args[2] ?? ''}`.trim();
  if (args[0] === 'api' && args[1] === 'call')
    return `api call ${args[2] ?? ''} ${args[3] ?? ''} ${args[4] ?? ''}`.trim();
  return args.filter((a) => !a.startsWith('--')).join(' ');
}
