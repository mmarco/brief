import { slackChatMentionSequence } from '../db/slack/slackChatMentions';
import { chatCatalogSignature } from '../db/chat/chatCatalogChanges';
import { whatsappStarredSignature } from '../db/whatsapp/whatsappStarred';
import { contactImportedGroupSignature } from '../db/contacts/contactImportedGroups';
import { gmailMuteCoverageGeneration } from '../db/gmail/gmailThreadMutes';
/**
 * The one dispatch from a BackfillSpec to its source driver (task 11.6), used
 * by the backfill worker and by main's in-process arm
 * (BRIEF_BACKFILL_IN_PROCESS=1). The two differ only in what `env` supplies:
 * which fetch the Graph client uses. Adding a spec kind is a compile error here
 * until it is dispatched.
 */
import { dirname, join } from 'node:path';
import { createGmailBrowserClient } from '../connectors/gmail/browser/client.js';
import { createOutlookBrowserClient } from '../connectors/outlook-mail/browser/client.js';
import { createGoogleCalendarBrowserClient } from '../connectors/google-calendar/browser/client.js';
import { createGoogleContactsBrowserClient } from '../connectors/google-contacts/browser/client.js';
import { createGoogleDriveBrowserClient } from '../connectors/google-drive/browser/client.js';
import { createSlackBrowserWorkspaceSource, heldSlackWorkspace } from '../connectors/slack/browser/workspaceSource.js';
import { slackAccount } from '../db/slack/slackAccounts.js';
import { createWhatsappBrowserClient, heldWhatsappPage } from '../connectors/whatsapp/browser/client.js';
import { createIcloudNotesBrowserClient } from '../connectors/apple-notes/browser/client.js';
import { createIcloudContactsBrowserClient } from '../connectors/apple-contacts/browser/client.js';
import { createIcloudCalendarBrowserClient } from '../connectors/apple-calendar/browser/client.js';
import { createIcloudMailBrowserClient } from '../connectors/apple-mail/browser/client.js';
import { appleImportAllowed } from './browser-session/appleUpgrade.js';
import { WHATSAPP_MEDIA_LIMIT_BYTES } from '../db/whatsapp/whatsapp.js';
import { createPacer, PACING } from '../shared/node/browser-session/pacing.js';
import { runWithSourceReadTrace, traceReadClient } from '../shared/node/sourceReadTrace.js';
import { systemClock } from '../shared/node/browser-session/clock.js';
import { runYieldingBrowserWork, withWorkerAccountPage } from './workers/browserLeaseClient.js';
import type { Db } from '../db/index.js';
import { changedAccounts, sourceRecordSignatures } from '../db/source/sourceRecords.js';
import { requireSource, type SourceEnvelope } from '../source/contract.js';
import { runAppleCalendarSource } from './appleCalendarSourceDriver.js';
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

export interface SourceDispatchEnv {
  signal: AbortSignal;
  /** The Mac's region for phones written in a local format. */
  phoneRegion: string;
  maxCommittedPages?: number;
  /** Told of each accepted envelope (the worker reports committed pages to main). */
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  log?(line: string): void;
}

export interface SourceSpecResult {
  type: 'backfill';
  result: RunBackfillResult & { walkComplete?: boolean; gmailMutesChanged?: boolean };
}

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
  if (!specChangesRecords(spec)) return runSourceSpec(db, dbPath, spec, env);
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
    spec.kind === 'apple-contacts'
      ? spec.sourceModel.accountId
      : spec.kind === 'google-contacts'
        ? spec.sourceAccount.id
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
  if (spec.kind === 'gmail') gmailMutesChanged = outcome.result.gmailMutesChanged === true;
  return {
    type: 'backfill',
    result: { ...outcome.result, changedAccounts: changed(), chatCatalogAccounts: catalogChanged() },
  };
}

export async function runSourceSpec(
  db: Db,
  dbPath: string,
  spec: BackfillSpec,
  env: SourceDispatchEnv,
): Promise<SourceSpecResult> {
  const reads = new Set<string>();
  const outcome = await runWithSourceReadTrace(reads, () => runSourceSpecCore(db, dbPath, spec, env));
  return reads.size ? { ...outcome, result: { ...outcome.result, readOperations: [...reads] } } : outcome;
}

async function runSourceSpecCore(
  db: Db,
  dbPath: string,
  spec: BackfillSpec,
  env: SourceDispatchEnv,
): Promise<SourceSpecResult> {
  if (!('browser' in spec) || !spec.browser) return runSpec(db, dbPath, spec, env, {});
  // A browser run holds its account's page for the whole run. A sign-in or another source of the account that waits
  // asks it to yield (D1, D3): the run ends at its next committed page, keeps what it committed, and runs again later.
  // An Apple run binds its source account inside the run, so it names none here.
  const account = 'sourceAccount' in spec ? spec.sourceAccount : null;
  const started = Date.now();
  // A connector's first envelope only restates its checkpoint: it is not a page of progress, so a turn never ends there.
  let accepted = 0;
  try {
    return await runYieldingBrowserWork<SourceSpecResult>(
      env.signal,
      (signal, onYield, pageCommitted, yieldAsked) =>
        runSpec(
          db,
          dbPath,
          spec,
          {
            ...env,
            signal,
            afterAccept: async (envelope, committed) => {
              await env.afterAccept?.(envelope, committed);
              if (committed && envelope.type === 'batch' && !envelope.terminal && ++accepted > 1) pageCommitted();
            },
          },
          { onYield, yieldAsked },
        ),
      () => ({
        type: 'backfill',
        result: {
          batchesProcessed: 0,
          contactsSeen: 0,
          contentSeen: 0,
          durationMs: Date.now() - started,
          yielded: true,
          accountOutcomes: account ? [{ accountId: account.id, generation: account.generation, state: 'yielded' }] : [],
        },
      }),
    );
  } catch (error) {
    // D7: which call or page control changed, as its code label. Never page text.
    const stopped = browserStopLabel(error);
    if (stopped) (env.log ?? ((line: string) => console.log(line)))(`[${spec.kind}] browser run stopped: ${stopped}`);
    throw error;
  }
}

/** The code and label of a browser run that stopped for a lost session or a changed web app, else null. */
function browserStopLabel(error: unknown): string | null {
  const e = error as { name?: unknown; where?: unknown; code?: unknown } | null;
  if (e?.name === 'BrowserSignInNeededError') return 'sign-in-needed';
  if (e?.name !== 'BrowserNeedsUpdateError') return null;
  return `${e.code === 'source-needs-update' ? 'source-needs-update' : 'needs-update'} ${typeof e.where === 'string' ? e.where : 'unknown'}`;
}

async function runSpec(
  db: Db,
  dbPath: string,
  spec: BackfillSpec,
  env: SourceDispatchEnv,
  lease: { onYield?: () => void; yieldAsked?: () => boolean },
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
    case 'apple-notes': {
      // The Apple Account's iCloud page under its lease (add-browser-session-sources task 11.4).
      const browser = spec.browser;
      requireSource(appleImportAllowed(db, 'apple-notes'), 'apple-removal-pending');
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'apple-notes.sync' },
          (page) =>
            runAppleNotesSource(db, {
              ...spec.sourceModel,
              client: traceReadClient(
                spec.kind,
                createIcloudNotesBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.apple, clock: systemClock }),
                  signal,
                  account: browser.account.accountKey,
                }),
              ),
              signal,
              ...common,
            }),
          signal,
          lease,
        ),
      );
    }
    case 'apple-contacts': {
      // The Apple Account's iCloud page under its lease (add-browser-session-sources task 11.2).
      const browser = spec.browser;
      requireSource(appleImportAllowed(db, 'apple-contacts'), 'apple-removal-pending');
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'apple-contacts.sync' },
          (page) =>
            runAppleContactsSource(db, {
              ...spec.sourceModel,
              client: traceReadClient(
                spec.kind,
                createIcloudContactsBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.apple, clock: systemClock }),
                  signal,
                  account: browser.account.accountKey,
                }),
              ),
              phoneRegion: env.phoneRegion,
              signal,
              ...common,
            }),
          signal,
          lease,
        ),
      );
    }
    case 'apple-mail': {
      // The Apple Account's iCloud page under its lease (add-browser-session-sources task 10.2).
      const browser = spec.browser;
      requireSource(appleImportAllowed(db, 'apple-mail'), 'apple-removal-pending');
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: spec.sourceModel.step === 'files' ? 'apple-mail.files' : 'apple-mail.sync' },
          (page) =>
            runAppleMailSource(db, {
              ...spec.sourceModel,
              client: traceReadClient(
                spec.kind,
                createIcloudMailBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.apple, clock: systemClock }),
                  signal,
                  account: browser.account.accountKey,
                }),
              ),
              days: spec.backfillDays ?? 365,
              workDomains: spec.workDomains,
              filesRoot: filesRoot('apple-mail'),
              signal,
              ...common,
            }),
          signal,
          lease,
        ),
      );
    }
    case 'gmail': {
      const account = spec.sourceAccount;
      const options = {
        workDomains: spec.workDomains,
        signal,
        filesRoot: filesRoot('gmail'),
        ...common,
        ...(spec.backfillDays === undefined ? {} : { days: spec.backfillDays }),
        ...(spec.step ? { step: spec.step } : {}),
        ...(spec.maxFileJobs ? { maxFileJobs: spec.maxFileJobs } : {}),
      };
      // The account's page under its lease for the whole run (add-browser-session-sources D1, D5). D10: a compose hold
      // ends the run as yielded at the next request, which releases the lease.
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: spec.step === 'files' ? 'gmail.files' : 'gmail.sync' },
          (page) =>
            runGmailSource(
              db,
              traceReadClient(
                spec.kind,
                createGmailBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.google, clock: systemClock }),
                  signal,
                  account: account.key,
                  beforeRequest: gmailReadGate(account.id),
                }),
              ),
              account,
              options,
            ),
          signal,
          lease,
        ),
      );
    }
    case 'google-calendar': {
      // The account's page under its lease (add-browser-session-sources D1, D5, task 6.1).
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'google-calendar.sync' },
          (page) =>
            runGoogleCalendarSource(
              db,
              traceReadClient(
                spec.kind,
                createGoogleCalendarBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.google, clock: systemClock }),
                  signal,
                  account: spec.sourceAccount.key,
                }),
              ),
              spec.sourceAccount,
              { workDomains: spec.workDomains, signal, log, ...common },
            ),
          signal,
          lease,
        ),
      );
    }
    case 'google-contacts': {
      // The account's page under its lease (add-browser-session-sources D1, D5, task 6.2).
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'google-contacts.sync' },
          (page) =>
            runGoogleContactsSource(
              db,
              traceReadClient(
                spec.kind,
                createGoogleContactsBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.google, clock: systemClock }),
                  signal,
                  account: spec.sourceAccount.key,
                }),
              ),
              spec.sourceAccount,
              {
                signal,
                phoneRegion: env.phoneRegion,
                ...common,
                ...(spec.forceFull ? { forceFull: true } : {}),
              },
            ),
          signal,
          lease,
        ),
      );
    }
    case 'google-drive': {
      // The account's page under its lease (add-browser-session-sources D1, D5, task 6.3).
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'google-drive.sync' },
          (page) =>
            runGoogleDriveSource(
              db,
              traceReadClient(
                spec.kind,
                createGoogleDriveBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.google, clock: systemClock }),
                  signal,
                  account: spec.sourceAccount.key,
                }),
              ),
              spec.sourceAccount,
              { signal, ...common },
            ),
          signal,
          lease,
        ),
      );
    }
    case 'apple-calendar': {
      // The Apple Account's iCloud page under its lease (add-browser-session-sources task 11.3).
      const browser = spec.browser;
      requireSource(appleImportAllowed(db, 'apple-calendar'), 'apple-removal-pending');
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: 'apple-calendar.sync' },
          (page) =>
            runAppleCalendarSource(db, spec.sourceAccount, {
              client: traceReadClient(
                spec.kind,
                createIcloudCalendarBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.apple, clock: systemClock }),
                  signal,
                  account: browser.account.accountKey,
                }),
              ),
              workDomains: spec.workDomains ?? [],
              selfEmail: spec.selfEmail ?? null,
              signal,
              log,
              ...common,
            }),
          signal,
          lease,
        ),
      );
    }
    case 'imessage':
      return done(
        await runImessageSpec(db, spec, {
          signal,
          region: env.phoneRegion,
          filesRoot: filesRoot('imessage'),
          ...common,
        }),
      );
    case 'whatsapp': {
      const options = { signal, region: env.phoneRegion, filesRoot: filesRoot('whatsapp'), ...common };
      // The account's WhatsApp Web page under its lease for the whole run, at WhatsApp's pace (add-browser-session-sources
      // D1, D5, task 9.3). The reads of one generation stay in this worker, so a run that yields hands them to the next
      // run of the same check. An older-history step that the lease was asked to yield for (a waiting write, owner
      // decision 2026-12-08) asks the phone for no next chat.
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: `whatsapp.${spec.step}` },
          (page) =>
            runWhatsappSpec(db, spec, {
              ...options,
              ...(lease.yieldAsked ? { yieldAsked: lease.yieldAsked } : {}),
              source: traceReadClient(
                spec.kind,
                createWhatsappBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.whatsapp, clock: systemClock }),
                  signal,
                  ownJid: spec.ownJid,
                  maxMediaBytes: WHATSAPP_MEDIA_LIMIT_BYTES,
                  held: heldWhatsappPage(spec.sourceAccount.id, spec.sourceAccount.generation),
                }),
              ),
            }),
          signal,
          lease,
        ),
      );
    }
    case 'slack': {
      const options = {
        signal,
        region: env.phoneRegion,
        filesRoot: filesRoot('slack'),
        emojiRoot: slackEmojiRoot(dirname(dbPath)),
        ...common,
      };
      // The workspace's page under its lease for the whole run, at Slack's pace (add-browser-session-sources D1, D5,
      // task 8.5). No token and no helper.
      const browser = spec.browser;
      const account = slackAccount(db, spec.sourceAccount.id);
      if (!account) throw new Error('unknown-slack-account');
      return done(
        await withWorkerAccountPage(
          {
            ...browser,
            feature:
              spec.step === 'files' || spec.step === 'free-files'
                ? 'slack.files'
                : spec.step === 'check'
                  ? 'slack.history'
                  : `slack.${spec.step}`,
          },
          (page) =>
            runSlackSpec(db, spec, {
              ...options,
              workspaceSource: traceReadClient(
                spec.kind,
                createSlackBrowserWorkspaceSource(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.slack, clock: systemClock }),
                  signal,
                  team: account.team_id,
                  user: account.user_id,
                  held: heldSlackWorkspace(spec.sourceAccount.id, spec.sourceAccount.generation),
                }),
              ),
            }),
          signal,
          lease,
        ),
      );
    }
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
      const options = {
        address: spec.address,
        workDomains: spec.workDomains,
        signal,
        filesRoot: filesRoot('outlook-mail'),
        ...common,
        ...(spec.backfillDays === undefined ? {} : { days: spec.backfillDays }),
        ...(spec.step ? { step: spec.step } : {}),
        ...(spec.maxFileJobs ? { maxFileJobs: spec.maxFileJobs } : {}),
      };
      // The account's Outlook web app page under its lease for the whole run, at Microsoft's pace
      // (add-browser-session-sources D1, D5, task 7.4).
      const browser = spec.browser;
      return done(
        await withWorkerAccountPage(
          { ...browser, feature: spec.step === 'files' ? 'outlook-mail.files' : 'outlook-mail.sync' },
          (page) =>
            runOutlookMailSource(
              db,
              traceReadClient(
                spec.kind,
                createOutlookBrowserClient(page, {
                  origins: browser.origins,
                  pacer: createPacer({ ...PACING.microsoft, clock: systemClock }),
                  signal,
                  account: spec.address,
                }),
              ),
              spec.sourceAccount,
              options,
            ),
          signal,
          lease,
        ),
      );
    }
    default: {
      const unhandled: never = spec;
      throw new Error(`No source driver for ${JSON.stringify(unhandled)}`);
    }
  }
}
