/** Compose account rows, sign-in, runs, boot and retention over one Google context. */
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceAccount } from '../../../db/source/sourceAccounts.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import type { GoogleSyncSource } from '../../google/googleSyncDispatch.js';
import type { SyncRunResult } from '../../sourceSyncScheduler.js';
import type { ConnectOptions, SourceRetentionParts } from '../module.js';
import type { SourceContext } from '../context.js';
import { GoogleScopeStatus } from './scopeStatus.js';
import { GoogleAccountRuns } from './accountRuns.js';
import { GoogleSignIn } from './signIn.js';
import { GoogleBoot } from './boot.js';
import { GoogleRetention } from './retention.js';
import type { GoogleSourceBehavior, Live, RunAccount } from './model.js';

export type { GoogleSourceBehavior, RunAccount } from './model.js';

/** Public surface used by the four source modules; collaborators own the decisions. */
export class GoogleShared {
  private readonly behaviors = new Map<GoogleSource, GoogleSourceBehavior>();
  private readonly status: GoogleScopeStatus;
  private readonly runs: GoogleAccountRuns;
  private readonly signIn: GoogleSignIn;
  private readonly boot: GoogleBoot;
  private readonly retention: GoogleRetention;

  constructor(readonly ctx: SourceContext) {
    this.status = new GoogleScopeStatus(ctx);
    this.runs = new GoogleAccountRuns({
      ctx,
      behavior: (kind) => this.behavior(kind),
      mark: (kind, key, next) => this.mark(kind, key, next),
      rowError: (kind, message) => this.rowError(kind, message),
      settleRow: (kind) => this.settleRow(kind),
      self: this,
    });
    this.signIn = new GoogleSignIn(this);
    this.boot = new GoogleBoot(this);
    this.retention = new GoogleRetention(this);
  }

  register(kind: GoogleSource, behavior: GoogleSourceBehavior): void {
    this.behaviors.set(kind, behavior);
  }

  behavior(kind: GoogleSource): GoogleSourceBehavior {
    const behavior = this.behaviors.get(kind);
    if (!behavior) throw new Error(`Google source not registered: ${kind}`);
    return behavior;
  }

  clearAccount(key: string): void {
    this.status.clearAccount(key);
  }
  clearLive(kind: GoogleSource, key: string): void {
    this.status.clearLive(kind, key);
  }
  mark(kind: GoogleSource, key: string, next: Live | null): void {
    this.status.mark(kind, key, next);
  }
  settleRow(kind: GoogleSource, message?: string): ConnectorState {
    return this.status.settleRow(kind, message);
  }
  rowError(kind: GoogleSource, message: string): ConnectorState {
    return this.status.rowError(kind, message);
  }
  liveRecords(accountId: string): number {
    return this.status.liveRecords(accountId);
  }
  scopesFor(key: string, facts?: SourceStatusFacts): Set<string> {
    return this.status.scopesFor(key, facts);
  }
  accountRows(kind: GoogleSource, facts?: SourceStatusFacts): NonNullable<ConnectorState['accounts']> {
    return this.status.accountRows(kind, facts);
  }

  runAccount(account: SourceAccount): RunAccount {
    return this.runs.runAccount(account);
  }
  activate(kind: GoogleSource, key: string, fullReimport: boolean): RunAccount | null {
    return this.runs.activate(kind, key, fullReimport);
  }
  start(kind: GoogleSource, account: RunAccount, fullReimport = false): Promise<void> {
    return this.runs.start(kind, account, fullReimport);
  }
  perform(kind: GoogleSource, account: RunAccount, abort: AbortController, fullReimport: boolean): Promise<void> {
    return this.runs.perform(kind, account, abort, fullReimport);
  }
  failure(kind: GoogleSource, key: string, err: unknown): void {
    this.runs.failure(kind, key, err);
  }
  credentialRevoked(key: string, message: string): void {
    this.runs.credentialRevoked(key, message);
  }
  runScheduledGoogleSource(
    accountId: string,
    generation: number,
    source: GoogleSyncSource,
    executionKey: string,
  ): Promise<SyncRunResult> {
    return this.runs.runScheduledGoogleSource(accountId, generation, source, executionKey);
  }

  signInFailure(kind: GoogleSource, err: unknown): ConnectorState {
    return this.signIn.signInFailure(kind, err);
  }
  connect(kind: GoogleSource, options?: ConnectOptions): Promise<ConnectorState> {
    return this.signIn.connect(kind, options);
  }
  cancel(kind: GoogleSource, accountId?: string): ConnectorState {
    return this.runs.cancel(kind, accountId);
  }
  ensureAdopted(): void {
    this.boot.ensureAdopted();
  }
  resume(kind: GoogleSource): Promise<void> {
    return this.boot.resume(kind);
  }

  quiesce(kind: GoogleSource): (accountId?: string) => Promise<void> {
    return this.retention.quiesce(kind);
  }
  linkOnly(kind: 'google-calendar' | 'google-contacts' | 'google-drive'): SourceRetentionParts {
    return this.retention.linkOnly(kind);
  }
  releaseGmail(mode: 'keep' | 'delete', accountKeys: readonly string[]): void {
    this.retention.releaseGmail(mode, accountKeys);
  }
}
