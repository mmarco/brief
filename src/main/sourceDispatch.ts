import { slackChatMentionSequence } from '../db/slack/slackChatMentions';
import { chatCatalogSignature } from '../db/chat/chatCatalogChanges';
import { whatsappStarredSignature } from '../db/whatsapp/whatsappStarred';
import { contactImportedGroupSignature } from '../db/contacts/contactImportedGroups';
import { gmailMuteCoverageGeneration } from '../db/gmail/gmailThreadMutes';
/**
 * The one dispatch from a BackfillSpec to its source driver (task 11.6), used
 * by the backfill worker and by main's in-process arm
 * (BRIEF_BACKFILL_IN_PROCESS=1). The two differ only in what `env` supplies:
 * where a refreshed Google token goes, which fetch the Google clients use and
 * how the native bindings load. Adding a spec kind is a compile error here
 * until it is dispatched.
 */
import { dirname, join } from 'node:path';
import type { NativeCalendar } from '../connectors/apple-calendar/native/index.js';
import { AppleCalendarSourceError } from '../connectors/apple-calendar/errors.js';
import type { NativeContacts } from '../connectors/apple-contacts/native/index.js';
import { credentialBasis, type GmailTokens } from '../connectors/gmail/auth.js';
import { GogGmailClient } from '../connectors/gmail/gog-client.js';
import { GoogleCalendarClient } from '../connectors/google-calendar/api-client.js';
import { GoogleContactsClient } from '../connectors/google-contacts/api-client.js';
import { GoogleDriveClient } from '../connectors/google-drive/api-client.js';
import { createOutlookGraph } from '../connectors/outlook-mail/graph-client.js';
import type { Db } from '../db/index.js';
import { getSourceConnection } from '../db/source/sourceAccounts.js';
import { changedAccounts, sourceRecordSignatures } from '../db/source/sourceRecords.js';
import type { SourceEnvelope } from '../source/contract.js';
import { runAppleCalendarSource } from './appleCalendarSourceDriver.js';
import { requireDevFixtures } from './devFixturePort.js';
import type { CalendarAccessStatus } from './sources/apple-calendar/status.js';
import { runAppleContactsSource } from './appleContactsSourceDriver.js';
import { runAppleMailSource } from './appleMailSourceDriver.js';
import { runAppleNotesSource } from './appleNotesSourceDriver.js';
import type { BackfillSpec, RunBackfillResult } from './workers/backfill-protocol.js';
import { runGmailSource } from './gmailSourceDriver.js';
import { runGoogleCalendarSource } from './googleCalendarSourceDriver.js';
import { runGoogleContactsSource } from './googleContactsSourceDriver.js';
import { runGoogleDriveSource } from './googleDriveSourceDriver.js';
import { runImessageSpec } from './imessageSourceDriver.js';
import { runWhatsappSpec } from './whatsappSourceDriver.js';
import { runSlackSpec } from './slackSourceDriver.js';
import { slackEmojiRoot } from './storage/slackEmojiStore.js';
import { ownsSlackWork, runSlackWork } from './slackWorkQueue.js';
import { runObsidianRelabel, runObsidianSource } from './obsidianSourceDriver.js';
import { runOutlookMailSource } from './outlookMailSourceDriver.js';
import { gmailReadGate } from '../shared/node/gmailReadHold.js';

export type GoogleSource = 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';

export interface SourceDispatchEnv {
  signal: AbortSignal;
  /** The Mac's region for phones written in a local format. */
  phoneRegion: string;
  maxCommittedPages?: number;
  /** Told of each accepted envelope (the worker reports committed pages to main). */
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /**
   * A Google client refreshed its access token. It reaches disk only in main,
   * behind the refresh fence (src/main/google/googleConnection.ts).
   */
  onTokens(
    source: GoogleSource,
    account: { id: string; key: string; generation: number },
    basis: string,
    tokens: GmailTokens,
  ): void;
  /** The fetch a Google API or Graph client uses (the worker counts requests for QA). */
  fetchFor(source: 'google-calendar' | 'google-contacts' | 'google-drive' | 'outlook-mail'): typeof fetch;
  loadCalendarNative(): NativeCalendar;
  loadContactsNative(): NativeContacts;
  log?(line: string): void;
}

export interface CalendarAccounts {
  status: CalendarAccessStatus;
  accounts: Array<{ sourceIdentifier: string; title: string; calendars: number }>;
}

export type SourceSpecResult =
  | { type: 'backfill'; result: RunBackfillResult & { walkComplete?: boolean; gmailMutesChanged?: boolean } }
  | ({ type: 'calendar-accounts' } & CalendarAccounts);

/** A file batch (attachments and body hydration) or a metadata walk; the sync coordinator orders them. */
export function specPhase(spec: BackfillSpec): 'files' | 'metadata' {
  switch (spec.kind) {
    case 'gmail':
    case 'outlook-mail':
    case 'imessage':
    case 'whatsapp':
      return spec.step === 'files' ? 'files' : 'metadata';
    case 'apple-mail':
      return spec.sourceModel.step === 'files' ? 'files' : 'metadata';
    case 'slack':
      // Custom emoji runs change no record and advance no import, as a file batch.
      return spec.step === 'files' || spec.step === 'free-files' || spec.step === 'emoji' || spec.step === 'emoji-files'
        ? 'files'
        : 'metadata';
    case 'apple-notes':
    case 'apple-contacts':
    case 'apple-calendar':
    case 'apple-calendar-accounts':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
    case 'obsidian':
      return 'metadata';
    default: {
      const unhandled: never = spec;
      throw new Error(`No source phase for ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * Whether the run can change source records, so open views must hear about
 * it. iMessage attachment copies change none; Gmail and Apple Mail file
 * batches also hydrate bodies, which bumps record revisions.
 */
export function specChangesRecords(spec: BackfillSpec): boolean {
  switch (spec.kind) {
    case 'imessage':
    case 'whatsapp':
      return spec.step !== 'files';
    case 'slack':
      return (
        spec.step !== 'files' && spec.step !== 'free-files' && spec.step !== 'emoji' && spec.step !== 'emoji-files'
      );
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'apple-notes':
    case 'apple-contacts':
    case 'apple-calendar':
    case 'apple-calendar-accounts':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
    case 'obsidian':
      return true;
    default: {
      const unhandled: never = spec;
      throw new Error(`No record-change rule for ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * The refresh fence's question: may a token refreshed during this run be
 * stored? Only while the run's account is still enabled at the generation the
 * run began with, and the run itself was not aborted (Cancel, Disconnect).
 */
export function refreshIsCurrent(db: Db, account: { id: string; generation: number }, aborted = false): boolean {
  const current = getSourceConnection(db, account.id);
  return !aborted && !!current.enabled && current.generation === account.generation;
}

/**
 * runSourceSpec, plus which accounts' records or acquired Chat mention facts the run changed, so
 * main can tell open views without scanning every record itself. Read where
 * the run happens (the worker, or main in the in-process arm), one source at a
 * time through the account index. A run that throws carries them on its
 * error (`changedAccounts`); only an error without them (a crashed worker)
 * makes main treat every account of the source as changed.
 */
export async function runTrackedSourceSpec(
  db: Db,
  dbPath: string,
  spec: BackfillSpec,
  env: SourceDispatchEnv,
): Promise<SourceSpecResult> {
  if (spec.kind === 'slack' && !ownsSlackWork(spec.sourceAccount.id))
    return runSlackWork(spec.sourceAccount.id, 'acquire', env.signal, () =>
      runTrackedSourceSpec(db, dbPath, spec, env),
    );
  if (spec.kind === 'apple-calendar-accounts' || !specChangesRecords(spec)) return runSourceSpec(db, dbPath, spec, env);
  const chatAccount =
    spec.kind === 'slack' || spec.kind === 'whatsapp' || spec.kind === 'imessage' ? spec.sourceAccount.id : null;
  const catalogBefore = chatAccount ? chatCatalogSignature(db, spec.kind, chatAccount) : '';
  const catalogChanged = (): string[] =>
    chatAccount && catalogBefore !== chatCatalogSignature(db, spec.kind, chatAccount) ? [chatAccount] : [];
  const before = sourceRecordSignatures(db, spec.kind);
  const mentionSequence = (): number | null =>
    spec.kind === 'slack' ? slackChatMentionSequence(db, spec.sourceAccount.id) : null;
  const mentionsBefore = mentionSequence();
  // WhatsApp starred facts (consolidate-inbox-filters): a check that only changes stars still tells open views.
  const starSignature = (): string | null =>
    spec.kind === 'whatsapp' ? whatsappStarredSignature(db, spec.sourceAccount.id) : null;
  const starsBefore = starSignature();
  const groupAccount =
    spec.kind === 'google-contacts'
      ? spec.sourceAccount.id
      : spec.kind === 'apple-contacts'
        ? spec.sourceModel.accountId
        : null;
  const groupSignature = (): string | null => (groupAccount ? contactImportedGroupSignature(db, groupAccount) : null);
  const groupsBefore = groupSignature();
  const gmailAccount = spec.kind === 'gmail' ? spec.sourceAccount.id : null;
  const gmailMuteCoverage = (): string | null => (gmailAccount ? gmailMuteCoverageGeneration(db, gmailAccount) : null);
  const gmailCoverageBefore = gmailMuteCoverage();
  let gmailMutesChanged = false;
  const changed = (): string[] => [
    ...new Set([
      ...changedAccounts(before, sourceRecordSignatures(db, spec.kind)),
      ...(chatAccount && mentionsBefore !== mentionSequence() ? [chatAccount] : []),
      ...(chatAccount && starsBefore !== starSignature() ? [chatAccount] : []),
      ...(groupAccount && groupsBefore !== groupSignature() ? [groupAccount] : []),
      ...(gmailAccount && gmailCoverageBefore !== gmailMuteCoverage() ? [gmailAccount] : []),
      ...(gmailMutesChanged && spec.kind === 'gmail' ? [spec.sourceAccount.id] : []),
    ]),
  ];
  let outcome: SourceSpecResult;
  try {
    outcome = await runSourceSpec(db, dbPath, spec, env);
  } catch (err) {
    // A run that failed may still have committed pages: say exactly which accounts.
    if (err !== null && typeof err === 'object') {
      if (spec.kind === 'gmail')
        gmailMutesChanged = (err as { gmailMutesChanged?: unknown }).gmailMutesChanged === true;
      Object.assign(err, { changedAccounts: changed(), chatCatalogAccounts: catalogChanged() });
    }
    throw err;
  }
  if (outcome.type !== 'backfill') return outcome;
  if (spec.kind === 'gmail') gmailMutesChanged = outcome.result.gmailMutesChanged === true;
  return {
    type: 'backfill',
    result: { ...outcome.result, changedAccounts: changed(), chatCatalogAccounts: catalogChanged() },
  };
}

/** A binding that will not load is its own state, not an empty calendar. */
function calendarNative(env: SourceDispatchEnv): NativeCalendar {
  try {
    return env.loadCalendarNative();
  } catch (err) {
    throw new AppleCalendarSourceError('apple-calendar-binding-unavailable', (err as Error).message);
  }
}

export async function runSourceSpec(
  db: Db,
  dbPath: string,
  spec: BackfillSpec,
  env: SourceDispatchEnv,
): Promise<SourceSpecResult> {
  const { signal, afterAccept, maxCommittedPages } = env;
  const filesRoot = (source: string): string => join(dirname(dbPath), 'source-files', source);
  const common = { ...(afterAccept ? { afterAccept } : {}), ...(maxCommittedPages ? { maxCommittedPages } : {}) };
  const log = env.log ?? ((line: string) => console.log(line));
  const done = (result: RunBackfillResult & { walkComplete?: boolean }): SourceSpecResult => ({
    type: 'backfill',
    result,
  });
  switch (spec.kind) {
    case 'apple-notes':
      return done(await runAppleNotesSource(db, { path: spec.noteStorePath, ...spec.sourceModel, signal, ...common }));
    case 'apple-contacts': {
      const { fixture, fixtureScenario } = spec.sourceModel;
      const native = fixture
        ? requireDevFixtures().contactsNative(fixtureScenario ?? 'default')
        : env.loadContactsNative();
      const result = await runAppleContactsSource(db, {
        ...spec.sourceModel,
        native,
        phoneRegion: env.phoneRegion,
        signal,
        ...(afterAccept ? { afterAccept } : {}),
      });
      return done(result);
    }
    case 'apple-mail':
      return done(
        await runAppleMailSource(db, {
          indexPath: spec.mailIndexPath,
          ...spec.sourceModel,
          days: spec.backfillDays ?? 365,
          workDomains: spec.workDomains,
          filesRoot: filesRoot('apple-mail'),
          signal,
          ...common,
        }),
      );
    case 'gmail': {
      const account = spec.sourceAccount;
      const fixture = spec.fixture ? requireDevFixtures().gmailWalk(spec.gogHome) : undefined;
      const basis = credentialBasis(spec.tokens);
      const client = new GogGmailClient({
        binaryPath: spec.gogBinaryPath,
        gogHome: spec.gogHome,
        credentials: spec.credentials,
        tokens: spec.tokens,
        signal,
        ...(fixture ? { spawnFn: fixture.spawnFn, fetchImpl: fixture.fetchImpl } : {}),
        onTokens: (tokens) => env.onTokens('gmail', account, basis, tokens),
        // D10: no new gog read while the user composes on this account (src/shared/node/gmailReadHold.ts); the hold
        // yields only this account's Gmail queue, so its other Google apps and other accounts keep running.
        beforeSpawn: gmailReadGate(account.id),
      });
      return done(
        await runGmailSource(db, client, account, {
          workDomains: spec.workDomains,
          signal,
          filesRoot: filesRoot('gmail'),
          ...common,
          ...(spec.backfillDays === undefined ? {} : { days: spec.backfillDays }),
          ...(spec.step ? { step: spec.step } : {}),
          ...(spec.maxFileJobs ? { maxFileJobs: spec.maxFileJobs } : {}),
        }),
      );
    }
    case 'google-calendar': {
      // The access token stays in this process's memory; a refresh reaches
      // disk only through env.onTokens, behind main's refresh fence.
      const basis = credentialBasis(spec.tokens);
      const client = new GoogleCalendarClient({
        credentials: spec.credentials,
        tokens: spec.tokens,
        fetchImpl: env.fetchFor('google-calendar'),
        signal,
        onTokens: (tokens) => env.onTokens('google-calendar', spec.sourceAccount, basis, tokens),
        log,
      });
      return done(
        await runGoogleCalendarSource(db, client, spec.sourceAccount, {
          workDomains: spec.workDomains,
          signal,
          log,
          ...common,
        }),
      );
    }
    case 'google-contacts': {
      const basis = credentialBasis(spec.tokens);
      const client = new GoogleContactsClient({
        credentials: spec.credentials,
        tokens: spec.tokens,
        fetchImpl: env.fetchFor('google-contacts'),
        signal,
        onTokens: (tokens) => env.onTokens('google-contacts', spec.sourceAccount, basis, tokens),
      });
      return done(
        await runGoogleContactsSource(db, client, spec.sourceAccount, {
          signal,
          phoneRegion: env.phoneRegion,
          ...common,
          ...(spec.forceFull ? { forceFull: true } : {}),
        }),
      );
    }
    case 'google-drive': {
      const basis = credentialBasis(spec.tokens);
      const client = new GoogleDriveClient({
        credentials: spec.credentials,
        tokens: spec.tokens,
        fetchImpl: env.fetchFor('google-drive'),
        signal,
        onTokens: (tokens) => env.onTokens('google-drive', spec.sourceAccount, basis, tokens),
      });
      return done(await runGoogleDriveSource(db, client, spec.sourceAccount, { signal, ...common }));
    }
    case 'apple-calendar-accounts': {
      // Discovery: the calendars this launch's store exposes, grouped by the
      // account that owns them. Metadata only; never an event.
      const native = calendarNative(env);
      const status = native.getAuthStatus() as CalendarAccessStatus;
      const accounts = new Map<string, CalendarAccounts['accounts'][number]>();
      if (status === 'fullAccess')
        for (const calendar of native.listCalendars()) {
          if (!calendar.accountIdentifier) continue;
          const seen = accounts.get(calendar.accountIdentifier) ?? {
            sourceIdentifier: calendar.accountIdentifier,
            title: calendar.accountTitle,
            calendars: 0,
          };
          seen.calendars += 1;
          accounts.set(calendar.accountIdentifier, seen);
        }
      return { type: 'calendar-accounts', status, accounts: [...accounts.values()] };
    }
    case 'apple-calendar':
      return done(
        await runAppleCalendarSource(db, spec.sourceAccount, {
          native: calendarNative(env),
          workDomains: spec.workDomains ?? [],
          selfEmail: spec.selfEmail ?? null,
          signal,
          log,
          ...common,
        }),
      );
    case 'imessage':
      return done(
        await runImessageSpec(db, spec, {
          signal,
          region: env.phoneRegion,
          filesRoot: filesRoot('imessage'),
          ...common,
        }),
      );
    case 'whatsapp':
      return done(
        await runWhatsappSpec(db, spec, {
          signal,
          region: env.phoneRegion,
          filesRoot: filesRoot('whatsapp'),
          ...common,
        }),
      );
    case 'slack':
      return done(
        await runSlackSpec(db, spec, {
          signal,
          region: env.phoneRegion,
          filesRoot: filesRoot('slack'),
          emojiRoot: slackEmojiRoot(dirname(dbPath)),
          ...common,
        }),
      );
    case 'obsidian':
      return done(
        spec.step === 'relabel'
          ? await runObsidianRelabel(db, {
              accountId: spec.sourceAccount.id,
              generation: spec.sourceAccount.generation,
              signal,
              ...common,
            })
          : await runObsidianSource(db, {
              accountId: spec.sourceAccount.id,
              generation: spec.sourceAccount.generation,
              signal,
              ...common,
            }),
      );
    case 'outlook-mail': {
      // The worker gets an access token only and never refreshes it; expiry yields (D141).
      const fetchImpl = spec.fixture ? requireDevFixtures().outlookGraphFetch() : env.fetchFor('outlook-mail');
      const graph = createOutlookGraph({
        accessToken: spec.accessToken,
        expiresAtMs: spec.expiresAtMs,
        fetchImpl,
        signal,
      });
      return done(
        await runOutlookMailSource(db, graph, spec.sourceAccount, {
          address: spec.address,
          workDomains: spec.workDomains,
          signal,
          filesRoot: filesRoot('outlook-mail'),
          ...common,
          ...(spec.backfillDays === undefined ? {} : { days: spec.backfillDays }),
          ...(spec.step ? { step: spec.step } : {}),
          ...(spec.maxFileJobs ? { maxFileJobs: spec.maxFileJobs } : {}),
        }),
      );
    }
    default: {
      const unhandled: never = spec;
      throw new Error(`No source driver for ${JSON.stringify(unhandled)}`);
    }
  }
}
