/**
 * The media corpus of the removed gog fixture (`BRIEF_GMAIL_FIXTURE_CORPUS=media`, complete-uat-ws07) for the fixture
 * Gmail web app (add-browser-session-sources task 17.1): the Gmail messages of
 * `src/connectors/testing/media/acquisition.json`, with their files' exact bytes. Add them in `connectGoogleFixture`'s
 * `beforeSignIn`, so the first import reads them.
 *
 * A message that the corpus declares `bodyMissing` (its file the source cannot supply) has no browser counterpart: the
 * browser path reads a message and its files from one raw message, so the corpus leaves it out.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fixtureFile, type FixtureGmailMessage } from './gmailFixtureMail';

export const MEDIA_CORPUS = resolve('src/connectors/testing/media');

type CorpusFile = { file: string | null; filename: string; outcome: string };
type CorpusMessage = {
  id: string;
  subject: string;
  minutes: number;
  bodyHtml?: string;
  bodyMissing?: boolean;
  attachments: CorpusFile[];
};

/** The corpus's Gmail messages of the fixture user's mailbox (`user`) and of the second mailbox (`work`). */
export const mediaAcquisition = (
  JSON.parse(readFileSync(join(MEDIA_CORPUS, 'acquisition.json'), 'utf8')) as {
    gmail: Record<'user' | 'work', CorpusMessage[]>;
  }
).gmail;

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  heic: 'image/heic',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  avi: 'video/x-msvideo',
  txt: 'text/plain',
  html: 'text/html',
};
const typeOf = (filename: string): string =>
  TYPES[filename.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';

/** The hex Gmail id of a corpus message (`fxmd0001` → `18c0000000000501`, `fwmd0001` → `18c0000000000601`). */
export const mediaGmailId = (corpusId: string): string =>
  `18c0000000000${corpusId.startsWith('fw') ? '6' : '5'}${corpusId.slice(-2)}`;

/** The corpus messages of `box` as fixture Gmail messages, in the corpus order, without the `bodyMissing` ones. */
export function mediaGmailMessages(box: 'user' | 'work', from = '"Fixture Media" <media@fixture.example>') {
  return mediaAcquisition[box]
    .filter((m) => !m.bodyMissing)
    .map((m): FixtureGmailMessage => ({
      id: mediaGmailId(m.id),
      from,
      subject: m.subject,
      ...(m.bodyHtml ? { html: m.bodyHtml } : { text: `${m.subject}\n` }),
      minutesAgo: m.minutes,
      files: m.attachments
        .filter((a): a is CorpusFile & { file: string } => a.file !== null)
        .map((a) => fixtureFile(a.filename, typeOf(a.filename), readFileSync(join(MEDIA_CORPUS, a.file)))),
    }));
}
