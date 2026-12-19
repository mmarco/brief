/**
 * Test-only offline records for retained Apple readers; never enables Apple acquisition. The Apple Mail and Apple
 * Contacts records are the earlier local data that the removed readers of this Mac left (add-browser-session-sources
 * task 17.10), written straight into brief.db by the seed helpers in src/main/testing.
 */
import { createChatWithFirstTurn, insertAssistantMessage, finishAssistantMessage } from '../../src/db/ask/chats';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { open, type Db } from '../../src/db';
import { runAppleLocalRemoval } from '../../src/main/browser-session/appleUpgrade';
import { disconnectSource, type RetentionPorts } from '../../src/main/sourceRetention';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../../src/db/imessage/imessageAccounts';
import { ensureSourceAccount } from '../../src/db/source/sourceAccounts';
import { createImessageFixture } from '../../src/connectors/imessage/test-fixtures';
import type { ImsgFixtureScenario } from '../../src/connectors/imessage/fixture-core.mjs';
import { ImsgClient } from '../../src/connectors/imessage/imsg-client';
import { runImessageSource } from '../../src/main/imessageSourceDriver';
import {
  seedLocalAppleContacts,
  importLocalAppleContacts,
  LOCAL_CONTACTS_CARDS,
} from '../../src/main/testing/appleContactsSeed';
import { seedLocalAppleMail, type LocalMailMessage } from '../../src/main/testing/appleMailSeed';
import { stepContactProjection } from '../../src/db/contacts/contactProjection';
import { fixturePayload } from '../../src/index/testing/sourceFixture';
import { normalizeContent } from '../../src/shared/node/contentNormalization';
import { putSourceRecord, type SourceRecord } from '../../src/db/source/sourceRecords';
import { appleCalendarRepository } from '../../src/db/apple/appleCalendar';
import { enqueueProjection } from '../../src/db/source/sourceProjection';
import { getSourceConnection } from '../../src/db/source/sourceAccounts';

type FixtureOptions = {
  imessage?: boolean;
  imessageScenario?: ImsgFixtureScenario;
  contacts?: boolean;
  nameMatches?: boolean;
  appleMail?: boolean;
  afterAppleUpgrade?: boolean;
  upcomingContactEvents?: boolean;
  eventTitles?: string[];
  eventSeriesIds?: (string | null)[];
  savedChats?: { question: string; timestamp: number }[];
  now?: number;
  attachmentsRoot?: string;
  scenario?: 'later-arrival';
};
function fixtureOriginals(profile: string, options: FixtureOptions): string {
  const root = options.attachmentsRoot
    ? realpathSync(options.attachmentsRoot)
    : resolve('seeds/imsg-fixture/attachments');
  if (options.attachmentsRoot) {
    const child = relative(profile, root);
    if (!child || child.startsWith('..') || isAbsolute(child))
      throw Error('retained-fixture-originals-outside-profile');
  }
  return root;
}
async function seedMessages(
  db: Db,
  profile: string,
  options: FixtureOptions,
  attachmentsRoot: string,
  signal: AbortSignal,
): Promise<void> {
  const now = options.now ?? Date.now();
  const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, now - 365 * 86400000);
  const fixture = createImessageFixture({
    now,
    attachmentsRoot,
    scenario: options.imessageScenario ?? options.scenario,
  });
  const client = new ImsgClient({
    binaryPath: '/unused-offline-fixture',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    dbPath: '/fixture/chat.db',
    respawn: false,
    stderr: () => {},
  });
  try {
    await runImessageSource(db, client, account, {
      region: 'US',
      signal,
      now: () => now,
      days: 365,
      attachmentsRoot,
      filesRoot: join(profile, 'source-files/imessage'),
    });
  } finally {
    await client.kill();
  }
}
/** The 3 messages of the earlier local Mail store, received in the last day before `now`. */
function localMailMessages(now: number): LocalMailMessage[] {
  const file = { name: 'test.pdf', mimeType: 'application/pdf', bytes: 'pdf' };
  const message = (
    key: string,
    subject: string,
    sender: LocalMailMessage['sender'],
    to: string,
    agoMs: number,
  ): LocalMailMessage => ({
    key,
    subject,
    sender,
    to: [to],
    rfcMessageId: `<fixture-${sender.value.split(/[.@]/)[0]}-1@example.com>`,
    receivedAt: now - agoMs,
    body: 'Fixture message body',
    file,
  });
  return [
    message(
      '1',
      'Q3 launch sync',
      { value: 'anna.lopez@example.com', name: 'Anna Lopez' },
      'team@example.com',
      3_600_000,
    ),
    message(
      '2',
      'Lunch this week?',
      { value: 'tomas.pereira@example.com', name: 'Tomas Pereira' },
      'me@example.com',
      7_200_000,
    ),
    message(
      '3',
      'Re: Quarterly check-in agenda',
      { value: 'priya@example.com', name: 'Priya Singh' },
      'me@example.com',
      86_400_000,
    ),
  ];
}
async function seedMail(db: Db, profile: string, now: number): Promise<void> {
  await seedLocalAppleMail(db, join(profile, 'source-files/apple-mail'), localMailMessages(now));
}

function seedUpcomingContactEvents(
  db: Db,
  now: number,
  titles = ['Fixture design review', 'Fixture follow-up'],
  seriesIds?: (string | null)[],
): void {
  const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:fixture');
  const generation = getSourceConnection(db, account.id).generation;
  for (const [index, title] of titles.entries()) {
    const start = now + (index + 1) * 86_400_000;
    const payload = fixturePayload(`contact-upcoming-${index}`, 'apple-calendar');
    if (payload.source !== 'apple-calendar') throw Error('calendar-fixture-source');
    payload.title = title;
    if (seriesIds) {
      payload.seriesId = seriesIds[index] ?? null;
      payload.series = payload.seriesId ? { state: 'unavailable' } : null;
    }
    payload.timestamp = start;
    payload.occurrenceKey = String(start);
    payload.start = { instant: start, date: null, timeZone: 'UTC' };
    payload.end = { instant: start + 3_600_000, date: null, timeZone: 'UTC' };
    payload.participants = payload.participants.map((party) => ({
      ...party,
      address: 'mailto:anna@example.com',
      value: 'anna@example.com',
      name: 'Anna Lopez',
    }));
    const record: SourceRecord = {
      id: `apple-calendar:${payload.nativeKey}`,
      account_id: account.id,
      native_key: payload.nativeKey,
      kind: 'apple-calendar',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    db.transaction(() => {
      putSourceRecord(db, record);
      appleCalendarRepository.write(db, record, { payload, normalized: normalizeContent(payload) });
      enqueueProjection(db, record, generation);
    })();
  }
}
async function keepFixtureData(db: Db, options: FixtureOptions): Promise<void> {
  // All clients have settled; no native helper or credential was created.
  const ports: RetentionPorts = {
    quiesce: async () => {},
    release: async () => {},
    deleteRecords: async () => {
      throw Error('unexpected-retained-fixture-delete');
    },
    cleanupFiles: async () => {
      throw Error('unexpected-retained-fixture-delete');
    },
  };
  for (const [source, enabled] of [
    ['imessage', options.imessage],
    ['apple-mail', options.appleMail],
    ['apple-contacts', options.contacts],
  ] as const) {
    if (enabled && (await disconnectSource(db, source, 'keep', ports)).cleanup !== 'complete')
      throw Error('retained-fixture-keep-incomplete');
  }
}
async function settleContacts(db: Db, signal: AbortSignal): Promise<void> {
  for (let pass = 0; pass < 20; pass++) if (!(await stepContactProjection(db, 'US', signal))) return;
  throw Error('retained-fixture-contact-projection-incomplete');
}
export async function seedRetainedAppleFixtures(profile: string, options: FixtureOptions): Promise<void> {
  if (existsSync(join(profile, 'DevToolsActivePort'))) throw Error('retained-fixture-requires-unlaunched-profile');
  const attachmentsRoot = fixtureOriginals(profile, options);
  const db = open(join(profile, 'brief.db'));
  try {
    if (db.prepare("SELECT 1 FROM source_accounts WHERE source IN ('imessage','apple-contacts') LIMIT 1").get())
      throw Error('retained-fixture-already-seeded');
    const signal = new AbortController().signal;
    // Exercise retained readers in a fresh, already upgraded fixture. No source exists at upgrade time.
    if (options.afterAppleUpgrade) {
      await runAppleLocalRemoval({
        db,
        now: () => options.now ?? Date.now(),
        noticeShown: async () => {
          throw Error('unexpected-existing-apple-account');
        },
        retry: async () => {
          throw Error('unexpected-apple-retention-operation');
        },
      });
    }
    if (options.imessage) await seedMessages(db, profile, options, attachmentsRoot, signal);
    if (options.appleMail) await seedMail(db, profile, options.now ?? Date.now());
    if (options.contacts) {
      const account = seedLocalAppleContacts(db);
      if (options.nameMatches) {
        const alice = LOCAL_CONTACTS_CARDS.find((c) => c.identifier === 'FIXTURE-ALICE')!;
        importLocalAppleContacts(
          db,
          account.id,
          undefined,
          ['lin', 'reversed'].map((variant) => ({
            ...alice,
            identifier: 'FIXTURE-ALICE-' + variant,
            ...(variant === 'lin' ? { middleName: 'Lin' } : { givenName: 'Chen', familyName: 'Alice' }),
            emailAddresses: [{ label: 'home', value: `alice.${variant}@example.org` }],
          })),
        );
      }
    }
    if (options.upcomingContactEvents)
      seedUpcomingContactEvents(db, options.now ?? Date.now(), options.eventTitles, options.eventSeriesIds);
    for (const { question, timestamp } of options.savedChats ?? []) {
      const { userMessageId } = createChatWithFirstTurn(db, { question }, timestamp);
      const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, timestamp);
      finishAssistantMessage(
        db,
        { messageId: assistantMessageId, content: 'Scripted answer.', status: 'complete' },
        timestamp,
      );
    }
    await keepFixtureData(db, options);
    await settleContacts(db, signal);
  } finally {
    db.close();
  }
}

export async function appendRetainedMessageFixture(profile: string, options: FixtureOptions): Promise<void> {
  // Public owner verifies the launch has fully closed; Electron may retain its port file.
  const attachmentsRoot = fixtureOriginals(profile, options);
  const db = open(join(profile, 'brief.db'));
  try {
    if (!db.prepare("SELECT 1 FROM source_accounts WHERE source='imessage' LIMIT 1").get())
      throw Error('retained-fixture-requires-seeded-profile');
    await seedMessages(
      db,
      profile,
      { ...options, scenario: 'later-arrival' },
      attachmentsRoot,
      new AbortController().signal,
    );
    await keepFixtureData(db, { imessage: true });
  } finally {
    db.close();
  }
}
