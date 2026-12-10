/**
 * Mail that a spec puts in the fixture Gmail web app (add-browser-session-sources task 17.1), in place of the removed
 * gog fixture corpora. Call it in `connectGoogleFixture`'s `beforeSignIn`, so the first import reads it, or later, so a
 * later check reads it. Fixture mode only (`BRIEF_GMAIL_FIXTURE=1`).
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { FIXTURE_PDF_BYTES, type AddedGmailMessage } from '../../src/connectors/gmail/browser/__fixtures__/gmailWeb';
import { GOOGLE_FIXTURE_EMAIL } from './googleBrowserFixture';

export type FixtureGmailMessage = AddedGmailMessage;

type FixtureApp = Pick<ElectronApplication, 'evaluate'>;

/** Adds `messages` to the fixture mailbox of `email` (default: the fixture user's mailbox). */
export function addGmailMessages(
  app: FixtureApp,
  messages: readonly FixtureGmailMessage[],
  email: string = GOOGLE_FIXTURE_EMAIL,
): Promise<void> {
  return app.evaluate(
    (_electron, o) => {
      const fixture = (
        globalThis as unknown as {
          __briefBrowserFixture: { addGmailMessage(email: string, m: unknown): void };
        }
      ).__briefBrowserFixture;
      for (const m of o.messages) fixture.addGmailMessage(o.email, m);
    },
    { email, messages: [...messages] },
  );
}

/**
 * Waits until every Gmail account's first import is complete. The browser path reads each message through Gmail's
 * page: 42 messages take about 100 s on a loaded machine, past the 60 s of `settledInboxFixtures`. Call this first.
 */
export async function gmailImportComplete(page: Page, timeout = 240_000): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const accounts = (await window.brief.inspectionSummaries()).filter(
            (row) => row.source === 'gmail' && row.accountId,
          );
          return accounts.length > 0 && accounts.every((row) => row.phase === 'complete');
        }),
      { timeout },
    )
    .toBe(true);
}

/** A file of a fixture message, from its bytes. */
export const fixtureFile = (filename: string, type: string, bytes: Buffer | string) => ({
  filename,
  type,
  base64: Buffer.from(bytes).toString('base64'),
});

/** The local time of the newest reference mail: today at 10:22, or yesterday when that is later than now. */
export function referenceNewestAt(nowMs: number): number {
  const at = new Date(nowMs);
  at.setHours(10, 22, 0, 0);
  if (at.getTime() > nowMs) at.setDate(at.getDate() - 1);
  return at.getTime();
}

/** The reference corpus's message ids (hex, as Gmail's are). */
export const REFERENCE_IDS = {
  pricingAsk: '18c00000000001a1',
  pricingFile: '18c00000000001a2',
  pricingAnswer: '18c00000000001a3',
  release: '18c00000000001a4',
  finalLink: '18c00000000001a5',
  offsite: '18c00000000001a6',
  newsletter: '18c00000000001c1',
} as const;

/**
 * The reference corpus of the removed gog fixture (compact-inbox-density-and-controls D11), for the fixture Gmail web
 * app: the Inbox the five Subframe references draw, beside the fixture mailbox's own 4 messages.
 *
 *   Needs your attention  Anna Lindqvist's "Q3 pricing review": the user's mail, her answer with a file, then her
 *                         plain-text mail at 10:22; Maya Patel's "Release testing" and Riley Chen's "Final link"; Tomás
 *                         Ortega's "Offsite agenda draft" from yesterday, with a file.
 *   Caught up             3 conversations of the same Contacts that the user answered.
 *   Muted by rule         1 newsletter from an Unknown sender.
 *
 * Fictional people and domains only.
 */
export function referenceGmailMessages(
  nowMs: number = Date.now(),
  email: string = GOOGLE_FIXTURE_EMAIL,
): FixtureGmailMessage[] {
  const newest = referenceNewestAt(nowMs);
  /** `minutesAgo` of a mail `minutesBefore` the newest reference mail. */
  const ago = (minutesBefore: number): number => (nowMs - (newest - minutesBefore * 60_000)) / 60_000;
  const me = `Me <${email}>`;
  const file = (filename: string, type: string) =>
    fixtureFile(filename, type, `${filename}: owned synthetic file for the reference capture.\n`);
  const mail = (
    id: string,
    minutesBefore: number,
    fields: Omit<FixtureGmailMessage, 'id' | 'subject' | 'text'> & { subject: string; text: string },
  ): FixtureGmailMessage => ({
    id,
    snippet: fields.text.split('\n')[0]!,
    minutesAgo: ago(minutesBefore),
    labelIds: ['INBOX'],
    to: email,
    ...fields,
  });
  const anna = '"Anna Lindqvist" <anna@example.com>';
  const maya = '"Maya Patel" <maya@example.com>';
  const tomas = '"Tomás Ortega" <tomas@example.com>';
  const jonas = '"Jonas Berg" <jonas@example.com>';
  const day = 24 * 60;
  const pricing = REFERENCE_IDS.pricingAsk;
  return [
    // Needs your attention. The user starts the thread; Anna's two answers both wait.
    mail(pricing, 2 * day + 95, {
      from: me,
      to: 'anna@example.com',
      subject: 'Q3 pricing review',
      text: 'Here are the two pricing options for Q3. Which one do you prefer?\n',
      labelIds: ['SENT'],
    }),
    mail(REFERENCE_IDS.pricingFile, day + 30, {
      threadId: pricing,
      from: anna,
      subject: 'Q3 pricing review',
      text: 'My notes are in the attached sheet.\n',
      files: [file('q3-pricing.xlsx', 'application/vnd.ms-excel')],
    }),
    {
      ...mail(REFERENCE_IDS.pricingAnswer, 0, {
        threadId: pricing,
        from: anna,
        subject: 'Q3 pricing review',
        text: 'I’m fine either way, but we need to land it before the offsite. Could you send your recommendation before Thursday?\n\nThanks, Anna\n',
      }),
      snippet: 'I’m fine either way, but we need to land it before the offsite.',
    },
    mail(REFERENCE_IDS.release, 28, {
      from: maya,
      subject: 'Release testing',
      text: 'Does checkout still fail after you sign in again?\n',
      labelIds: ['UNREAD', 'INBOX'],
    }),
    mail(REFERENCE_IDS.finalLink, 65, {
      from: '"Riley Chen" <riley@example.com>',
      subject: 'Final link',
      text: 'Perfect. Can you send the final link when it’s ready?\n',
      labelIds: ['UNREAD', 'INBOX'],
    }),
    mail(REFERENCE_IDS.offsite, day - 378, {
      from: tomas,
      subject: 'Offsite agenda draft',
      text: 'Could you review the schedule for day two?\n',
      labelIds: ['UNREAD', 'INBOX'],
      files: [file('offsite-agenda.pdf', 'application/pdf')],
    }),
    // Caught up: each answered by the user.
    ...(
      [
        [
          '18c00000000001b1',
          jonas,
          'Venue shortlist',
          'The venue shortlist is in the shared folder.\n',
          'jonas@example.com',
        ],
        [
          '18c00000000001b3',
          maya,
          'Sprint notes',
          'Sprint notes from Tuesday are attached to the ticket.\n',
          'maya@example.com',
        ],
        ['18c00000000001b5', tomas, 'Hotel block', 'The hotel block is held until Friday.\n', 'tomas@example.com'],
      ] as const
    ).flatMap(([id, from, subject, text, to], i) => [
      mail(id, 3 * day + 60 * i, { from, subject, text }),
      mail(`${id.slice(0, -1)}${Number(id.slice(-1)) + 1}`, 3 * day + 60 * i - 30, {
        threadId: id,
        from: me,
        to,
        subject: `Re: ${subject}`,
        text: 'Thanks, noted.\n',
        labelIds: ['SENT'],
      }),
    ]),
    // Muted by rule: an Unknown sender.
    mail(REFERENCE_IDS.newsletter, 2 * day, {
      from: '"Fixture Weekly" <digest@news.example>',
      subject: 'This week at Fixture',
      text: 'Five links for your week.\n',
      labelIds: ['UNREAD', 'INBOX'],
    }),
  ];
}

/** The ids of the fixture user's own 4 messages (`defaultGmailWebMailbox`). */
export const FIXTURE_MAILBOX_IDS = ['18c0000000000001', '18c0000000000002', '18c0000000000003', '18c0000000000004'];

/**
 * Removes the fixture user's own 4 messages, so the mailbox holds only what the spec adds (the removed gog corpora
 * replaced the default mail). Call it before the sign-in.
 */
export function clearFixtureMailbox(app: FixtureApp): Promise<void> {
  return app.evaluate((_electron, ids) => {
    const gmail = (
      globalThis as unknown as {
        __briefBrowserFixture: { gmail: { hide(id: string, how: 'raw' | 'all'): void } };
      }
    ).__briefBrowserFixture.gmail;
    for (const id of ids) gmail.hide(id, 'all');
  }, FIXTURE_MAILBOX_IDS);
}

/** The ids of the removed gog fixture's default six, as hex Gmail ids. */
export const DEFAULT_SIX_IDS = {
  q3: '18c00000000000f1',
  q3Reply: '18c00000000000f2',
  lunch: '18c00000000000f3',
  security: '18c00000000000f4',
  contract: '18c00000000000f5',
  empty: '18c00000000000f6',
} as const;

/** The removed gog fixture's default six messages: 2 work-ish, 2 consumer, 1 automated, 1 threaded reply. */
export function defaultSixGmailMessages(email: string = GOOGLE_FIXTURE_EMAIL): FixtureGmailMessage[] {
  return [
    {
      id: DEFAULT_SIX_IDS.q3,
      from: '"Anna Lopez" <anna@example.com>',
      subject: 'Q3 launch sync',
      snippet: 'Can we move the Q3 launch sync to Thursday?',
      html:
        '<div dir="ltr"><p>Can we move the Q3 launch sync to Thursday?</p>' +
        '<p>Two reasons:</p><ul><li>Design review runs long on Wednesday.</li>' +
        '<li>Priya is out until Thursday morning.</li></ul>' +
        '<p>If that does not work I can do Friday 9am instead.</p><p>— Anna</p></div>',
      minutesAgo: 1,
    },
    {
      id: DEFAULT_SIX_IDS.q3Reply,
      threadId: DEFAULT_SIX_IDS.q3,
      from: `Me <${email}>`,
      to: 'anna@example.com',
      subject: 'Re: Q3 launch sync',
      snippet: "Thursday works 'great'.",
      text: "Thursday works 'great'.\n\nI'll move the invite and re-send.\n",
      minutesAgo: 2,
    },
    {
      id: DEFAULT_SIX_IDS.lunch,
      from: '"Bob Chen" <bob@icloud.com>',
      subject: 'Lunch?',
      snippet: 'Ramen on Friday?',
      html: '<p>Ramen on Friday? There is a new place near the office.</p>',
      minutesAgo: 3,
    },
    {
      id: DEFAULT_SIX_IDS.security,
      from: 'Google <no-reply@accounts.google.com>',
      subject: 'Security alert',
      text: 'A new sign-in on macOS',
      minutesAgo: 4,
    },
    {
      id: DEFAULT_SIX_IDS.contract,
      from: '"Carol Diaz" <carol@partner.example>',
      to: `${email}, anna@example.com`,
      cc: 'bob@icloud.com',
      subject: 'Contract draft',
      snippet: 'Attached the redlines.',
      html: '<p>Attached the redlines. Section 4 is the only one I changed.</p>',
      minutesAgo: 5,
    },
    // No subject, no preview, no body.
    { id: DEFAULT_SIX_IDS.empty, from: 'dave@gmail.com', subject: '', text: '', minutesAgo: 6 },
  ];
}

/**
 * The default six with the file report.pdf on "Q3 launch sync", as the removed in-process Gmail dev fixture held it
 * (its `attachmentFixtures` gave that message report.pdf parts). For specs that read or change that message's files.
 */
export function defaultSixWithQ3Files(email: string = GOOGLE_FIXTURE_EMAIL): FixtureGmailMessage[] {
  const report = fixtureFile('report.pdf', 'application/pdf', FIXTURE_PDF_BYTES);
  return defaultSixGmailMessages(email).map((m) => (m.id === DEFAULT_SIX_IDS.q3 ? { ...m, files: [report] } : m));
}

/** The Unknown sender of the filing corpus's starred message: no other fixture names this address. */
export const FILING_UNKNOWN_SENDER = '"Erin Novak" <erin@unlisted.example>';

/**
 * The filing corpus of the removed gog fixture (complete-uat-ws02-inbox-unread-attention D9), after the default six:
 * two unread Inbox messages, one archived unread (no INBOX), one draft, one sent, one starred Inbox message from an
 * Unknown sender, and 30 more unread Inbox messages ("Digest 1" to "Digest 30"). Every message is its own thread.
 */
export function filingGmailMessages(email: string = GOOGLE_FIXTURE_EMAIL): FixtureGmailMessage[] {
  let n = 0;
  const message = (
    minutes: number,
    labelIds: string[],
    fields: { from: string; to?: string; subject: string; snippet: string },
  ): FixtureGmailMessage => ({
    id: `18c00000000003${(++n).toString(16).padStart(2, '0')}`,
    ...fields,
    text: `${fields.snippet}\n`,
    labelIds,
    minutesAgo: minutes,
  });
  const me = `Me <${email}>`;
  return [
    message(7, ['UNREAD', 'INBOX'], {
      from: '"Anna Lopez" <anna@example.com>',
      subject: 'Budget review notes',
      snippet: 'Notes from the budget review are in the shared folder.',
    }),
    message(8, ['UNREAD', 'INBOX'], {
      from: '"Bob Chen" <bob@icloud.com>',
      subject: 'Weekend hike',
      snippet: 'Still on for the hike on Saturday?',
    }),
    message(9, ['UNREAD'], {
      from: '"Carol Diaz" <carol@partner.example>',
      subject: 'Archived invoice',
      snippet: 'The invoice for September, filed away unread.',
    }),
    message(10, ['DRAFT'], {
      from: me,
      to: 'anna@example.com',
      subject: 'Draft: offsite agenda',
      snippet: 'Agenda ideas for the offsite, not sent yet.',
    }),
    message(11, ['SENT'], {
      from: me,
      to: 'carol@partner.example',
      subject: 'Signed contract',
      snippet: 'Here is the signed contract.',
    }),
    message(12, ['STARRED', 'INBOX'], {
      from: FILING_UNKNOWN_SENDER,
      subject: 'Introduction',
      snippet: 'A mutual friend suggested I write to you.',
    }),
    ...Array.from({ length: 30 }, (_, i) =>
      message(20 + i, ['UNREAD', 'INBOX'], {
        from: '"Fixture Digest" <digest@fixture.example>',
        subject: `Digest ${i + 1}`,
        snippet: `Unread digest number ${i + 1}.`,
      }),
    ),
  ];
}
