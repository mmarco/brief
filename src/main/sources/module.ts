import type { SourceStatusFacts } from '../../shared/web/sourceStatusMetadata';
/**
 * One source's behavior in main (design.md Decision 6). Every SourceKind has
 * exactly one module in SOURCE_MODULES (src/main/sources/registry.ts), so
 * Connect, Cancel, boot resume, scheduled checks and Disconnect dispatch on
 * the kind instead of branching on it in src/main/index.ts.
 */
import type { SourceKind } from '../../source/contract.js';
import type { ConnectorState } from '../../shared/web/types.js';
import type { InspectionDetail, InspectionSummary } from '../../shared/web/sourceInspection.js';
import type { RetentionMode } from '../../db/source/sourceRetention.js';
import type { SyncRunResult } from '../sourceSyncScheduler.js';
import type { RetentionScope } from '../sourceRetention.js';

export interface ConnectOptions {
  backfillDays?: number;
  accountKey?: string;
  /** Explicit Google account-level permission review; never inferred from an ordinary Connect. */
  googlePermissions?: boolean;
  /** Obsidian: what the vault holds (D100); Mixed (`ambiguous`) when not given. */
  context?: 'personal' | 'work' | 'ambiguous';
  /** Slack (D116): the renderer's id for this sign-in, echoed on every onSlackSignIn event so its dialog follows only its own attempt. */
  signInId?: string;
  /**
   * Slack (D116): a session the user pasted from their own browser (or, in a
   * dev build, the one in `.env`), used instead of the sign-in window and
   * saved with origin `pasted`. Main-only: it reaches connect through
   * `brief:slackSignInWithSession`, never connectConnector, and is never echoed.
   */
  slackSession?: { token: string; cookie: string };
  /**
   * Slack only (slack-sign-in-macos-sheet): sign in through macOS's sign-in
   * sheet and redeem Slack's hand-off in a hidden sign-in window. Main-only: it
   * reaches connect through `brief:slackSignInWithBrowser`, never connectConnector.
   */
  slackBrowser?: true;
  /** Main-only fence for activation after a permission prompt or a joined run. Not exposed by IPC. */
  isCurrent?: () => boolean;
}

/** The per-source part of the shared keep/delete Disconnect (src/main/sourceRetention.ts). */
export interface SourceRetentionParts {
  /** Abort the source's own runs (one account's, when named) and wait, bounded, for them. */
  quiesce(accountId?: string): Promise<void>;
  /**
   * Release helpers and local credentials; never the original store or a
   * macOS grant. `replay` is reserved for legacy callers. The durable retention journal
   * retries an unfinished release with false, including on boot. `scope` is
   * what the operation covers (the Google sources release per Google account).
   */
  release(mode: RetentionMode, replay: boolean, scope: RetentionScope): void | Promise<void>;
  /** Remove the account's private file copies; throw while any removal is pending. */
  cleanupFiles(accountId: string): Promise<void>;
  /** Bring derived data up to the deletion (the Contact projection); throw while it has not followed. */
  settle?(accountId: string): Promise<void>;
  /** After a Disconnect or a retained-data deletion: accounts not named keep importing (Apple Mail, Notes). */
  afterDisconnect?(): void;
}

export interface SourceModule {
  readonly kind: SourceKind;
  connect(options?: ConnectOptions): Promise<ConnectorState>;
  /**
   * Stop an in-flight Connect; absent where Connect cannot be cancelled. The
   * Google sources take the source account to stop, and without one stop the
   * Google sign-in waiting for the browser.
   */
  cancel?(accountId?: string): ConnectorState;
  /**
   * Boot: resume what the user enabled; never enables anything new. `plan` is
   * bootConnectorPlan's list for this launch, captured before the window
   * could Connect anything.
   */
  resume?(plan: readonly string[]): Promise<void>;
  /**
   * When boot resumes it: 'planned' in bootConnectorPlan's turn, awaited one
   * source after another; 'detached' after those, concurrently, awaited by
   * nothing (a first Gmail import can run for hours).
   */
  readonly boot?: 'planned' | 'detached';
  /**
   * The execution key the scheduler runs this source's checks under; by
   * default `<kind>:<accountId>`. A store-wide source (Apple Mail, Notes) runs
   * one check for every account of its store.
   */
  scheduledKey?(accountId: string): string;
  /** One scheduled check of one account (src/main/sourceSyncScheduler.ts). */
  runScheduled?(accountId: string, generation: number, executionKey: string): Promise<SyncRunResult>;
  /** Boot, after pending deletions finished: retry housekeeping a previous launch left (Apple Mail's orphaned copies). */
  afterReplay?(): Promise<void>;
  /** Quit: cancel work held outside the run slots and wait for it. */
  stop?(): Promise<void>;
  /** The signed-in account a row names, for sources with one sign-in (the Google rows list their accounts instead). */
  accountLabel?(): string | undefined;
  /** The per-source part of the one keep/delete Disconnect (src/main/sourceRetention.ts). */
  retention: SourceRetentionParts;
  /** Adjust Content's summary of one account with live state only main holds (a missing scope). */
  contentSummary?(summary: InspectionSummary): InspectionSummary;
  /** Adjust one Content detail with live state only main holds (whether a disabled account was disconnected or paused). */
  contentDetail?(detail: InspectionDetail): InspectionDetail;
  /** What a Settings row adds beyond its status (per-account rows). */
  statusExtras?(facts?: SourceStatusFacts): Partial<ConnectorState>;
}
