import type { RowSummaryWording } from '../shared/web/types/priorities';

/**
 * The port through which production code reaches the dev fixtures
 * (BRIEF_*_FIXTURE; task 13.3). It imports no fixture: the composition roots
 * (src/main/index.ts in a dev build, src/main/workers/backfill-worker.ts) install the
 * one implementation, src/main/devFixtures.ts. Nothing installed means no
 * fixture is active, which is what a packaged main process sees.
 */
import type { LocalAskModelFixture } from './localAskModel.js';
import type { DecisionRequest, DecisionResult } from '../llm/decisions/types.js';
import type { BrowserProvider } from '../shared/web/browserSession';
import type { ProviderOriginSet } from '../shared/node/browser-session/providerOrigins';

/** BRIEF_GMAIL_FIXTURE_COMPOSE values main reads (complete-uat-ws08-compose-sending D8). */
export type GmailFixtureComposeOutcome = 'check-fail';

/** Which Messages handoff a launch is for: Reply in Messages, a new group, or checking a batch in Messages. */
export type MessagesHandoffKind = 'reply' | 'group' | 'batch';

export interface DevFixtures {
  /**
   * BRIEF_GMAIL_FIXTURE_COMPOSE, a comma list read only while the Gmail fixture is on (complete-uat-ws08-compose-sending
   * D8): `check-fail` for Check again (emailComposeBindings). Unknown values are ignored; empty when off.
   */
  gmailComposeOutcomes(): ReadonlySet<GmailFixtureComposeOutcome>;
  /**
   * BRIEF_OBSIDIAN_FIXTURE: the vault "Add Obsidian vault" connects instead of
   * showing the folder picker. `1` is the checked-in synthetic vault; an
   * absolute path names a copy of it (e2e). Null when off.
   */
  obsidianVault(): string | null;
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
  priorityRowSummaryFixture?(
    profileRoot: string,
  ): ((bodies: string[], signal: AbortSignal) => Promise<Map<number, RowSummaryWording>>) | null;
  /**
   * The browser session's fixtures (add-browser-session-sources D10), one fixture page server for each process,
   * started on the first call. Main uses them while a source's BRIEF_*_FIXTURE switch is on; no switch of its own.
   */
  browserFixtures(): Promise<BrowserFixtures>;
}

/**
 * The browser session in fixture mode (add-browser-session-sources D10): the test Chromium in place of Chrome, the
 * flags it needs, and the loopback origins of the fixture page server in place of the provider origins.
 */
export interface BrowserFixtures {
  executablePath: string;
  extraArgs: readonly string[];
  origins(provider: BrowserProvider): ProviderOriginSet;
  close(): Promise<void>;
}

/** The priority matcher's scripted answers (BRIEF_PRIORITY_MATCH_FIXTURE). */
export interface PriorityMatchFixture {
  /** The answers for one request: no network, no key. */
  decide(request: DecisionRequest, signal: AbortSignal): Promise<DecisionResult>;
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
