import type { WacliSpawnFn } from '../connectors/whatsapp/wacli-client.js';
/**
 * The port through which production code reaches the dev fixtures
 * (BRIEF_*_FIXTURE; task 13.3). It imports no fixture: the composition roots
 * (src/main/index.ts in a dev build, src/main/workers/backfill-worker.ts) install the
 * one implementation, src/main/devFixtures.ts. Nothing installed means no
 * fixture is active, which is what a packaged main process sees.
 */
import type { NativeContacts } from '../connectors/apple-contacts/native/index.js';
import type { FetchImpl, GmailTokens } from '../connectors/gmail/auth.js';
import type { GogSpawnFn } from '../connectors/gmail/gog-client.js';
import type { MicrosoftAuthPort } from './microsoft/authPort.js';
import type { WebAuth } from './sources/slack/webAuth.js';
import type { LocalAskModelFixture } from './localAskModel.js';
import type { DecisionRequest, DecisionResult } from '../llm/decisions/types.js';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
} from '../shared/node/emailComposeProvider';

export type ContactsFixtureScenario = 'default' | 'slow' | 'empty' | 'error' | 'oversize' | 'groups';

/**
 * BRIEF_GMAIL_FIXTURE_COMPOSE values (complete-uat-ws08-compose-sending D8); the same union as the Gmail fake's
 * GmailFixtureComposeOutcome, which this port may not import (devFixtures.ts checks the two agree).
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
/** BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE values: the send and check values of the Gmail list (D8). */
export type OutlookFixtureComposeOutcome = Extract<
  GmailFixtureComposeOutcome,
  'save-fail' | 'send-lost' | 'send-lost-unsent' | 'send-lost-gone' | 'send-hang' | 'check-fail'
>;

/** Which Messages handoff a launch is for: Reply in Messages, a new group, or checking a batch in Messages. */
export type MessagesHandoffKind = 'reply' | 'group' | 'batch';

/** The two fakes a Gmail fixture run uses: the OAuth token endpoint and the gog process. */
export interface GmailFakes {
  fetchImpl: FetchImpl;
  spawnFn: GogSpawnFn;
}

export interface DevFixtures {
  /** Windows transport for already-enabled development-only helper fixtures. */
  helperSpawn?(kind: 'wacli' | 'slacrawl'): WacliSpawnFn | undefined;
  /** BRIEF_CONTACTS_FIXTURE: the fake address book's scenario, or null when it is off. */
  contactsScenario(): ContactsFixtureScenario | null;
  /** The fake address book (one per process), shaped by `scenario`. */
  contactsNative(scenario?: ContactsFixtureScenario): NativeContacts;
  /**
   * BRIEF_GMAIL_FIXTURE: '1' (instant fixture tokens), 'oauth-no-compose' (as '1', but the first consent grants
   * `gmail.readonly` only), 'oauth-no-star' (as '1', but the first consent grants no `gmail.modify`), 'oauth-pending'
   * (sign-in never completes), or undefined.
   */
  gmailMode(): string | undefined;
  /**
   * BRIEF_GMAIL_FIXTURE_CORPUS=filing while the Gmail fixture is on (complete-uat-ws02-inbox-unread-attention D9): both
   * Gmail fakes add the filing corpus to the first mailbox. `media` (complete-uat-ws07 D2) adds the benign media
   * corpus to both mailboxes. `references` (compact-inbox-density-and-controls D11) puts the reference capture's corpus
   * in place of the first mailbox's default six. Undefined otherwise, so the default corpus is unchanged.
   */
  gmailCorpus(): 'filing' | 'media' | 'designed' | 'references' | 'assistant-dock' | undefined;
  /**
   * BRIEF_GMAIL_FIXTURE_COMPOSE, a comma list read only while the Gmail fixture is on (complete-uat-ws08-compose-sending
   * D8): the outcomes main's Gmail fake forces on compose calls, and `check-fail` for Check again (emailComposeBindings).
   * Unknown values are ignored; empty when off.
   */
  gmailComposeOutcomes(): ReadonlySet<GmailFixtureComposeOutcome>;
  /**
   * Main's Gmail fakes (one per process; the first call's `gogHome` holds them). Their draft model lives in
   * `gogHome`, shared with every worker walk on the same directory.
   */
  gmail(gogHome: string): GmailFakes;
  /**
   * A fresh Gmail fake with attachment fixtures, for one walk in the worker, reading the draft model main wrote in
   * `gogHome`.
   */
  gmailWalk(gogHome: string): GmailFakes;
  /**
   * The tokens the fake sign-in grants (`gmail.readonly`, `gmail.compose` and
   * the star-sync `gmail.modify`; under 'oauth-no-compose' the app's first
   * consent grants `gmail.readonly` only and later ones read and compose, and
   * under 'oauth-no-star' the first grants no `gmail.modify`): the hinted
   * fixture account's, or for Add Google account (no hint) the first fixture
   * mailbox, then the second on every later add.
   */
  gmailTokens(loginHint?: string): GmailTokens;
  /** BRIEF_APPLE_MAIL_FIXTURE=1. */
  appleMailOn(): boolean;
  /** Writes the Mail fixture store under `dir` once; returns its Envelope Index path. */
  appleMailIndex(dir: string): Promise<string>;
  /** Fixture-only compose transport; null keeps packaged/main production on its native transport. */
  appleMailCompose(profileRoot: string, owner: ComposeAccountFence): EmailComposeProvider | null;
  /** Exact fixture draft identity, with no fallback to native Mail when absent. */
  appleMailComposeBinding(
    profileRoot: string,
    owner: ComposeAccountFence,
    nativeMessageId: string,
  ): ProviderDraftBinding | null;
  /** BRIEF_APPLE_NOTES_FIXTURE=1, or `states` (complete-uat-ws07 D4: the body-state notes, in a store of its own). */
  appleNotesOn(): boolean;
  /** Writes the NoteStore fixture under `dir` (`dir/states` for `states`) once; returns its path. */
  appleNotesStore(dir: string): string;
  /**
   * BRIEF_OBSIDIAN_FIXTURE: the vault "Add Obsidian vault" connects instead of
   * showing the folder picker. `1` is the checked-in synthetic vault; an
   * absolute path names a copy of it (e2e). Null when off.
   */
  obsidianVault(): string | null;
  /**
   * BRIEF_SLACK_FIXTURE=1 (add-slack-source): the session the fake sign-in
   * yields instead of opening Slack's sign-in window, or null when it is off.
   * SLACRAWL_STUB_SCENARIO=wrong-user makes the helper report another user.
   */
  slackSession(): { token: string; cookie: string } | null;
  /**
   * BRIEF_SLACK_WEB_AUTH_FIXTURE (slack-sign-in-macos-sheet): `cancelled` is a
   * macOS sheet the user closes, `unavailable` is none (null). Undefined when
   * off, so the real sheet is used.
   */
  slackWebAuth(): WebAuth | null | undefined;
  /**
   * BRIEF_OUTLOOK_MAIL_FIXTURE (add-microsoft-outlook-mail): '1', 'admin-approval' or 'oauth-pending', or undefined
   * when it is off.
   */
  outlookMailMode(): string | undefined;
  /** The fake Microsoft sign-in for the mode above (no network, no MSAL). */
  microsoftAuth(): MicrosoftAuthPort;
  /** The Outlook fixture's Graph fetch, one per process: a move queued in this process is seen by its next walk. */
  outlookGraphFetch(): typeof fetch;
  /**
   * BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE, a comma list read only while the Outlook fixture is on (D8): the outcomes the
   * fixture's Graph fetch forces on draft saves and sends, and `check-fail` for Check again (emailComposeBindings).
   * Unknown values are ignored; empty when off.
   */
  outlookComposeOutcomes(): ReadonlySet<OutlookFixtureComposeOutcome>;
  /**
   * BRIEF_IMESSAGE_FIXTURE=1 (complete-uat-ws08-compose-sending D8): the launcher a Messages handoff uses in place of
   * opening Messages. It appends `{"kind":…,"at":<ms>}` to `<userData>/fixture-messages-handoffs.jsonl` and opens
   * nothing. Undefined when the fixture is off, so the real launcher runs.
   */
  messagesLauncher(userData: string, kind: MessagesHandoffKind): (() => Promise<void>) | undefined;
  /**
   * BRIEF_LOCAL_ASK_MODEL_FIXTURE, the absolute path of a JSON LocalAskModelFixture (self-contained-mac-install 5.3):
   * the local model downloads a loopback fixture file and runs a stub server in place of Bonsai and llama-server.
   * Null when it is off or unreadable.
   */
  localAskModelFixture?(): LocalAskModelFixture | null;
  /**
   * BRIEF_PRIORITY_MATCH_FIXTURE, the absolute path of a JSON list of `{ contains, answers }` (add-inbox-priorities
   * D13): the priority matcher's scripted `decide`, in place of the provider's decisions call. Null when the variable is unset.
   * The file's resolved location (links followed) must be inside `profileRoot`, the app's `userData` directory, so a
   * variable left in a shell never reaches a profile it was not made for. A file outside the profile, or one that is
   * missing, is not JSON or does not match the shape, throws an error that names the variable only.
   */
  priorityMatchFixture?(profileRoot: string): PriorityMatchFixture | null;
}

/** The priority matcher's scripted answers (BRIEF_PRIORITY_MATCH_FIXTURE). */
export interface PriorityMatchFixture {
  /** The answers for one request: no network, no key. */
  decide(request: DecisionRequest): DecisionResult;
}

let installed: DevFixtures | null = null;

/** Called once by a composition root. */
export function installDevFixtures(fixtures: DevFixtures | null): void {
  installed = fixtures;
}

/** The installed fixtures, or null (no fixture is active). */
export function devFixtures(): DevFixtures | null {
  return installed;
}

/** For a spec that asked for a fixture: the process must have them installed. */
export function requireDevFixtures(): DevFixtures {
  if (!installed) throw new Error('dev-fixtures-unavailable');
  return installed;
}

/** The existing port is absent in packaged production; explicit caller overrides still win. */
export function fixtureHelperOptions(kind: 'wacli' | 'slacrawl'): { spawnFn?: WacliSpawnFn } {
  const spawnFn = devFixtures()?.helperSpawn?.(kind);
  return spawnFn ? { spawnFn } : {};
}
